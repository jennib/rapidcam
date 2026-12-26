/**
 * What changed between two versions of a `.rcam` design.
 *
 * This is {@link mergeRcam}'s comparison walk with the writing taken out: the
 * same identity model (every collection keyed by `id`), the same
 * key-order-independent equality (`canonical`), so a diff and a merge can never
 * disagree about whether two objects are the same object. Both are imported
 * from ../io/rcamMerge rather than restated here — a second comparison would be
 * a second answer to "did this change", and the two would drift.
 *
 * Nothing here is persisted. Compare is a view, so no `.rcam` field is added
 * and the schema's four-place update does not apply.
 */

import { byId, canonical } from "./rcamMerge";
import type { RcamFile } from "./fileio";

/** How one object differs between the two files. */
export type DiffClass = "added" | "removed" | "changed";

export interface ObjectDiff {
  /** The object's id. For a re-identified pair this is the AFTER file's id. */
  id: string;
  cls: DiffClass;
  /** The object as the BEFORE file has it — absent when it was added. */
  before?: Record<string, unknown>;
  /** The object as the AFTER file has it — absent when it was removed. */
  after?: Record<string, unknown>;
  /**
   * Dotted paths of the fields that actually differ (`changed` only), e.g.
   * `center.x`. The whole entity goes amber on the canvas, but a rectangle with
   * one corner moved differs in one field, and saying which is the difference
   * between "this changed" and "this was redrawn".
   */
  fields?: string[];
}

export interface RcamDiff {
  /** Geometry changes — the ones the canvas can show. */
  entities: ObjectDiff[];
  /**
   * Changes OUTSIDE `entities`: toolpaths, layers, dimensions, tools, stock,
   * origin, machine kind. The canvas cannot draw these, and a compare view that
   * silently ignored them would report "no changes" on a file whose cut depth
   * had doubled. Counted and named, never hidden.
   */
  other: (ObjectDiff & { collection: string })[];
  /**
   * Counts of `entities` ONLY — these label the canvas's class toggles, so
   * folding in a changed toolpath would put a number on a swatch that draws
   * nothing. What `other` holds is reported as its own figure.
   */
  counts: { added: number; removed: number; changed: number };
}

/**
 * Collections compared object-by-object. `entities` is handled separately.
 *
 * `fonts` and `images` are deliberately absent. They are embedded PAYLOAD, not
 * design: opening a text design and saving it embeds ~100 KB of font outlines
 * that were resolved from the bundle before, so comparing them would report a
 * huge change on a file where nobody moved anything. A font that genuinely
 * changed shows up where it matters anyway — in the text entity that uses it.
 */
const OTHER_COLLECTIONS = [
  "boards",
  "groups",
  "blockDefinitions",
  "features",
  "layers",
  "constraints",
  "dimensions",
  "variables",
  "bindings",
  "patterns",
  "fingerJoints",
  "operations",
  "tools",
] as const satisfies readonly (keyof RcamFile)[];

/**
 * Single-valued fields worth reporting; each is one pseudo-object in `other`.
 *
 * `name` is deliberately absent. It is not a design field — it is the filename
 * the document was last saved under, written by `serializeDoc(doc,
 * currentFileName)` at every save site. Comparing two files therefore always
 * found it different, because having different names is what makes them two
 * files, and every compare opened by reporting a change nobody made.
 *
 * `cutsView` is absent too: where the Show cuts slider was left is not a change to the
 * design.
 */
const SCALARS = [
  "canvas",
  "displayUnit",
  "stockThickness",
  "fitAllowance",
  "material",
  "stockRect",
  "nestSheets",
  "origin",
  "machineKind",
  "endPosition",
  "toolChangePosition",
  "flip",
  "rotary",
  "metadata",
] as const satisfies readonly (keyof RcamFile)[];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Below this, two coordinates are the same coordinate.
 *
 * Editing anything in a constrained design re-runs the solve, and a converged
 * least-squares solve lands a hair away from where it landed last time. Measured
 * on the mounting plate: moving one hole reported four OTHER entities as changed
 * by 1e-8 to 1e-9 mm — geometry nobody touched, in a design with four dimensions
 * on it. Byte equality makes the feature cry wolf on its first honest use.
 *
 * Set one order above the ~1e-5 mm noise floor that `aiCheck`'s DRIFT_TOLERANCE_MM
 * is derived from, and two hundred times below 0.02 mm, about the finest thing a
 * hobby CNC will hold. It is deliberately NOT that 0.01 mm constant: aiCheck asks
 * "did a re-solve move this design", where a real move is what matters, and a
 * diff asks "did a person change this", where 0.01 mm is a change worth seeing.
 * Same underlying fact, different questions, so the number stays separate rather
 * than being shared into meaninglessness.
 */
const NOISE_FLOOR_MM = 1e-4;

/**
 * Deep equality where numbers only have to be close. Everything else — strings,
 * booleans, key sets, array lengths — is exact.
 */
function sameValue(a: unknown, b: unknown): boolean {
  // `canonical` renders undefined and null alike (both "null"), which is right
  // for a key that is simply absent and wrong for a value that is explicitly
  // null — null persists, undefined does not. Settled here, before the fallback.
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === "number" && typeof b === "number") {
    return a === b || Math.abs(a - b) < NOISE_FLOOR_MM;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => sameValue(v, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set(
      [...Object.keys(a), ...Object.keys(b)].filter(
        (k) => a[k] !== undefined || b[k] !== undefined,
      ),
    );
    for (const k of keys) if (!sameValue(a[k], b[k])) return false;
    return true;
  }
  return canonical(a) === canonical(b);
}

