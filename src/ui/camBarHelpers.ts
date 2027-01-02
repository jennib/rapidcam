/**
 * Pure helpers for the CAM toolpaths bar (no DOM, no class state).
 * Extracted from camBar.ts so the operation-matching / region-seeding logic can
 * be unit-tested and reasoned about independently of the dialog UI.
 */

import { chainOpenCurvesIntoLoops, collectClosedLoops } from "../cam/loops";
import { interiorPoint, resolveRegion, seedsFromEntityIds } from "../cam/regions";
import { reliefImageIds } from "../cam/reliefOps";
import type { CAMOperation, CAMOpType, ProfileSide, RegionRef } from "../cam/types";
import type { Vec2 } from "../core/vec2";
import { dist } from "../core/vec2";
import type { CADDocument } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
  TextEntity,
} from "../model/entities";
import { OP_TYPE_BY_COMBO, OP_TYPES } from "./camBar/opTypeInfo";

export type OpCombo =
  | "profile-outside"
  | "profile-inside"
  | "profile-on"
  | "pocket"
  | "engrave"
  | "drill"
  | "chamfer"
  | "vcarve"
  | "inlay"
  | "relief"
  | "score"
  | "face"
  | "tuft-line"
  | "tuft-fill"
  | "drag-knife"
  | "thread";

/**
 * Matches names produced by autoName(), e.g. "Pocket 2", "Profile (outside) 1".
 *
 * BUILT from the same table autoName reads, because these two were written out
 * separately and drifted: a name the regex doesn't match is treated as one the
 * user typed, so the dialog stops re-naming it when the type changes.
 */
export const AUTO_NAME_RE = new RegExp(
  `^(${OP_TYPES.map((t) => t.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}) \\d+$`,
);

/**
 * The op types whose two spellings coincide, so `comboOf` can hand the stored
 * type straight back. Written out rather than cast, because the two vocabularies
 * are free to diverge: `profile` and `relief-rough` above already do, and a cast
 * would let the NEXT divergence through silently as an OpCombo that no table,
 * diagram or dropdown has ever heard of.
 */
const COMBO_OF_TYPE: Record<Exclude<CAMOpType, "profile" | "relief-rough">, OpCombo> = {
  pocket: "pocket",
  engrave: "engrave",
  drill: "drill",
  chamfer: "chamfer",
  vcarve: "vcarve",
  inlay: "inlay",
  score: "score",
  face: "face",
  "tuft-line": "tuft-line",
  "tuft-fill": "tuft-fill",
  "drag-knife": "drag-knife",
  thread: "thread",
};

/**
 * The other direction: what a combo becomes when it is written to an operation.
 *
 * The inverse of {@link comboOf}, and a total `Record<OpCombo, …>` for the same
 * reason {@link COMBO_OF_TYPE} is written out rather than cast — a new combo is
 * a type error here instead of silently falling through to whatever the last
 * `else` happened to be. (It WAS an `else` branch, in a 45-line if/else chain in
 * `opDialog.ts`: every unrecognised combo quietly became a drill.)
 *
 * `side` is part of the same fact: it is what distinguishes the three `profile`
 * combos, and it is not free to disagree with the type it ships with.
 */
export const OP_SHAPE_OF_COMBO: Readonly<
  Record<OpCombo, { type: CAMOpType; side: ProfileSide }>
> = {
  "profile-outside": { type: "profile", side: "outside" },
  "profile-inside": { type: "profile", side: "inside" },
  "profile-on": { type: "profile", side: "on" },
  pocket: { type: "pocket", side: "outside" },
  engrave: { type: "engrave", side: "outside" },
  drill: { type: "drill", side: "outside" },
  chamfer: { type: "chamfer", side: "outside" },
  vcarve: { type: "vcarve", side: "outside" },
  inlay: { type: "inlay", side: "outside" },
  // The merged relief job writes its FINISH op as an engrave; the roughing op is
  // a separate "relief-rough" the dialog appends alongside it.
  relief: { type: "engrave", side: "outside" },
  score: { type: "score", side: "outside" },
  face: { type: "face", side: "inside" },
  "tuft-line": { type: "tuft-line", side: "outside" },
  "tuft-fill": { type: "tuft-fill", side: "outside" },
  "drag-knife": { type: "drag-knife", side: "outside" },
  thread: { type: "thread", side: "outside" },
};

