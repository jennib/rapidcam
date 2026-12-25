/**
 * Choosing a cutter from the user's tool library, for an operation the app is
 * making on the user's behalf: a generator's suggested toolpaths, Suggest
 * Toolpaths, a cutout, a new toolpath's first tool, the bit a V-Carve imposes.
 *
 * The rule this file exists for: **the tool library is the only source of
 * cutters.** Before it, every one of those paths invented a tool. A generator
 * asked for "⌀6 end mill, T1" and got it, whatever T1 was in the library (a 1/8"
 * end mill out of the box); a new toolpath started as the same ⌀6 T1; a V-Carve
 * turned that end mill into a V-bit and kept its number. The benchmark's makers
 * hit the resulting tool-number clash in four jobs out of six, and a tool that
 * existed nowhere but in the job.
 *
 * A picked tool is LINKED (`toolId`), embedded in the document so the file stays
 * self-contained, and seeds the operation's T-number: the same three things
 * "Load from Library" in the toolpath dialog has always done by hand.
 */

import type { Unit } from "../core/units";
import { type MaterialId, toolForMaterial } from "./materials";
import { type CAMOperation, cutterKey, resolveOpTool, type ToolDef, type ToolType } from "./types";

/** What an operation needs from a cutter. */
export interface ToolWant {
  toolType: ToolType;
  /**
   * The diameter the caller would choose given a free hand, mm. The pick is the
   * library tool closest to it. For a drill it is the hole, and only that size
   * will do.
   */
  preferred: number;
  /**
   * The widest cutter the cut can take at all, mm: a slot's width, a groove's.
   * Nothing wider is ever picked. Defaults to `preferred`, which is always safe
   * and sometimes needlessly small; a caller that knows the real limit says so.
   */
  max?: number;
  /**
   * A test only the caller can make, e.g. "does a cutter this wide get into
   * this hole at all". Applied after `max`.
   */
  fits?: (diameter: number) => boolean;
  /**
   * The unit the person draws in. A tool in that unit is picked before any in
   * the other: a ⌀6 cut in an inch job gets the 1/4" end mill, not a 6 mm one
   * that happens to be closer. One in the other unit is still picked when it
   * is the only one that fits. Absent, unit plays no part.
   */
  unit?: Unit;
}

/** How close a drill must be to the hole it makes, mm. Drills come in steps far coarser. */
export const DRILL_TOLERANCE_MM = 0.02;

/**
 * The largest round hole a plain drill is asked to make. A drill bit is a
 * catalogue item at a few millimetres; past about a centimetre a round hole is
 * cut as an inside profile, the way a shop would cut it.
 *
 * A judgement, not a measurement. Change it here and the tests pin the rule.
 */
export const DRILL_MAX_MM = 12;

/**
 * 0 for a tool in `unit`, 1 for one in the other; 0 for every tool when no unit
 * is asked for. A tool saved without a unit is millimetres, as everywhere else.
 */
function unitRank(t: ToolDef, unit: Unit | undefined): number {
  return unit === undefined || (t.unit ?? "mm") === unit ? 0 : 1;
}

/** A tool the user has given a slot to sorts first: it posts the number they chose. */
function byNumber(a: ToolDef, b: ToolDef): number {
  const an = typeof a.number === "number" ? a.number : Number.POSITIVE_INFINITY;
  const bn = typeof b.number === "number" ? b.number : Number.POSITIVE_INFINITY;
  return an - bn;
}

/**
 * The library tool for `want`, or undefined when none fits.
 *
 * Same type only: a ball nose is not a stand-in for an end mill on a flat-floored
 * pocket, and a V-bit's diameter is not its cut width. Among those that fit, one
 * in `want.unit` before any in the other, then the one closest to `preferred`;
 * on a tie, the smaller (the cut was planned for at
 * most `preferred`), then the one with a T-number, then the lower number, then
 * library order. A drill must be the hole's own size.
 */
