/**
 * Tool, Depth, Stepdown and Feed of toolpaths that are already in the job, changed for one
 * or for several at once: what the toolpath list types into.
 *
 * It is the second way to change these four, beside the toolpath form, and the two must leave
 * the same toolpath behind (test/quickEditList.test.ts does both and compares the programs). So
 * the rules the form applies are here too: a feed that is typed lets go of the library tool,
 * because a linked toolpath cuts at its tool's feed whatever its own field says; a typed
 * number takes the place of a formula, or the next solve would put the old one back; and a
 * relief's two passes share one depth.
 *
 * Headless, and nothing here changes the document: each function returns the new operations
 * for the caller to put in place, or null when nothing would change, so that no undo step is
 * spent on it.
 */

import { THROUGH_DEPTH_EXPR } from "../generators/suggestOps";
import type { CADDocument } from "../model/document";
import { uniqueId } from "../model/ids";
import { applyOpParam, clampOpParam } from "../model/variables";
import { holesNotOfSize } from "./lint";
import { drillAsProfileInside } from "./lintFix";
import { reliefToolSupported } from "./reliefEncoding";
import { findReliefPair, reliefImageIds } from "./reliefOps";
import { adoptTool, linkOpToTool, toolNumberInJob } from "./toolPick";
import {
  type CAMOperation,
  type CAMOpType,
  cloneOperation,
  cutterKey,
  DEFAULTS,
  resolveOpTool,
  type ToolDef,
  type ToolType,
} from "./types";

export type QuickNumber = "depth" | "stepdown" | "feedrate";
export type QuickField = "tool" | QuickNumber;

const ALL: readonly QuickField[] = ["tool", "depth", "stepdown", "feedrate"];

/**
 * The fields that change what each type cuts. One that does nothing is left out, not shown:
 * a drill goes down at its plunge rate and never reads Feed, a chamfer's depth comes from its
 * width, and a V-carve takes its depth from the lettering, in steps of its own.
 */
const FIELDS: Readonly<Record<CAMOpType, readonly QuickField[]>> = {
  profile: ALL,
  pocket: ALL,
  engrave: ALL,
  score: ALL,
  face: ALL,
  "relief-rough": ALL,
  drill: ["tool", "depth"],
  chamfer: ["tool", "stepdown", "feedrate"],
  vcarve: ["tool", "depth", "feedrate"],
  inlay: ["tool", "depth", "feedrate"],
  thread: ["tool", "depth", "feedrate"],
  "drag-knife": ["depth", "feedrate"],
  "tuft-line": [],
  "tuft-fill": [],
};

/** What can be changed on `op` in the list. Nothing on a laser or a tufting gun: other numbers count there. */
export function quickFieldsOf(op: CAMOperation, doc: CADDocument): readonly QuickField[] {
  // `??` for a type this version does not know.
  return doc.isLaser || doc.isTufting ? [] : (FIELDS[op.type] ?? []);
}

/** A number in mm or mm/min, and the formula behind it if it has one. A depth is negative. */
export interface QuickValue {
  mm: number;
  expr?: string;
}

const isReliefFinish = (op: CAMOperation, doc: CADDocument): boolean =>
  op.type === "engrave" && reliefImageIds(op, doc).length > 0;

const isLinked = (op: CAMOperation, doc: CADDocument): boolean =>
  op.toolId !== undefined && doc.tools.some((t) => t.id === op.toolId);

/** What `field` is now: the number the program is made from, which for a linked tool's feed is the tool's. */
export function quickValueOf(op: CAMOperation, field: QuickNumber, doc: CADDocument): QuickValue {
  if (field === "feedrate") {
    return isLinked(op, doc)
      ? { mm: resolveOpTool(op, doc.tools).feedrate }
      : { mm: op.feedrate, expr: op.paramExprs?.feedrate };
  }
  if (field === "depth" && op.type === "inlay") {
    return { mm: -Math.abs(op.pocketDepth ?? DEFAULTS.pocketDepth), expr: op.paramExprs?.pocketDepth };
  }
  return { mm: op[field], expr: op.paramExprs?.[field] };
}