export function comboOf(op: CAMOperation, doc?: CADDocument): OpCombo {
  if (op.type === "profile")
    return op.side === "on"
      ? "profile-on"
      : op.side === "outside"
        ? "profile-outside"
        : "profile-inside";
  // A relief is one merged job: its roughing pass OR its finish pass (an engrave
  // on an image) both present as the "3-D Relief" type. Without a doc an engrave
  // is just an engrave. On a laser machine, relief carving does not exist; an image
  // engrave is a raster laser engrave.
  if (op.type === "relief-rough") return "relief";
  if (op.type === "engrave" && doc && !doc.isLaser && reliefImageIds(op, doc).length > 0)
    return "relief";
  // A type this version does not know opens in the dialog as a plain profile, to be set right.
  return COMBO_OF_TYPE[op.type] ?? "profile-outside";
}

export function autoName(
  combo: OpCombo,
  doc: CADDocument,
  operations: readonly CAMOperation[] = doc.operations,
): string {
  const n = operations.filter((o) => comboOf(o, doc) === combo).length + 1;
  return `${OP_TYPE_BY_COMBO[combo].name} ${n}`;
}

/**
 * What to call the Profile (inside) that takes a drill's holes. A drill the owner named keeps
 * its name when the profile replaces it whole: "Screw holes" is still what those holes are.
 * An automatic "Drill 1" is not.
 */
export function drillAsProfileName(
  drill: CAMOperation,
  whole: boolean,
  doc: CADDocument,
  operations?: readonly CAMOperation[],
): string {
  return whole && !AUTO_NAME_RE.test(drill.name)
    ? drill.name
    : autoName("profile-inside", doc, operations);
}

/** The toolpath types a tufting machine has. */
const TUFT_COMBOS: readonly OpCombo[] = ["tuft-line", "tuft-fill"];

/** An open curve on its own: a line to follow, not a shape with an inside. */
function isOpenCurve(e: Entity): boolean {
  return (
    e instanceof LineEntity ||
    e instanceof ArcEntity ||
    e instanceof BezierEntity ||
    (e instanceof PolylineEntity && !e.closed) ||
    (e instanceof PolyBezierEntity && !e.closed)
  );
}

/**
 * Whether `picked` is nothing but open lines. Four lines that meet at their
 * corners are a closed shape, however they were drawn, and most DXF outlines
 * arrive that way: starting those on the line cut half a bit's width into the
 * part.
 */
function onlyOpenLines(picked: readonly Entity[]): boolean {
  return (
    picked.length > 0 &&
    picked.every(isOpenCurve) &&
    chainOpenCurvesIntoLoops(picked).loops.length === 0
  );
}

/**
 * The op-type a freshly opened toolpath dialog should start on:
 * - editing an existing op → its own type;
 * - a new op in a tufting doc → a fill, unless everything picked is an open
 *   line, which can only be followed;
 * - a new op in a laser doc → a beam-capable type (profile/engrave);
 * - a new mill op on nothing but open lines → on the line; lines that make a
 *   closed shape between them are that shape, not open lines;
 * - a new op whose selection includes a raster image → **Engrave** (laser) or
 *   **3-D Relief** (mill), because an image can only be engraved. Any other default
 *   would let the geometry list strip the image as "invalid for profile", leaving
 *   the op with no geometry (and Apply then rejecting it as an empty selection).
 */