export function pickLibraryTool(library: readonly ToolDef[], want: ToolWant): ToolDef | undefined {
  const max = want.max ?? want.preferred;
  const candidates = library.filter((t) => {
    if (t.toolType !== want.toolType || !(t.diameter > 0)) return false;
    if (want.toolType === "drill") return Math.abs(t.diameter - want.preferred) <= DRILL_TOLERANCE_MM;
    if (t.diameter > max + 1e-9) return false;
    return want.fits ? want.fits(t.diameter) : true;
  });
  if (candidates.length === 0) return undefined;
  const order = new Map(library.map((t, i) => [t, i] as const));
  return [...candidates].sort((a, b) => {
    const ua = unitRank(a, want.unit) - unitRank(b, want.unit);
    if (ua !== 0) return ua;
    const da = Math.abs(a.diameter - want.preferred);
    const db = Math.abs(b.diameter - want.preferred);
    if (Math.abs(da - db) > 1e-9) return da - db;
    if (Math.abs(a.diameter - b.diameter) > 1e-9) return a.diameter - b.diameter;
    return byNumber(a, b) || (order.get(a) ?? 0) - (order.get(b) ?? 0);
  })[0];
}

/**
 * The library's tool of this type the user reaches for first: one in `unit`
 * before any in the other, then the lowest T-number, then library order. For a cut whose size comes from the tool rather
 * than the drawing (a V-carve's V-bit, a relief's ball nose) or a new toolpath
 * that has nothing to go on yet.
 */
export function firstToolOfType(
  library: readonly ToolDef[],
  toolType: ToolType,
  unit?: Unit,
): ToolDef | undefined {
  const all = library.filter((t) => t.toolType === toolType);
  const order = new Map(library.map((t, i) => [t, i] as const));
  return [...all].sort(
    (a, b) =>
      unitRank(a, unit) - unitRank(b, unit) || byNumber(a, b) || (order.get(a) ?? 0) - (order.get(b) ?? 0),
  )[0];
}

/**
 * Put a copy of `tool` in a document's tool list, REPLACING the job's copy of
 * the same tool. Only for a tool the person loaded by hand: every toolpath
 * linked to it reads its feeds from that copy (`resolveOpTool`), so replacing it
 * changes cuts they did not touch. That is what "Load from Library" has always
 * meant, and nothing the app does on its own may do it.
 */
export function embedTool(docTools: ToolDef[], tool: ToolDef, material: MaterialId | undefined): ToolDef {
  const copy = { ...toolForMaterial(tool, material) };
  const i = docTools.findIndex((t) => t.id === tool.id);
  if (i >= 0) docTools[i] = copy;
  else docTools.push(copy);
  return copy;
}

/**
 * The job's copy of `tool`, adding one if the job has none. For a tool the app
 * chose: the job's copy stands, whatever the library says now.
 *
 * `material` is the job's (`doc.material`), and REQUIRED on this, `embedTool`
 * and `libraryInJob` on purpose: these three are every way a library tool gets
 * into a job, so a copy made here carries the material's published numbers
 * (`toolForMaterial`) and nothing downstream has to know materials exist. Every
 * toolpath reads its feeds from the job's copy (`resolveOpTool`), so a copy made
 * without them would post the library's numbers while the job says Hardwood.
 */
export function adoptTool(docTools: ToolDef[], tool: ToolDef, material: MaterialId | undefined): ToolDef {
  const mine = docTools.find((t) => t.id === tool.id);
  if (mine) return mine;
  const copy = { ...toolForMaterial(tool, material) };
  docTools.push(copy);
  return copy;
}

/**
 * The library as this job sees it: each tool replaced by the job's own copy
 * where it has one. Pick from this, not the raw library, so the fit check runs
 * against the cutter that will actually cut: a job's 1/4" end mill is the one
 * its toolpaths resolve to, even after the library's has been edited. A tool
 * the job has no copy of yet is shown as it would cut the job's material, so
 * what a dialog shows before the pick is what `adoptTool` puts in the job.
 */
export function libraryInJob(
  library: readonly ToolDef[],
  docTools: readonly ToolDef[],
  material: MaterialId | undefined,
): ToolDef[] {
  const mine = new Map(docTools.map((t) => [t.id, t] as const));
  return library.map((t) => mine.get(t.id) ?? toolForMaterial(t, material));
}

