/**
 * Run one plugin generator against a recording proxy (sandbox side).
 *
 * The proxy is the `s` a plugin's `build(s)` receives. It looks like the
 * built-in {@link Sketch} vocabulary — the same method names and arguments —
 * but every call goes through {@link normalizeCall} into a log and is applied to
 * a real Sketch, so the handles the plugin gets back are computed by the app's
 * own entity code. See calls.ts for why the log, and not the geometry, crosses
 * back to the app.
 *
 * Runs in the sandbox worker (runtime/worker.ts) and in Node (the CLI check and
 * the tests), never on the app's page.
 */

import { type Handle, Sketch, type SketchInputs } from "../generators/sketch";
import {
  applyCall,
  type Call,
  LIMITS,
  normalizeCall,
  PluginCallError,
  type RunResult,
} from "./calls";

/** The `s` a plugin's `build(s)` is given. */
export function makeRecorder(inputs: SketchInputs): {
  api: Record<string, unknown>;
  log: Call[];
  indexOf: (h: unknown) => number;
  /** The real sketch the plugin drew on, whose handles it was given. */
  sketch: Sketch;
} {
  const sketch = new Sketch(inputs);
  const log: Call[] = [];
  const handles: Handle[] = [];
  const index = new Map<unknown, number>();
  const budget = { points: 0 };

  const emit = (raw: unknown[]): unknown => {
    if (log.length >= LIMITS.calls)
      throw new PluginCallError(`more than ${LIMITS.calls} calls in one run`);
    const call = normalizeCall(raw, budget);
    const before = handles.length;
    const out = applyCall(sketch, call, handles);
    log.push(call);
    if (handles.length > before) index.set(out, before);
    return out;
  };
  const indexOf = (h: unknown): number => {
    const i = index.get(h);
    if (i === undefined)
      throw new PluginCallError("a handle passed to suggestOp was not drawn by this run");
    return i;
  };

  const api: Record<string, unknown> = {
    stock: Object.freeze({ ...inputs.stock }),
    displayUnit: inputs.displayUnit,
    len: (mm: number, precision?: number) => sketch.len(mm, precision),
    line: (a: unknown, b: unknown) => emit(["line", a, b]),
    circle: (c: unknown, r: unknown) => emit(["circle", c, r]),
    rect: (corner: unknown, size: unknown) => emit(["rect", corner, size]),
    polyline: (points: unknown, opts?: { closed?: unknown }) =>
      emit(["polyline", points, opts?.closed === true]),
    polygon: (o: unknown) => emit(["polygon", o]),
    arc: (c: unknown, r: unknown, a0: unknown, a1: unknown) => emit(["arc", c, r, a0, a1]),
    bezier: (p0: unknown, p1: unknown, p2: unknown, p3: unknown) =>
      emit(["bezier", p0, p1, p2, p3]),
    point: (p: unknown) => emit(["point", p]),
    param: (name: unknown, def: unknown, opts?: unknown) => emit(["param", name, def, opts]),
    note: (text: unknown) => {
      emit(["note", text]);
    },
    variable: (name: unknown, expr: unknown) => {
      emit(["variable", name, expr]);
    },
    key: (k: unknown) => {
      emit(["key", k]);
    },
    layer: (name?: unknown, color?: unknown, opts?: unknown) => {
      emit(["layer", name, color, opts]);
    },
    suggestOp: (spec: unknown) => {
      const o = (spec ?? {}) as Record<string, unknown>;
      const targets = Array.isArray(o.targets) ? o.targets.map(indexOf) : o.targets;
      emit(["suggestOp", { ...o, targets }]);
    },
    textToPath: () => {
      throw new PluginCallError("textToPath is not available to plugins yet");
    },
  };
  return { api: Object.freeze(api), log, indexOf, sketch };
}

/**
 * Call `build` once and package what it drew. Never throws: a plugin's own
 * error comes back as `{ ok: false, message }`, with the plugin's message.
 */
export function runRecorded(build: (s: unknown) => unknown, inputs: SketchInputs): RunResult {
  const rec = makeRecorder(inputs);
  try {
    const out = build(rec.api);
    const returned: number[] = [];
    if (Array.isArray(out)) {
      for (const h of out) {
        try {
          returned.push(rec.indexOf(h));
        } catch {
          // A returned value that is not a handle from this run is ignored: what
          // a generator returns is informational; what it DREW is the output.
        }
      }
    }
    return { ok: true, log: rec.log, returned };
  } catch (e) {
    return { ok: false, message: errorMessage(e) };
  }
}

export function errorMessage(e: unknown): string {
  // Duck-typed, not `instanceof Error`: a plugin's Error may come from another
  // realm (the Node vm's), where it is an Error but not OUR Error.
  const m = (e as { message?: unknown } | null)?.message;
  const msg = typeof m === "string" ? m : String(e);
  return msg.slice(0, LIMITS.text) || "the plugin failed without a message";
}