export function defaultCombo(
  existing: CAMOperation | null,
  preSelected: Entity[],
  isLaser: boolean,
  doc: CADDocument,
): OpCombo {
  let combo: OpCombo = existing ? comboOf(existing, doc) : "profile-outside";
  // A tufting gun has its own two types and nothing else; a mill or laser op
  // carried over from another machine kind opens as one of them.
  if (doc.isTufting) {
    if (TUFT_COMBOS.includes(combo)) return combo;
    return onlyOpenLines(preSelected) ? "tuft-line" : "tuft-fill";
  }
  if (TUFT_COMBOS.includes(combo)) combo = isLaser ? "engrave" : "profile-outside";
  // Laser has no spindle/Z ops; keep only beam-capable types.
  if (
    isLaser &&
    combo !== "profile-outside" &&
    combo !== "profile-inside" &&
    combo !== "engrave" &&
    combo !== "score"
  )
    combo = "profile-outside";
  // A new mill op on nothing but open lines starts ON the line: outside and
  // inside need a closed shape.
  if (!existing && !isLaser && onlyOpenLines(preSelected)) combo = "profile-on";
  // A new op on an image starts as the merged relief job (mill) or engrave (laser).
  if (!existing && preSelected.some((e) => e instanceof RasterImageEntity)) {
    combo = isLaser ? "engrave" : "relief";
  }
  return combo;
}

export interface OpSelectionCheck {
  /** Selected entity ids that are valid for this op type (the op's actual targets). */
  validIds: string[];
  /** A user-facing reason when nothing valid is selected, else null. */
  error: string | null;
}

/**
 * Validate a toolpath's target selection for its op type. Returns the subset of
 * the selection valid for `combo`; when none are valid it returns a *specific*
 * reason — e.g. an image can only be engraved — so the dialog can guide the user
 * rather than just saying "select geometry". Invalid entities are filtered, not
 * required to be absent, so a selection can carry geometry that only some op
 * types accept (an image stays selected when you flip the op to Cut and back).
 */
export function checkOpSelection(
  entities: Entity[],
  selectedIds: Iterable<string>,
  combo: OpCombo,
): OpSelectionCheck {
  // Facing needs nothing selected and cannot use anything that is: its extent
  // comes from the blank or the bed. Without this it fell into the "select some
  // geometry first" refusal below and could not be created at all.
  if (combo === "face") return { validIds: [], error: null };

  const byId = new Map(entities.map((e) => [e.id, e]));
  const sel: Entity[] = [];
  for (const id of selectedIds) {
    const e = byId.get(id);
    if (e) sel.push(e);
  }
  const valid = sel.filter((e) => isValidFor(e, combo));
  if (valid.length > 0) return { validIds: valid.map((e) => e.id), error: null };
  if (sel.some((e) => e instanceof RasterImageEntity))
    return {
      validIds: [],
      error: "An image can only be a relief or engrave — set this toolpath's type to 3-D Relief.",
    };
  if (sel.length > 0)
    return {
      validIds: [],
      error: "None of the selected geometry can be used by this operation type.",
    };
  return { validIds: [], error: "Select at least one geometry item." };
}

/**
 * Geometry the contour ops (profile / pocket / v-carve) can target.
 *
 * "Closed" is NOT the test, because the generator chains open curves into
 * closed loops before cutting (`chainOpenCurvesIntoLoops`) — that's how a
 * rounded rectangle drawn as 4 lines + 4 fillet arcs profiles as one shape.
 * Lines and arcs are never closed on their own and have always been accepted
 * for exactly that reason; an **open polyline chains identically** and belongs
 * in the same bucket.
 *
 * Requiring `closed` of polylines alone quietly broke imported DXF outlines,
 * which arrive as runs of open polyline + separate arcs (bulges become true
 * arcs). Picking one dropped it as "invalid"; picking a whole outline kept the
 * arcs and dropped the polylines, so the op was accepted, its chain no longer
 * closed, and it cut nothing — an empty 3-D preview and no error. An open
 * polyline that chains to nothing is skipped with a note by the generator, the
 * same as a loose line, so nothing here depends on it closing.
 */
function isContourTarget(e: Entity): boolean {
  return (
    e instanceof TextEntity ||
    e instanceof CircleEntity ||
    e instanceof RectEntity ||
    e instanceof LineEntity ||
    e instanceof ArcEntity ||
    e instanceof BezierEntity ||
    e instanceof PolylineEntity ||
    e instanceof PolyBezierEntity ||
    e instanceof EllipseEntity
  );
}