/** What makes two cutters one, for numbering. */
export type CutterShape = Pick<
  CAMOperation,
  "toolType" | "diameter" | "vAngle" | "tipDiameter" | "tipFlat" | "neckDiameter" | "reach"
> & {
  toolId?: string;
};

/**
 * The T-number for a cutter the app is putting in a job: `slot` (the library
 * tool's own number) unless the job already says otherwise.
 *
 *  1. A toolpath in the job already runs this very tool: its number. Two numbers
 *     for one bit is a tool change for nothing.
 *  2. The tool's slot, unless a DIFFERENT cutter in the job holds it, as one does
 *     in any file made before tools came from the library. The job's numbering
 *     wins: renumbering a toolpath nobody touched is not this code's to do.
 *  3. The lowest number neither the job nor the library has given out.
 *
 * "Different" is pre-flight's own reckoning (`distinctCutters` in lint.ts): a
 * different shape, or the same shape on another library tool where both are
 * linked. Anything looser and this hands out the clash that check reports.
 */
export function toolNumberInJob(
  cutter: CutterShape,
  slot: number | undefined,
  jobOps: readonly CAMOperation[],
  docTools: ToolDef[],
  library: readonly ToolDef[],
): number {
  const known = new Set(docTools.map((t) => t.id));
  const linkedId = (o: { toolId?: string }): string | undefined =>
    o.toolId && known.has(o.toolId) ? o.toolId : undefined;
  const mine = linkedId(cutter);
  if (mine) {
    const same = jobOps.find((o) => linkedId(o) === mine);
    if (same) return same.toolNumber;
  }
  if (typeof slot === "number") {
    const shape = cutterKey(cutter as CAMOperation);
    const other = (o: CAMOperation): boolean => {
      if (cutterKey(resolveOpTool(o, docTools)) !== shape) return true;
      const theirs = linkedId(o);
      return !!mine && !!theirs && theirs !== mine;
    };
    if (!jobOps.some((o) => o.toolNumber === slot && other(o))) return slot;
  }
  const taken = new Set<number>(jobOps.map((o) => o.toolNumber));
  for (const t of library) if (typeof t.number === "number") taken.add(t.number);
  for (const t of docTools) if (typeof t.number === "number") taken.add(t.number);
  let n = 1;
  while (taken.has(n)) n++;
  return n;
}

/**
 * Mirror a tool's geometry and feeds into the operation's own fields: the
 * fallback `resolveOpTool` reads if the link is ever lost.
 */
export function mirrorToolOntoOp(op: CAMOperation, tool: ToolDef): void {
  op.toolType = tool.toolType;
  op.diameter = tool.diameter;
  if (tool.vAngle !== undefined) op.vAngle = tool.vAngle;
  if (tool.tipAngle !== undefined) op.tipAngle = tool.tipAngle;
  if (tool.tipDiameter !== undefined) op.tipDiameter = tool.tipDiameter;
  if (tool.tipFlat !== undefined) op.tipFlat = tool.tipFlat;
  if (tool.neckDiameter !== undefined) op.neckDiameter = tool.neckDiameter;
  if (tool.reach !== undefined) op.reach = tool.reach;
  op.feedrate = tool.feedrate;
  op.plungeRate = tool.plungeRate;
  op.spindleSpeed = tool.spindleSpeed;
  op.safeZ = tool.safeZ;
}

/**
 * Make `op` run `tool`: link it, mirror the tool onto it (`mirrorToolOntoOp`),
 * and seed the T-number and pass depth the way loading it by hand does. A seed:
 * neither is touched where a formula drives it.
 */
export function linkOpToTool(op: CAMOperation, tool: ToolDef): void {
  op.toolId = tool.id;
  mirrorToolOntoOp(op, tool);
  if (typeof tool.number === "number" && op.paramExprs?.toolNumber === undefined) op.toolNumber = tool.number;
  if (typeof tool.stepdown === "number" && tool.stepdown > 0 && op.paramExprs?.stepdown === undefined) {
    op.stepdown = tool.stepdown;
  }
}