/**
 * The dotted paths at which two objects differ.
 *
 * Arrays are leaves, matching the merge: a polyline's `points` is an ordered
 * whole, and "points[7].x changed" invites reading a spliced list as a real
 * shape. `points` changing is the honest report.
 */
function changedFields(a: unknown, b: unknown, prefix = ""): string[] {
  if (sameValue(a, b)) return [];
  if (!isPlainObject(a) || !isPlainObject(b)) return [prefix || "."];
  const out: string[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === "id") continue;
    out.push(...changedFields(a[key], b[key], prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

/**
 * An object's canonical form with `id` removed — its identity as GEOMETRY.
 *
 * Numbers are QUANTISED to the noise floor so two instances a solver hair apart
 * hash together; without that, a regenerated pattern whose coordinates were
 * recomputed rather than copied would miss the collapse below and light the
 * whole array up. Values either side of a bucket boundary hash apart, which
 * fails in the safe direction: a change is reported that a person can dismiss,
 * never a change hidden.
 */
function shapeKey(o: unknown): string {
  const quantise = (v: unknown): unknown => {
    if (typeof v === "number") return Math.round(v / NOISE_FLOOR_MM);
    if (Array.isArray(v)) return v.map(quantise);
    if (isPlainObject(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) if (k !== "id") out[k] = quantise(x);
      return out;
    }
    return v;
  };
  return canonical(quantise(o));
}

/**
 * Compare one id-keyed collection. Returns the differences only; an object
 * present and equal on both sides is not reported at all.
 */
function diffCollection(
  a: readonly unknown[] | undefined,
  b: readonly unknown[] | undefined,
): ObjectDiff[] {
  const before = byId(a);
  const after = byId(b);
  const out: ObjectDiff[] = [];
  // Follow the AFTER file's order (which is DRAW order for entities), then the
  // removals. Never sorted: a diff that reorders the design is describing a
  // different document from the one on screen.
  for (const [id, obj] of after) {
    const old = before.get(id);
    if (old === undefined) {
      out.push({ id, cls: "added", after: obj as Record<string, unknown> });
    } else if (!sameValue(old, obj)) {
      out.push({
        id,
        cls: "changed",
        before: old as Record<string, unknown>,
        after: obj as Record<string, unknown>,
        fields: changedFields(old, obj),
      });
    }
  }
  for (const [id, obj] of before) {
    if (!after.has(id)) out.push({ id, cls: "removed", before: obj as Record<string, unknown> });
  }
  return out;
}

/**
 * Drop added/removed pairs that are the SAME GEOMETRY under a different id.
 *
 * Identity here is the id, and that is right for a merge — but it over-reports
 * badly on one very common edit. Regenerating a pattern mints a fresh id for
 * every instance, so a 40-hole array that did not move by a thousandth of a
 * millimetre compares as 40 removals and 40 additions: the whole array lights up
 * red, and the design is unchanged. That frame is how someone stops trusting the
 * feature, so the ids get a second opinion from the geometry.
 *
 * Pairing is a MULTISET match, not a lookup: a design that legitimately gained a
 * second identical circle keeps one addition, because only as many removals as
 * there are can absorb them.
 *
 * Only exact equality collapses. A re-identified entity that also moved stays an
 * add plus a remove — guessing which new shape "is" which old one is a matching
 * problem with no right answer, and inventing one would report a move that
 * nobody made.
 */
function collapseReidentified(diffs: ObjectDiff[]): ObjectDiff[] {
  const removedByShape = new Map<string, ObjectDiff[]>();
  for (const d of diffs) {
    if (d.cls !== "removed") continue;
    const k = shapeKey(d.before);
    const list = removedByShape.get(k);
    if (list) list.push(d);
    else removedByShape.set(k, [d]);
  }
  if (removedByShape.size === 0) return diffs;

  const cancelled = new Set<ObjectDiff>();
  for (const d of diffs) {
    if (d.cls !== "added") continue;
    const list = removedByShape.get(shapeKey(d.after));
    const match = list?.pop();
    if (!match) continue;
    cancelled.add(d);
    cancelled.add(match);
  }
  return cancelled.size === 0 ? diffs : diffs.filter((d) => !cancelled.has(d));
}

/** Compare two `.rcam` files. `a` is the older/base version, `b` the current one. */
export function diffRcam(a: RcamFile, b: RcamFile): RcamDiff {
  const entities = collapseReidentified(diffCollection(a.entities, b.entities));

  const other: RcamDiff["other"] = [];
  for (const key of OTHER_COLLECTIONS) {
    for (const d of diffCollection(
      a[key] as unknown[] | undefined,
      b[key] as unknown[] | undefined,
    ))
      other.push({ ...d, collection: key });
  }
  for (const key of SCALARS) {
    // A scalar is presented as a one-field pseudo-object so the change list can
    // read it the same way it reads everything else — `stockThickness` 12 -> 18
    // is a change a person wants the numbers for, not just a count.
    if (!sameValue(a[key], b[key]))
      other.push({
        collection: "document",
        id: key,
        cls: "changed",
        before: { value: a[key] } as Record<string, unknown>,
        after: { value: b[key] } as Record<string, unknown>,
        fields: ["value"],
      });
  }

  const counts = { added: 0, removed: 0, changed: 0 };
  for (const d of entities) counts[d.cls]++;
  return { entities, other, counts };
}