export function isValidFor(e: Entity, combo: OpCombo): boolean {
  if (e.isConstruction) return false;
  switch (combo) {
    case "profile-outside":
    case "profile-inside":
    case "pocket":
      return isContourTarget(e);
    case "engrave":
    case "chamfer":
      return true;
    case "score":
      // A score/fold follows any vector centreline; a raster image can't be scored.
      return !(e instanceof RasterImageEntity);
    case "vcarve":
      // V-carve fills closed regions (text is the main use case), but takes the
      // same chained-open-curve path as profile — see isContourTarget.
      return isContourTarget(e);
    case "inlay":
      // An inlay carves the same closed shapes as a v-carve: text and closed
      // contours (the male adds a boundary, not a different target kind).
      return isContourTarget(e);
    case "relief":
      // A relief (rough + finish) only targets a greyscale image.
      return e instanceof RasterImageEntity;
    case "drill":
    case "thread":
      return e instanceof CircleEntity;
    case "face":
      // Facing takes its extent from the blank or the bed, so no entity is
      // valid for it — and none is needed. Selecting geometry while a facing
      // op is open simply doesn't apply to it.
      return false;
    case "tuft-line":
    case "tuft-fill":
      // Every vector shape the tufting geometry reads (cam/tufting/
      // tuftGeometry.ts). A fill also takes open curves, for the same reason
      // a pocket does: they chain into a closed outline, and one that doesn't
      // is skipped with a note.
      return isContourTarget(e);
    case "profile-on":
      // Every line the cutter can run along, open or closed — the same reader
      // as the other line-following toolpaths (cam/linePaths.ts).
      return isContourTarget(e);
    case "drag-knife":
      // Every line the knife can follow — the same reader as Tuft Line
      // (cam/linePaths.ts), open or closed. An image has no line to follow.
      return isContourTarget(e);
  }
}

// Region seeding moved to cam/regions.ts so headless callers (generators,
// tests, the CLI) can seed regions without importing ui code; re-exported here
// so camBar and existing tests keep their import path.
export { refsFromSeeds, seedsFromEntityIds } from "../cam/regions";

export function legacyPocketSeeds(op: CAMOperation, doc: CADDocument): Vec2[] {
  return seedsFromEntityIds(doc, new Set(op.entityIds), new Set(op.islandIds ?? []));
}

/** Resolve stored region refs back to interior seed points for live editing. */
export function seedsFromRegions(doc: CADDocument, regions: RegionRef[]): Vec2[] {
  const loops = collectClosedLoops(doc.entities);
  const seeds: Vec2[] = [];
  for (const ref of regions) {
    const region = resolveRegion(ref, loops);
    if (!region) continue;
    const p = interiorPoint(region.outer, region.holes);
    if (p) seeds.push(p);
  }
  return seeds;
}

export function findContiguousChain(
  startId: string,
  doc: CADDocument,
  validCombo: OpCombo,
): string[] {
  const chain = new Set<string>();
  const front: Vec2[] = [];

  const startEnt = doc.entities.find((e) => e.id === startId);
  if (!startEnt || startEnt.isConstruction) return [];

  const getEnds = (e: Entity): Vec2[] => {
    // The two free endpoints of an open path. (Must be the actual ends — e.g.
    // LineEntity.pickablePoints() is [a, b, mid], so indexing first/last there
    // would wrongly return the midpoint and break chain-walking.)
    if (e instanceof LineEntity) return [e.a, e.b];
    if (e instanceof ArcEntity) return [e.startPoint, e.endPoint];
    if (e instanceof BezierEntity) return [e.p0, e.p3];
    if (e instanceof PolylineEntity && e.points.length > 0)
      return [e.points[0], e.points[e.points.length - 1]];
    return [];
  };

  front.push(...getEnds(startEnt));
  chain.add(startId);

  let added = true;
  while (added) {
    added = false;
    for (const e of doc.entities) {
      if (chain.has(e.id) || e.isConstruction || !isValidFor(e, validCombo)) continue;

      const ePts = getEnds(e);
      if (ePts.length === 2) {
        for (let i = 0; i < front.length; i++) {
          const f = front[i];
          if (dist(f, ePts[0]) < 1e-5) {
            chain.add(e.id);
            front[i] = ePts[1];
            added = true;
            break;
          } else if (dist(f, ePts[1]) < 1e-5) {
            chain.add(e.id);
            front[i] = ePts[0];
            added = true;
            break;
          }
        }
      }
    }
  }
  return [...chain];
}