/** Is this the formula for all the way through the stock? */
export const isThrough = (expr: string | undefined): boolean =>
  expr !== undefined && expr.replace(/\s/g, "").replace(/^-/, "") === THROUGH_DEPTH_EXPR.slice(1);

/** Everything that says which cutter this is and how it is run. A tool change replaces all of it. */
const CUTTER_KEYS = [
  "diameter",
  "vAngle",
  "tipAngle",
  "tipDiameter",
  "tipFlat",
  "neckDiameter",
  "reach",
  "feedrate",
  "plungeRate",
  "spindleSpeed",
  "safeZ",
] as const;

function dropFormulas(op: CAMOperation, keys: readonly string[]): void {
  if (!op.paramExprs) return;
  for (const k of keys) delete op.paramExprs[k];
  if (Object.keys(op.paramExprs).length === 0) delete op.paramExprs;
}

/** `op` with `value` in `field`, or null when it has that already. */
function withNumber(
  op: CAMOperation,
  field: QuickNumber,
  value: QuickValue,
  doc: CADDocument,
): CAMOperation | null {
  const inlay = field === "depth" && op.type === "inlay";
  const key = inlay ? "pocketDepth" : field;
  const mm = clampOpParam(key, inlay ? Math.abs(value.mm) : value.mm);
  if (mm === null) return null;
  // A pocket depth is a size and not a level: "-stock/2" has to be turned round for it.
  const expr = inlay && value.expr !== undefined && value.mm < 0 ? `-(${value.expr})` : value.expr;
  const was = quickValueOf(op, field, doc);
  if (Math.abs(was.mm - (inlay ? -mm : mm)) < 1e-9 && was.expr === expr) return null;

  let out = cloneOperation(op);
  if (field === "feedrate" && isLinked(op, doc)) {
    // The cutter stays as it is; only the link goes, as in the form.
    out = cloneOperation(resolveOpTool(op, doc.tools));
    delete out.toolId;
    dropFormulas(out, CUTTER_KEYS);
  }
  applyOpParam(out, key, mm);
  if (expr === undefined) dropFormulas(out, [key]);
  else out.paramExprs = { ...out.paramExprs, [key]: expr };
  if (inlay) out.depth = -mm;
  if (field === "depth" && op.type === "drill") {
    // Through the board means all of the hole and not only the drill's point.
    if (isThrough(expr)) {
      if (resolveOpTool(op, doc.tools).toolType === "drill") out.drillTipThrough = true;
    } else if (isThrough(was.expr)) delete out.drillTipThrough;
  }
  return out;
}

/** The job with `value` in `field` of every toolpath in `ids` that has one, or null when that changes nothing. */
export function planQuickNumber(
  doc: CADDocument,
  ids: readonly string[],
  field: QuickNumber,
  value: QuickValue,
): CAMOperation[] | null {
  const want = new Set(ids);
  if (field === "depth") {
    // One model, two passes: a rough deeper than its finish cuts into the part.
    for (const op of doc.operations) {
      const pair = ids.includes(op.id) ? findReliefPair(op, doc) : null;
      if (pair) want.add(pair.id);
    }
  }
  let changed = false;
  const operations = doc.operations.map((op) => {
    const next =
      want.has(op.id) && quickFieldsOf(op, doc).includes(field) ? withNumber(op, field, value, doc) : null;
    if (next) changed = true;
    return next ?? op;
  });
  return changed ? operations : null;
}

// --- tools ---------------------------------------------------------------------------

