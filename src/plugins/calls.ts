/**
 * The call log: how a plugin generator's work crosses from its sandbox into the
 * app.
 *
 * A plugin's `build(s)` runs in a sandboxed worker (see sandboxHost.ts) against
 * a recording proxy over a real {@link Sketch}. Every drawing call is NORMALISED
 * here, appended to a log, and applied to that sketch through {@link applyCall},
 * so the plugin gets real handles back (`h.end`, `h.corners()`) computed by the
 * app's own entity code. The log, not the geometry, is what the worker posts
 * back; the app normalises each entry AGAIN and replays it through the same
 * {@link applyCall} onto its own Sketch.
 *
 * Both sides run the same two functions, so the geometry a plugin saw while
 * building and the geometry the app commits cannot drift apart. And the app
 * never trusts the log: a compromised sandbox can post anything, and the worst
 * it can get through {@link normalizeCall} is a bounded list of finite-numbered
 * drawing calls into the ordinary Sketch API — shapes, which the user sees
 * before anything is cut.
 *
 * `textToPath` is absent on purpose: it needs the app's fonts, which the
 * sandbox does not have.
 */

import type { Handle, OpSuggestion, Pt, Sketch } from "../generators/sketch";

/** Hard limits on one run, so a runaway or hostile plugin cannot exhaust the app. */
export const LIMITS = {
  /** Entries in one run's log. */
  calls: 50_000,
  /** Points summed over every polyline and bezier in one run. */
  points: 500_000,
  /** Parameters one generator may declare. */
  params: 128,
  /** Length of any string a plugin hands the app (names, labels, notes). */
  text: 500,
  /** Choices on one parameter. */
  choices: 64,
} as const;

export type Call =
  | ["line", Pt, Pt]
  | ["circle", Pt, number]
  | ["rect", Pt, { w: number; h: number }]
  | ["polyline", Pt[], boolean]
  | ["polygon", { sides: number; center: Pt; radius: number; rotationDeg: number }]
  | ["arc", Pt, number, number, number]
  | ["bezier", Pt, Pt, Pt, Pt]
  | ["point", Pt]
  | ["param", string, number, ParamOpts]
  | ["note", string]
  | ["variable", string, string]
  | ["key", string]
  | ["layer", string | null, string | null, { fixture?: boolean; fixtureHeight?: number }]
  | ["suggestOp", OpSpec];

export interface ParamOpts {
  min?: number;
  max?: number;
  label?: string;
  int?: boolean;
  step?: number;
  unit?: "len";
  choices?: { value: number; label: string }[];
}

/** An {@link OpSuggestion} whose targets are entity indices into the run's output. */
export interface OpSpec extends Omit<OpSuggestion, "targets"> {
  targets: number[];
}

/** What one sandboxed run produced. */
export type RunResult =
  | { ok: true; log: Call[]; returned: number[] }
  | { ok: false; message: string };

/** A plugin broke one of the rules above. The message is shown to the user. */
export class PluginCallError extends Error {}

