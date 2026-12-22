/**
 * Generator parameters from older files, upgraded as a document arrives
 * ({@link CADDocument.restore}: file open, undo, a worker's copy).
 *
 * The joint generators' fit gap was a parameter named `clearance`, and it did
 * not mean one thing. The finger-box's corners and the box-joint panel read it
 * as the gap at EACH face of a finger, and so did the sliding box's corners,
 * so a finger had twice that much room in total; the bottom grooves of those
 * same two boxes, the shelf's dados and the Finger Joint tool read it as the
 * total. One project-wide Joint
 * clearance (the formula `fit`) cannot drive both, and a fit-test coupon that
 * measures one number cannot be right for both.
 *
 * It is now `jointClearance`, and it is always the total: how much wider a slot
 * is than the part that goes into it. The new name is what tells an old file
 * from a new one, so this runs once per feature and never again.
 *
 * - finger-box, box-joint, sliding-box: an old `clearance` c becomes 2c, and a
 *   formula e becomes `2*(e)`. That cuts every finger exactly as before. The two
 *   boxes' bottom grooves read the same parameter, so they come out c wider
 *   than they were and the bottom c smaller: the safe direction, a bottom that
 *   still drops in. Geometry already in the file is untouched until the feature
 *   is rebuilt.
 * - cabinet-shelf: it always meant the total, so its parameter is only renamed.
 *
 * A spoilboard's T-track slots used to stop at the board's edges and now run
 * past them unless told not to. A cut that leaves the board is not something to
 * add to a saved job, where a clamp may stand, so a table saved with slots and
 * no `tSlotEnds` is given the answer it was drawn with.
 */
import type { FeatureInstance } from "./document";

/** The parameter every joint generator now names its fit gap. */
export const JOINT_CLEARANCE_PARAM = "jointClearance";

const LEGACY = "clearance";
/** Generators whose `clearance` was the gap at each face (half the total). */
const PER_FACE = new Set(["finger-box", "box-joint", "sliding-box"]);
/** Generators whose `clearance` was already the total. */
const TOTAL = new Set(["cabinet-shelf"]);

/** `f` with its older parameters brought up to date (above); `f` itself when there are none. */
export function upgradeFeatureParams(f: FeatureInstance): FeatureInstance {
  if (f.generatorId === "spoilboard-grid") {
    const hasSlots = f.params.tSlotWidth > 0 || f.paramExprs?.tSlotWidth !== undefined;
    return hasSlots && !("tSlotEnds" in f.params) ? { ...f, params: { ...f.params, tSlotEnds: 0 } } : f;
  }
  const perFace = PER_FACE.has(f.generatorId);
  if (!perFace && !TOTAL.has(f.generatorId)) return f;
  const hasValue = LEGACY in f.params;
  const hasExpr = f.paramExprs !== undefined && LEGACY in f.paramExprs;
  if (!hasValue && !hasExpr) return f;

  const params = { ...f.params };
  const paramExprs = f.paramExprs ? { ...f.paramExprs } : undefined;
  const value = params[LEGACY];
  const expr = paramExprs?.[LEGACY];
  delete params[LEGACY];
  if (paramExprs) delete paramExprs[LEGACY];
  // A file that already says `jointClearance`, as a value or a formula, meant
  // the new figure: the stray old keys are dropped, not carried over, since an
  // old formula would override a new value the moment it resolved.
  const hasNew = JOINT_CLEARANCE_PARAM in params || (paramExprs !== undefined && JOINT_CLEARANCE_PARAM in paramExprs);
  if (!hasNew) {
    if (hasValue && Number.isFinite(value)) params[JOINT_CLEARANCE_PARAM] = perFace ? 2 * value : value;
    if (paramExprs && expr !== undefined) paramExprs[JOINT_CLEARANCE_PARAM] = perFace ? `2*(${expr})` : expr;
  }
  const out: FeatureInstance = { ...f, params };
  if (paramExprs && Object.keys(paramExprs).length > 0) out.paramExprs = paramExprs;
  else delete out.paramExprs;
  return out;
}