/** Can `op` cut with this type of bit at all? The gates the form and the G-code put on it. */
export function toolTypeFits(op: CAMOperation, toolType: ToolType, doc: CADDocument): boolean {
  switch (op.type) {
    case "thread":
      return toolType === "thread-mill";
    case "chamfer":
    case "vcarve":
    case "inlay":
      return toolType === "v-bit";
    case "drill":
      // An end mill as wide as the hole drills it; a narrower one makes it a Profile (inside).
      return toolType === "drill" || toolType === "end-mill";
    case "relief-rough":
      return toolType === "end-mill" || toolType === "ball-nose" || toolType === "tapered-ball-nose";
    case "engrave":
      if (op.halftone) return toolType === "v-bit";
      if (isReliefFinish(op, doc)) {
        return reliefToolSupported({ toolType, reliefSteepPass: op.reliefSteepPass });
      }
  }
  // A drill has no edge on its side, and a thread mill's one tooth breaks doing anything else.
  return toolType !== "drill" && toolType !== "thread-mill";
}

/** One bit to choose: a library tool, or a bit that only the job has. */
export interface ToolChoice {
  key: string;
  /** Its T-number in this job, or in the library when the job does not run it. */
  number?: number;
  tool?: ToolDef;
  /** A toolpath that runs it, for a bit without a library tool. */
  op?: CAMOperation;
}

/** Names the bit a toolpath runs. Two toolpaths with one key run the same one. */
export function toolKeyOf(op: CAMOperation, doc: CADDocument): string {
  return isLinked(op, doc) ? `id:${op.toolId}` : `cut:${op.toolNumber}:${cutterKey(op)}`;
}

/** The bits every toolpath in `ids` can cut with: first those in the job, then the rest of the library. */
export function toolChoices(
  doc: CADDocument,
  ids: readonly string[],
  library: readonly ToolDef[],
): { inJob: ToolChoice[]; library: ToolChoice[] } {
  const ops = doc.operations.filter((o) => ids.includes(o.id) && quickFieldsOf(o, doc).includes("tool"));
  const fits = (type: ToolType) => ops.every((o) => toolTypeFits(o, type, doc));
  const inJob = new Map<string, ToolChoice>();
  for (const op of doc.operations) {
    if (!quickFieldsOf(op, doc).includes("tool")) continue;
    const key = toolKeyOf(op, doc);
    if (inJob.has(key) || !fits(resolveOpTool(op, doc.tools).toolType)) continue;
    const tool = isLinked(op, doc) ? doc.tools.find((t) => t.id === op.toolId) : undefined;
    inJob.set(key, { key, number: op.toolNumber, ...(tool ? { tool } : { op }) });
  }
  // A bit the job still carries though nothing runs it any more: the way back after a change.
  for (const tool of doc.tools) {
    const key = `id:${tool.id}`;
    if (!inJob.has(key) && fits(tool.toolType)) inJob.set(key, { key, number: tool.number, tool });
  }
  return {
    inJob: [...inJob.values()],
    library: library
      .filter((t) => !doc.tools.some((d) => d.id === t.id) && fits(t.toolType))
      .map((tool) => ({ key: `id:${tool.id}`, number: tool.number, tool })),
  };
}

/** A Drill toolpath that an end mill turned into a Profile (inside), all of it or some of its holes. */
export interface DrillTurned {
  /** The profile's id: the drill's own when it took every hole. */
  id: string;
  from: string;
  to: string;
  holes: number;
  all: boolean;
}

export interface QuickToolPlan {
  /** False when every toolpath stays as it was, and `tooWide` says why. */
  changed: boolean;
  operations: CAMOperation[];
  tools: ToolDef[];
  turned: DrillTurned[];
  /** Drill toolpaths that keep their bit, because this one is wider than a hole. */
  tooWide: string[];
}

/**
 * The job with every toolpath in `ids` on the bit `key` names ({@link toolChoices}). The job's
 * own copy of a tool stands, so no other toolpath on it changes.
 *
 * An end mill on a Drill toolpath: holes wider than it are cut to size, as a Profile (inside).
 * When it is wider than a hole the toolpath is left as it was and named in `tooWide`, since
 * both a drill and a profile would get that hole wrong.
 */
