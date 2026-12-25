/**
 * Toolpath suggestions for a drawing the user drew themselves: the shapes that
 * no operation cuts yet, proposed as the operations a shop would start from.
 *
 * Plain rules, no model, so the answer is the same every time and works
 * offline:
 *
 *   - an outline with nothing around it is cut free (outside profile, through);
 *   - a circle inside an outline is a hole, drilled at its own diameter, up to
 *     {@link DRILL_MAX_MM} — bigger round holes are cut like any other hole. Holes
 *     of one size are one toolpath;
 *   - any other shape inside an outline is a hole too, cut as an inside profile
 *     with the default cutter, provided that cutter can enter it.
 *
 * Lettering (a text shape) is V-carved, so letters come out filled and their
 * counters stay open. What the rules cannot place is listed as skipped with a
 * reason, never dropped: images, open lines, shapes nested deeper than one level,
 * holes too small for the cutter, and holes whose outline a toolpath already cuts
 * (the order of those cuts is the user's to choose).
 *
 * Mill documents only. A laser's job is built from its layers (cam/laserJob.ts),
 * and a second laser path would be a second answer to the same question.
 *
 * Nothing here touches the document. The result is a proposal; the caller adds
 * whichever operations the user keeps.
 */

import { collectClosedLoops, type RegionLoop } from "../cam/loops";
import { offsetPolygons } from "../cam/offset";
import { interiorPoint } from "../cam/regions";
import { DRILL_MAX_MM, libraryInJob, pickLibraryTool } from "../cam/toolPick";
import { type CAMOperation, DEFAULTS, type ToolDef } from "../cam/types";
import { pointInPolygon } from "../core/polygon";
import type { CADDocument } from "../model/document";
import {
  CircleEntity,
  type Entity,
  PointEntity,
  RasterImageEntity,
  TextEntity,
} from "../model/entities";
import type { OpSuggestion } from "./sketch";
import { assignToolNumbers, buildOp, orderInsideOut } from "./suggestOps";

export { DRILL_MAX_MM };

/**
 * The closed loops that enclose `L`: none for an outline, one for a hole in it,
 * more for a shape nested deeper. The interior point is taken so a shared edge
 * cannot put a loop on the boundary of its neighbour.
 *
 * Shared with the toolpath dialog's starting type (`selectionStart`), so "a
 * hole" means the same thing to + Add Toolpath as it does to Suggest Toolpaths.
 */
export function enclosingLoops(L: RegionLoop, loops: readonly RegionLoop[]): RegionLoop[] {
  const p = interiorPoint(L.verts);
  if (!p) return [];
  const area = areaOf(L.verts);
  return loops.filter((M) => M !== L && areaOf(M.verts) > area && pointInPolygon(p, M.verts));
}

/** Why a shape was not proposed. Shown to the user beside the shape. */
export type DrawingSkipReason =
  | "open"
  | "text"
  | "image"
  | "deep"
  | "tooSmall"
  | "parentCut"
  | "partlyCut";

export interface DrawingSkip {
  /** Entity ids the skip covers (a loop may be several entities). */
  entityIds: string[];
  reason: DrawingSkipReason;
  /** For "tooSmall": the cutter diameter, in mm, that the hole could not take. */
  diameter?: number;
}

export interface DrawingSuggestions {
  /** Proposed operations, inside-out ordered and with tool numbers assigned. */
  ops: CAMOperation[];
  skipped: DrawingSkip[];
}

type Pt = { x: number; y: number };

/** One proposal before it is turned into an operation (names come later). */
interface Proposal {
  kind: OpSuggestion["kind"];
  ids: string[];
  toolDiameter: number;
  /** A hole: whether a cutter of this diameter gets into it at all. */
  fits?: (diameter: number) => boolean;
}

/** Unsigned area of a ring, by the shoelace formula. */
function areaOf(verts: Pt[]): number {
  let a2 = 0;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    a2 += verts[j].x * verts[i].y - verts[i].x * verts[j].y;
  }
  return Math.abs(a2 / 2);
}

/**
 * Entity ids that an existing operation already cuts — its own entities, its
 * islands, and the boundaries its parametric regions name. A region names a
 * boundary as `"ent7#2"` for the second contour of a text entity, so the suffix
 * is stripped to get back to the entity.
 */