const fail = (msg: string): never => {
  throw new PluginCallError(msg);
};

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} must be a finite number`);
  return v as number;
}

function optNum(v: unknown, what: string): number | undefined {
  return v === undefined || v === null ? undefined : num(v, what);
}

function str(v: unknown, what: string, max: number = LIMITS.text): string {
  if (typeof v !== "string") fail(`${what} must be a string`);
  const s = v as string;
  if (s.length > max) fail(`${what} is longer than ${max} characters`);
  return s;
}

function optStr(v: unknown, what: string): string | undefined {
  return v === undefined || v === null ? undefined : str(v, what);
}

function pt(v: unknown, what: string): Pt {
  if (typeof v !== "object" || v === null) fail(`${what} must be a point {x, y}`);
  const p = v as { x: unknown; y: unknown };
  return { x: num(p.x, `${what}.x`), y: num(p.y, `${what}.y`) };
}

function pts(v: unknown, what: string, budget: { points: number }): Pt[] {
  if (!Array.isArray(v)) fail(`${what} must be an array of points`);
  const arr = v as unknown[];
  budget.points += arr.length;
  if (budget.points > LIMITS.points) fail(`more than ${LIMITS.points} points in one run`);
  return arr.map((p, i) => pt(p, `${what}[${i}]`));
}

/** CSS hex colour only — a layer colour ends up in styles, so nothing else gets in. */
function colour(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = str(v, "layer colour", 9);
  if (!/^#[0-9a-f]{3}([0-9a-f]{3})?([0-9a-f]{2})?$/i.test(s)) {
    fail(`layer colour must be a hex colour like "#f59e0b"`);
  }
  return s;
}

const OP_KINDS = new Set(["profile-outside", "profile-inside", "pocket", "engrave", "drill"]);

/**
 * Check one raw log entry and return it as a {@link Call}, copying only the
 * fields the Sketch reads. Throws {@link PluginCallError} on anything else.
 *
 * `budget` is shared across one run, so the point limit is per run, not per call.
 */
export function normalizeCall(raw: unknown, budget: { points: number }): Call {
  if (!Array.isArray(raw) || typeof raw[0] !== "string") fail("malformed call");
  const a = raw as unknown[];
  const m = a[0] as string;
  switch (m) {
    case "line":
      return ["line", pt(a[1], "line start"), pt(a[2], "line end")];
    case "circle":
      return ["circle", pt(a[1], "circle centre"), num(a[2], "circle radius")];
    case "rect": {
      const s = a[2] as { w?: unknown; h?: unknown } | null;
      if (typeof s !== "object" || s === null) fail("rect size must be {w, h}");
      return ["rect", pt(a[1], "rect corner"), { w: num(s!.w, "rect w"), h: num(s!.h, "rect h") }];
    }
    case "polyline":
      return ["polyline", pts(a[1], "polyline points", budget), a[2] === true];
    case "polygon": {
      const o = a[1] as Record<string, unknown> | null;
      if (typeof o !== "object" || o === null) fail("polygon needs {sides, center, radius}");
      const sides = num(o!.sides, "polygon sides");
      if (!Number.isInteger(sides) || sides < 3 || sides > 1000) {
        fail("polygon sides must be a whole number from 3 to 1000");
      }
      budget.points += sides;
      return [
        "polygon",
        {
          sides,
          center: pt(o!.center, "polygon center"),
          radius: num(o!.radius, "polygon radius"),
          rotationDeg: optNum(o!.rotationDeg, "polygon rotationDeg") ?? 0,
        },
      ];
    }
    case "arc":
      return [
        "arc",
        pt(a[1], "arc centre"),
        num(a[2], "arc radius"),
        num(a[3], "arc start angle"),
        num(a[4], "arc end angle"),
      ];
    case "bezier":
      budget.points += 4;
      return [
        "bezier",
        pt(a[1], "bezier p0"),
        pt(a[2], "bezier p1"),
        pt(a[3], "bezier p2"),
        pt(a[4], "bezier p3"),
      ];
    case "point":
      return ["point", pt(a[1], "point")];
    case "param":
      return ["param", paramName(a[1]), num(a[2], "param default"), paramOpts(a[3])];
    case "note":
      return ["note", str(a[1], "note")];
    case "variable":
      return ["variable", str(a[1], "variable name", 64), str(a[2], "variable expression", 256)];
    case "key":
      return ["key", str(a[1], "key", 64)];
    case "layer": {
      const name = optStr(a[1], "layer name") ?? null;
      const o = (a[3] ?? {}) as Record<string, unknown>;
      if (typeof o !== "object") fail("layer options must be an object");
      const opts: { fixture?: boolean; fixtureHeight?: number } = {};
      if (o.fixture === true) opts.fixture = true;
      const fh = optNum(o.fixtureHeight, "layer fixtureHeight");
      if (fh !== undefined) opts.fixtureHeight = fh;
      return ["layer", name, colour(a[2]), opts];
    }
    case "suggestOp":
      return ["suggestOp", opSpec(a[1])];
    default:
      return fail(`unknown call "${m.slice(0, 40)}"`);
  }
}

function paramName(v: unknown): string {
  const s = str(v, "param name", 64);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) {
    fail(`param name "${s}" must be letters, digits and _ (starting with a letter)`);
  }
  return s;
}

function paramOpts(v: unknown): ParamOpts {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object") fail("param options must be an object");
  const o = v as Record<string, unknown>;
  const out: ParamOpts = {};
  const min = optNum(o.min, "param min");
  if (min !== undefined) out.min = min;
  const max = optNum(o.max, "param max");
  if (max !== undefined) out.max = max;
  const label = optStr(o.label, "param label");
  if (label !== undefined) out.label = label;
  if (o.int === true) out.int = true;
  const step = optNum(o.step, "param step");
  if (step !== undefined) out.step = step;
  if (o.unit === "len") out.unit = "len";
  else if (o.unit !== undefined && o.unit !== null) fail(`param unit must be "len" or absent`);
  if (o.choices !== undefined && o.choices !== null) {
    if (!Array.isArray(o.choices) || o.choices.length > LIMITS.choices) {
      fail(`param choices must be an array of at most ${LIMITS.choices}`);
    }
    out.choices = (o.choices as unknown[]).map((c, i) => {
      const cc = (c ?? {}) as Record<string, unknown>;
      return {
        value: num(cc.value, `choice ${i} value`),
        label: str(cc.label, `choice ${i} label`),
      };
    });
  }
  return out;
}

function opSpec(v: unknown): OpSpec {
  if (typeof v !== "object" || v === null) fail("suggestOp needs an options object");
  const o = v as Record<string, unknown>;
  const kind = str(o.kind, "suggestOp kind", 32);
  if (!OP_KINDS.has(kind)) fail(`suggestOp kind must be one of ${[...OP_KINDS].join(", ")}`);
  if (!Array.isArray(o.targets)) fail("suggestOp targets must be an array of handles");
  const targets = (o.targets as unknown[]).map((t) => {
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0) {
      fail("suggestOp targets must be handles this run drew");
    }
    return t as number;
  });
  const depth = o.depth === "through" ? "through" : num(o.depth, "suggestOp depth");
  const spec: OpSpec = {
    name: str(o.name, "suggestOp name"),
    kind: kind as OpSpec["kind"],
    targets,
    depth,
  };
  if (o.cornerStyle === "dogbone" || o.cornerStyle === "tbone") spec.cornerStyle = o.cornerStyle;
  const stepdown = optNum(o.stepdown, "suggestOp stepdown");
  if (stepdown !== undefined) spec.stepdown = stepdown;
  const tool = optNum(o.toolDiameter, "suggestOp toolDiameter");
  if (tool !== undefined) {
    if (tool <= 0) fail("suggestOp toolDiameter must be above 0");
    spec.toolDiameter = tool;
  }
  const widest = optNum(o.maxToolDiameter, "suggestOp maxToolDiameter");
  if (widest !== undefined) {
    if (widest <= 0) fail("suggestOp maxToolDiameter must be above 0");
    spec.maxToolDiameter = widest;
  }
  if (o.tabs === false) spec.tabs = false;
  return spec;
}

/**
 * Apply one normalised call to `s`. `handles` collects the handle of every
 * entity drawn so far (index = entity index), which is how `suggestOp` targets
 * and `build`'s return value — indices in the log — become handles again.
 * Returns the new handle for a drawing call, the param's value for `param`.
 */
export function applyCall(s: Sketch, c: Call, handles: Handle[]): Handle | number | undefined {
  const drew = (h: Handle): Handle => {
    handles.push(h);
    return h;
  };
  switch (c[0]) {
    case "line":
      return drew(s.line(c[1], c[2]));
    case "circle":
      return drew(s.circle(c[1], c[2]));
    case "rect":
      return drew(s.rect(c[1], c[2]));
    case "polyline":
      return drew(s.polyline(c[1], { closed: c[2] }));
    case "polygon":
      return drew(s.polygon(c[1]));
    case "arc":
      return drew(s.arc(c[1], c[2], c[3], c[4]));
    case "bezier":
      return drew(s.bezier(c[1], c[2], c[3], c[4]));
    case "point":
      return drew(s.point(c[1]));
    case "param":
      if (s.params.length >= LIMITS.params) fail(`more than ${LIMITS.params} parameters`);
      return s.param(c[1], c[2], c[3]);
    case "note":
      s.note(c[1]);
      return undefined;
    case "variable":
      s.variable(c[1], c[2]);
      return undefined;
    case "key":
      s.key(c[1]);
      return undefined;
    case "layer":
      s.layer(c[1] ?? undefined, c[2] ?? undefined, c[3]);
      return undefined;
    case "suggestOp": {
      const { targets, ...rest } = c[1];
      const hs = targets.map((i) => handles[i] ?? fail(`suggestOp target ${i} was never drawn`));
      s.suggestOp({ ...rest, targets: hs });
      return undefined;
    }
  }
}

/**
 * Replay a sandboxed run onto `s` and return the handles `build` returned.
 * Every entry is re-checked: the log came out of a sandbox and is untrusted.
 */
export function replayRun(log: unknown, returned: unknown, s: Sketch): Handle[] {
  if (!Array.isArray(log)) fail("the plugin's result was not a call log");
  const entries = log as unknown[];
  if (entries.length > LIMITS.calls) fail(`more than ${LIMITS.calls} calls in one run`);
  const budget = { points: 0 };
  const handles: Handle[] = [];
  for (const raw of entries) applyCall(s, normalizeCall(raw, budget), handles);
  if (!Array.isArray(returned)) return [];
  return (returned as unknown[])
    .filter((i): i is number => typeof i === "number" && Number.isInteger(i))
    .map((i) => handles[i])
    .filter((h): h is Handle => h !== undefined);
}