export function planQuickTool(
  doc: CADDocument,
  ids: readonly string[],
  key: string,
  library: readonly ToolDef[],
  /** What to call a profile that takes all or some of a drill's holes, in a job of `operations`. */
  profileName: (drill: CAMOperation, whole: boolean, operations: readonly CAMOperation[]) => string,
): QuickToolPlan | null {
  const tools = [...doc.tools];
  const put = putter(doc, ids, key, library, tools);
  if (!put) return null;
  const plan: QuickToolPlan = { changed: false, operations: [], tools, turned: [], tooWide: [] };
  const rest = [...doc.operations];
  while (rest.length > 0) {
    const op = rest.shift()!;
    const applies =
      ids.includes(op.id) && quickFieldsOf(op, doc).includes("tool") && toolKeyOf(op, doc) !== key;
    const next = applies ? put(cloneOperation(op)) : op;
    if (!applies || !toolTypeFits(op, next.toolType, doc)) {
      plan.operations.push(op);
      continue;
    }
    const off = op.type === "drill" && next.toolType !== "drill" ? holesNotOfSize(doc, op, next.diameter) : [];
    if (off.some((h) => h.diameter < next.diameter)) {
      plan.tooWide.push(op.name);
      plan.operations.push(op);
      continue;
    }
    plan.changed = true;
    if (op.type === "drill" && next.toolType !== "drill") delete next.drillTipThrough;
    if (off.length === 0) {
      plan.operations.push(next);
      continue;
    }
    const all = off.length === op.entityIds.length;
    const to = profileName(op, all, [...plan.operations, ...rest]);
    const profile = drillAsProfileInside(
      next,
      off.map((h) => h.id),
      to,
    );
    if (!all) {
      const moved = new Set(off.map((h) => h.id));
      next.entityIds = next.entityIds.filter((id) => !moved.has(id));
      profile.id = uniqueId("cam");
      plan.operations.push(next);
    }
    plan.operations.push(profile);
    plan.turned.push({ id: profile.id, from: op.name, to, holes: off.length, all });
  }
  return plan.changed || plan.tooWide.length > 0 ? plan : null;
}

/** What puts the bit `key` names on a copy of a toolpath. Adds it to `tools` if the job has none. */
function putter(
  doc: CADDocument,
  ids: readonly string[],
  key: string,
  library: readonly ToolDef[],
  tools: ToolDef[],
): ((op: CAMOperation) => CAMOperation) | null {
  const fresh = (op: CAMOperation): void => {
    // What the old bit had and the new one does not would make one bit read as two.
    for (const k of ["vAngle", "tipAngle", "tipDiameter", "tipFlat", "neckDiameter", "reach"] as const) {
      delete op[k];
    }
    dropFormulas(op, [...CUTTER_KEYS, "toolNumber"]);
  };
  if (key.startsWith("id:")) {
    const id = key.slice(3);
    const found = tools.find((t) => t.id === id) ?? library.find((t) => t.id === id);
    if (!found) return null;
    const tool = adoptTool(tools, found, doc.material);
    const same = doc.operations.find((o) => o.toolId === id);
    const number =
      same?.toolNumber ??
      toolNumberInJob(
        { ...tool, toolId: id },
        tool.number,
        doc.operations.filter((o) => !ids.includes(o.id)),
        tools,
        library,
      );
    return (op) => {
      fresh(op);
      linkOpToTool(op, tool);
      op.toolNumber = number;
      const angled = tool.toolType === "v-bit" || tool.toolType === "tapered-ball-nose";
      if (angled) op.vAngle ??= DEFAULTS.vAngle;
      if (tool.toolType === "tapered-ball-nose") op.tipDiameter ??= DEFAULTS.tipDiameter;
      if (tool.toolType === "drill") op.tipAngle ??= DEFAULTS.tipAngle;
      return op;
    };
  }
  const source = doc.operations.find((o) => toolKeyOf(o, doc) === key);
  if (!source) return null;
  return (op) => {
    fresh(op);
    delete op.toolId;
    op.toolType = source.toolType;
    op.toolNumber = source.toolNumber;
    for (const k of CUTTER_KEYS) if (source[k] !== undefined) Object.assign(op, { [k]: source[k] });
    return op;
  };
}