function coveredIds(doc: CADDocument): Set<string> {
  const ids = new Set<string>();
  for (const op of doc.operations) {
    for (const id of op.entityIds) ids.add(id);
    for (const id of op.islandIds ?? []) ids.add(id);
    for (const ref of op.regions ?? []) {
      for (const loop of ref.containingLoops) {
        for (const id of loop) ids.add(id.split("#")[0]);
      }
    }
  }
  return ids;
}

/**
 * How deep lettering is V-carved. A V-bit's cut width grows with depth, so this
 * sets how bold the letters read. A judgement, not measured on a machine.
 */
export const LETTERING_DEPTH_MM = -1;

/**
 * One V-carve over a text shape. A V-carve cuts a depth that follows each stroke's
 * width, so letters come out filled and their counters (the hole in an "o") stay
 * open. The G-code path groups the glyph contours into letters with counters, so
 * the operation needs only the text's id.
 */
export function textVCarveOp(
  doc: CADDocument,
  name: string,
  entityIds: string[],
  library?: readonly ToolDef[],
): CAMOperation | null {
  const op = buildOp(doc, { name, kind: "engrave", depth: LETTERING_DEPTH_MM }, entityIds, {
    library,
    toolType: "v-bit",
  });
  if (!op) return null;
  op.type = "vcarve";
  op.toolType = "v-bit";
  // The library's V-bit brings its own angle and tip; only an invented one needs them.
  if (!op.toolId) {
    op.vAngle = DEFAULTS.vAngle;
    op.tipDiameter = DEFAULTS.tipDiameter;
  }
  return op;
}

/**
 * The holes of one size as one drilling toolpath, ahead of everything else. A plate
 * with forty holes is one bit and one toolpath, not forty rows to go through.
 *
 * Ahead, because the holes of one toolpath may lie in several parts. Such a
 * toolpath sits inside none of their outlines, so `orderInsideOut` has no reason to
 * move it before them, and would leave a part drilled after it was cut free.
 */
function drillsTogether(proposals: readonly Proposal[]): Proposal[] {
  const bySize = new Map<string, Proposal>();
  const rest: Proposal[] = [];
  for (const p of proposals) {
    if (p.kind !== "drill") {
      rest.push(p);
      continue;
    }
    const size = diameterLabel(p.toolDiameter);
    const same = bySize.get(size);
    if (same) same.ids.push(...p.ids);
    else bySize.set(size, { ...p, ids: [...p.ids] });
  }
  return [...bySize.values(), ...rest];
}

/** Shown in an operation name, so trailing zeros are dropped: 6.2, not 6.20. */
function diameterLabel(d: number): string {
  return String(Math.round(d * 100) / 100);
}

/**
 * `library` is the user's tool library: each proposed toolpath runs the library
 * tool that fits it (cam/toolPick.ts). Absent, they use the default cutters.
 */
export function suggestDrawingOps(doc: CADDocument, library?: readonly ToolDef[]): DrawingSuggestions {
  // Mill rules only: a laser and a tufting gun have their own toolpath types.
  if (doc.isLaser || doc.isTufting) return { ops: [], skipped: [] };

  const covered = coveredIds(doc);
  const candidates = doc.entities.filter(
    (e: Entity) => !e.isConstruction && !(e instanceof PointEntity) && !covered.has(e.id),
  );
  const candIds = new Set(candidates.map((e) => e.id));
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));

  // Every candidate ends up in exactly one proposal or one skip. The sweep at the
  // bottom is what makes that true, so a shape the rules miss shows up as "open"
  // rather than vanishing.
  const accounted = new Set<string>();
  const skipped: DrawingSkip[] = [];
  const skip = (entityIds: string[], reason: DrawingSkipReason, diameter?: number) => {
    skipped.push(diameter === undefined ? { entityIds, reason } : { entityIds, reason, diameter });
    for (const id of entityIds) accounted.add(id);
  };
  const proposals: Proposal[] = [];
  const propose = (
    kind: OpSuggestion["kind"],
    ids: string[],
    toolDiameter: number,
    fits?: (diameter: number) => boolean,
  ) => {
    proposals.push(fits ? { kind, ids, toolDiameter, fits } : { kind, ids, toolDiameter });
    for (const id of ids) accounted.add(id);
  };

  // Lettering is V-carved as a whole text shape. Its contours are also in `loops`
  // below, tagged `sub`, and are passed over there. Images have no outline the
  // rules can place.
  const lettering: string[] = [];
  for (const e of candidates) {
    if (e instanceof TextEntity) {
      lettering.push(e.id);
      accounted.add(e.id);
    } else if (e instanceof RasterImageEntity) skip([e.id], "image");
  }

  const loops: RegionLoop[] = collectClosedLoops(doc.entities);
  for (const L of loops) {
    if (L.sub !== undefined) continue;

    const mine = L.ids.filter((id) => candIds.has(id));
    if (mine.length < L.ids.length) {
      // Part of this outline is already cut. Its free part cannot be cut against
      // the rest of it, so it is reported rather than proposed.
      if (mine.length > 0) skip(mine, "partlyCut");
      continue;
    }

    const containers = enclosingLoops(L, loops);

    if (containers.length === 0) {
      propose("profile-outside", L.ids, DEFAULTS.diameter);
      continue;
    }
    if (containers.length >= 2) {
      skip(L.ids, "deep");
      continue;
    }

    // One loop around it: a hole in that outline.
    const parent = containers[0];
    if (parent.sub !== undefined) {
      skip(L.ids, "text");
      continue;
    }
    if (parent.ids.some((id) => !candIds.has(id))) {
      skip(L.ids, "parentCut");
      continue;
    }

    const entity = byId.get(L.ids[0]);
    if (L.ids.length === 1 && entity instanceof CircleEntity) {
      const d = 2 * entity.radius;
      if (d <= DRILL_MAX_MM) {
        propose("drill", L.ids, d);
        continue;
      }
    }

    // Any other hole, or a round one too big to drill, is cut as an inside profile.
    // The cutter's centre runs inset from the hole's edge by its radius, so an
    // empty result means the hole is too small to take the cutter at all.
    // A library end mill that gets in counts too: a 1/8" bit cuts a hole the
    // default 6 mm cutter cannot.
    const fitsHole = (d: number) => offsetPolygons([L.verts], -d / 2).length > 0;
    const libraryFits =
      !!library &&
      // The same view buildOp picks from, or this could promise a tool it won't get.
      !!pickLibraryTool(libraryInJob(library, doc.tools, doc.material), {
        toolType: "end-mill",
        preferred: DEFAULTS.diameter,
        max: Number.POSITIVE_INFINITY,
        fits: fitsHole,
      });
    if (!fitsHole(DEFAULTS.diameter) && !libraryFits) {
      skip(L.ids, "tooSmall", DEFAULTS.diameter);
      continue;
    }
    propose("profile-inside", L.ids, DEFAULTS.diameter, fitsHole);
  }

  // Whatever no rule placed: open lines and arcs that never closed, and any shape
  // type the rules do not know. Listed, never dropped.
  const orphans = candidates.filter((e) => !accounted.has(e.id)).map((e) => e.id);
  if (orphans.length > 0) skip(orphans, "open");

  const ops: CAMOperation[] = [];
  let letters = 0;
  for (const id of lettering) {
    const op = textVCarveOp(doc, `Lettering ${++letters} — V-carve`, [id], library);
    if (op) ops.push(op);
  }

  let outlines = 0;
  let holes = 0;
  for (const p of drillsTogether(proposals)) {
    let name: string;
    if (p.kind === "drill") {
      const size = `⌀${diameterLabel(p.toolDiameter)} — Drill`;
      name = p.ids.length === 1 ? `Hole ${size}` : `${p.ids.length} holes ${size}`;
    } else if (p.kind === "profile-inside") name = `Hole ${++holes} — Profile (inside)`;
    else name = `Outline ${++outlines} — Profile (outside)`;
    const op = buildOp(
      doc,
      {
        name,
        kind: p.kind,
        depth: "through",
        toolDiameter: p.toolDiameter,
        // An outline puts no limit on the cutter; a hole's is `fits`. A drill
        // must be the hole's size, which the picker holds it to anyway.
        ...(p.kind === "drill" ? {} : { maxToolDiameter: Number.POSITIVE_INFINITY }),
      },
      p.ids,
      { library, fits: p.fits },
    );
    if (op) ops.push(op);
  }
  orderInsideOut(ops, doc);
  assignToolNumbers(doc, ops, library);
  return { ops, skipped };
}
