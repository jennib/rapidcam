/**
 * Re-nest a document's parts onto a different sheet: find the parts, hand
 * their outlines to {@link ./nestEngine.nestParts}, and move each part's
 * geometry — rigidly, with everything that belongs to it — to where the engine
 * put it.
 *
 * ## What a part is
 *
 * A part is a top-level closed outline and EVERYTHING inside it: holes,
 * pockets, engraved text, drill points, construction lines. Containment, not
 * layers or selection, decides membership, because a nest from somewhere else
 * (a DXF of a 4×8 layout) carries no other grouping. Two outlines that share an
 * entity are one part — a line of text is one TextEntity with a loop per
 * letter, and splitting "HELLO" into five parts across two sheets would be
 * absurd. A block is never split either: its whole subtree joins the part. A
 * slot that runs out through both ends of a board (a T-track's) is that board's,
 * though its own corners are outside.
 *
 * A clamp (anything on a `fixture` layer) is no part and in no part, wherever it
 * lies: it holds the stock down, and the parts leave without it. Only a block it
 * was made a member of takes it along, because a block is never split.
 *
 * ## Why toolpaths survive the move
 *
 * Operations name geometry by entity id, and region references by the id-sets
 * of their enclosing loops (see `RegionRef`). A text contour is keyed in the
 * text's own frame. Translating and quarter-turning a part changes none of
 * those, so its pockets and engraves follow it without being touched.
 *
 * ## Constraints
 *
 * A rigid move keeps every constraint INSIDE a part satisfied, with three
 * exceptions that measure against the WORLD and so must turn with the part:
 * horizontal/vertical (swap on a quarter-turn), a fixed point's stored
 * position, and the axis-tied dimensions (horizontal/vertical swap, `angle-x`
 * gains the turn). A constraint or dimension that ties one part to another, to
 * the origin, or to the stock cannot survive parts moving independently, so it
 * is removed — and counted, so the user is told.
 *
 * ## Generated parts sized by the stock
 *
 * A fixture table's width is `stockWidth` until someone types another, and the
 * nest is about to make the stock a different size. The next rebuild (opening
 * the file is one) would redraw the table as big as the new sheet, on top of
 * whatever was nested beside it. So a size read from the stock becomes the number
 * it stands at, and that is counted too.
 */

import type { Vec2 } from "../../core/vec2";
import { applyRotate, rotateBlock, translateBlock } from "../../core/transform";
import { pointInPolygon, runsThrough } from "../../core/polygon";
import { constraintEntityIds } from "../../model/constraints";
import { builtinContext, type CADDocument, type GroupDef } from "../../model/document";
import { expandOpPatternTargets } from "../patternExpand";
import { patternStepKeys, patternTurns, turnPattern } from "../../model/patternEngine";
import { keepPatternTargets, type PatternDef } from "../../model/patterns";
import type { Dimension } from "../../model/dimensions";
import { CircleEntity, type Entity, type EntityId } from "../../model/entities";
import { blockSubtreeEntityIds } from "../../model/blockTree";
import { ORIGIN_ENTITY_ID } from "../../model/ids";
import { builtinKeywords, readsKeyword } from "../../model/variables";
import { finishAllowance } from "../finishAllowance";
import { collectClosedLoops, type RegionLoop } from "../loops";
import { isMachinable } from "../machinable";
import { signedArea } from "../offset";
import { regionRefBaseId, resolveOpTool } from "../types";
import { type NestItem, type NestPlacement, type NestShape, rotQuarter } from "./nestEngine";

/** One part found in the document. */
export interface DocPart {
  id: string;
  entityIds: EntityId[];
  /** The entities that draw its outer edge: one for a rectangle, several for joined-up lines. */
  outlineIds: EntityId[];
  /** That edge as points, one ring per outline. `shape` can be more: a hull round what sticks out. */
  outline: Vec2[][];
  /** Outermost blocks wholly inside the part — moved as blocks, not as loose entities. */
  blockIds: string[];
  shape: NestShape;
}

export interface PartScan {
  parts: DocPart[];
  /** Geometry inside no part. It stays where it is. */
  loose: EntityId[];
  /** Those of `loose` that are clamps, which nobody expects to be nested. */
  workholding: EntityId[];
  /** Entities of an outline recognised as the OLD sheet, left in place. */
  sheetOutline: EntityId[];
}

/** Standard panel sizes (mm, long × short): 4×8, 5×10, 4×4, 5×5, 1250×2500, 1525×3050. */
const STANDARD_SHEETS: [number, number][] = [
  [2438.4, 1219.2],
  [2440, 1220],
  [3048, 1524],
  [3050, 1525],
  [1219.2, 1219.2],
  [1220, 1220],
  [1524, 1524],
  [1525, 1525],
  [2500, 1250],
];

interface LoopInfo {
  loop: RegionLoop;
  area: number;
  box: { x0: number; y0: number; x1: number; y1: number };
  parent: number;
}

function boxOf(pts: Vec2[]) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

const corners = (b: LoopInfo["box"]) => ({ min: { x: b.x0, y: b.y0 }, max: { x: b.x1, y: b.y1 } });

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

/** Union-find over small integers. */
class Unions {
  private p: number[] = [];
  add(): number {
    this.p.push(this.p.length);
    return this.p.length - 1;
  }
  find(i: number): number {
    while (this.p[i] !== i) {
      this.p[i] = this.p[this.p[i]];
      i = this.p[i];
    }
    return i;
  }
  join(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

const onEdge = (p: Vec2, a: Vec2, b: Vec2): boolean => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const len2 = dx * dx + dy * dy;
  const k = len2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy) < 1e-4;
};

/**
 * Whether the loop `inner` starts inside `outer`, going by its first corner that
 * is not on `outer`'s own edge. A groove along the end of a panel shares that
 * edge, and a corner on it is inside or outside by rounding: turn the panel and
 * the groove became a part by itself, for the next nest to move elsewhere.
 */
function startsInside(inner: readonly Vec2[], outer: Vec2[]): boolean {
  const off = inner.find((p) => !outer.some((a, i) => onEdge(p, a, outer[(i + 1) % outer.length])));
  // Every corner on the edge: a strip right across it, or the same shape twice.
  const middle = { x: (inner[0].x + inner[2 % inner.length].x) / 2, y: (inner[0].y + inner[2 % inner.length].y) / 2 };
  return pointInPolygon(off ?? middle, outer);
}

/** Convex hull (monotone chain), counter-clockwise. */
function hull(points: Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0)
      lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0)
      upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * Is this top-level outline the OLD sheet rather than a part? An axis-aligned
 * rectangle that is either the size of the stock, a standard panel, or a frame
 * that no operation cuts around parts that are cut.
 *
 * Never one a generator drew. A fixture table is the whole board by default, and
 * its outline is not cut, so by size and use alone it reads as a sheet; but a
 * generator draws parts, and a sheet comes with a drawing.
 *
 * Nor a plate as big as the stock, which its toolpaths tell apart: it is the one
 * being cut out, and nothing inside it is. Before it has any, a plate with only
 * round holes in it is a drilled plate, unless it is the size of a standard
 * panel, where the discs are as likely to be the parts.
 */
function isSheetOutline(
  doc: CADDocument,
  info: LoopInfo,
  children: LoopInfo[],
  cutIds: ReadonlySet<string>,
  /**
   * Those cut along their line. Letters carved in a plate, or pockets in it, are not
   * parts on a sheet; nor is what is cut on its inside, which is a hole in the plate.
   */
  profiled: ReadonlySet<string>,
  generated: ReadonlySet<EntityId>,
  /** What a profile toolpath cuts round the outside of. */
  cutOut: ReadonlySet<EntityId>,
  round: ReadonlySet<EntityId>,
): boolean {
  if (info.loop.ids.every((id) => generated.has(id))) return false;
  const insideCutOut = children.some((c) => c.loop.ids.some((id) => cutOut.has(id)));
  if (!insideCutOut && info.loop.ids.some((id) => cutOut.has(id))) return false;
  const w = info.box.x1 - info.box.x0;
  const h = info.box.y1 - info.box.y0;
  if (!near(Math.abs(info.area), w * h, w * h * 0.005)) return false;
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  if (STANDARD_SHEETS.some(([L, S]) => near(long, L, 3) && near(short, S, 3))) return true;
  const r = doc.stockRect;
  if (
    r &&
    near(w, r.width, 2) &&
    near(h, r.height, 2) &&
    near(info.box.x0, r.x, 2) &&
    near(info.box.y0, r.y, 2)
  )
    return insideCutOut || !children.every((c) => c.loop.ids.every((id) => round.has(id)));
  const uncut = !info.loop.ids.some((id) => cutIds.has(id));
  return uncut && children.filter((c) => c.loop.ids.some((id) => profiled.has(id))).length >= 2;
}

/**
 * Find the parts. `only`, when given, limits which OUTLINES count (the user's
 * selection); everything inside a chosen outline still comes along.
 */
export function scanParts(doc: CADDocument, only?: ReadonlySet<EntityId>): PartScan {
  const ents = doc.entities.filter((e) => e.id !== ORIGIN_ENTITY_ID);
  const clamps = new Set(ents.filter((e) => doc.layerFor(e)?.fixture).map((e) => e.id));
  const outlineEnts = ents.filter(
    (e) => isMachinable(doc, e) && !clamps.has(e.id) && (!only || only.has(e.id)),
  );
  const loops: LoopInfo[] = collectClosedLoops(outlineEnts)
    .map((loop) => ({ loop, area: signedArea(loop.verts), box: boxOf(loop.verts), parent: -1 }))
    .filter((l) => Math.abs(l.area) > 1e-6)
    .sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  // Parent = the smallest larger loop that contains this one. Sorted by area,
  // so the first match walking back up the list is the smallest.
  for (let i = 0; i < loops.length; i++) {
    const c = loops[i].box;
    const own = corners(c);
    for (let j = i - 1; j >= 0; j--) {
      const b = loops[j].box;
      // Most pairs are nowhere near each other, and the list of parts asks on every change.
      if (c.x0 > b.x1 || c.x1 < b.x0 || c.y0 > b.y1 || c.y1 < b.y0) continue;
      if (runsThrough(corners(b), own) || startsInside(loops[i].loop.verts, loops[j].loop.verts)) {
        loops[i].parent = j;
        break;
      }
    }
  }
  const operations = doc.operations.map((op) => expandOpPatternTargets(op, doc));
  const cutIds = new Set(operations.flatMap((op) => op.entityIds));
  const profiled = new Set(
    operations
      .filter((op) => op.type === "profile" && op.side !== "inside")
      .flatMap((op) => op.entityIds),
  );
  const cutOut = new Set(
    operations
      .filter((op) => op.type === "profile" && op.side === "outside")
      .flatMap((op) => op.entityIds),
  );
  const round = new Set(ents.filter((e) => e instanceof CircleEntity).map((e) => e.id));

  const ofFeature = new Set(doc.features.map((f) => f.groupId));
  const generated = new Set(
    doc.groups.filter((g) => ofFeature.has(g.id)).flatMap((g) => g.entityIds),
  );

  // Peel off the old sheet: its children become the top level.
  const sheetOutline = new Set<EntityId>();
  const children = new Map<number, LoopInfo[]>();
  for (const l of loops) {
    if (l.parent < 0) continue;
    const list = children.get(l.parent);
    if (list) list.push(l);
    else children.set(l.parent, [l]);
  }
  const childrenOf = (i: number) => children.get(i) ?? [];
  for (let i = 0; i < loops.length; i++) {
    // The only outline there is: a sheet with nothing on it is the part.
    if (loops[i].parent !== -1 || loops.length === 1) continue;
    if (!isSheetOutline(doc, loops[i], childrenOf(i), cutIds, profiled, generated, cutOut, round)) continue;
    for (const id of loops[i].loop.ids) sheetOutline.add(id);
    for (const l of childrenOf(i)) l.parent = -1;
    loops[i].parent = -2; // gone
  }

  const top = loops.map((l, i) => ({ l, i })).filter(({ l }) => l.parent === -1);
  const u = new Unions();
  const unitOfTop = new Map<number, number>();
  for (const { i } of top) unitOfTop.set(i, u.add());
  const unitOfEnt = new Map<EntityId, number>();
  const claim = (id: EntityId, unit: number) => {
    const prev = unitOfEnt.get(id);
    if (prev === undefined) unitOfEnt.set(id, unit);
    else u.join(prev, unit);
  };
  // The outline entities themselves.
  for (const { l, i } of top) for (const id of l.loop.ids) claim(id, unitOfTop.get(i)!);
  // Everything else, by containment: smallest top-level outline holding a
  // representative point of it.
  const containing = (p: Vec2): number | null => {
    let best: number | null = null;
    let bestArea = Infinity;
    for (const { l, i } of top) {
      const b = l.box;
      if (p.x < b.x0 || p.x > b.x1 || p.y < b.y0 || p.y > b.y1) continue;
      if (Math.abs(l.area) < bestArea && pointInPolygon(p, l.loop.verts)) {
        best = unitOfTop.get(i)!;
        bestArea = Math.abs(l.area);
      }
    }
    return best;
  };
  for (const e of ents) {
    if (unitOfEnt.has(e.id) || sheetOutline.has(e.id) || clamps.has(e.id)) continue;
    const b = e.bounds();
    let unit = containing({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 });
    if (unit === null) {
      const first = e.dofPoints()[0];
      if (first) unit = containing(first.pos);
    }
    if (unit !== null) unitOfEnt.set(e.id, unit);
  }
  // A block is one rigid body: every entity of its outermost block joins the
  // part of whichever member was claimed first.
  const blockIds = new Map<number, Set<string>>();
  for (const g of doc.groups) {
    if (!g.rigid || g.parentGroupId) continue;
    const ids = blockSubtreeEntityIds(doc, g);
    const units = ids.map((id) => unitOfEnt.get(id)).filter((x): x is number => x !== undefined);
    if (units.length === 0) continue;
    for (const id of ids) claim(id, units[0]);
  }
  for (const g of doc.groups) {
    if (!g.rigid || g.parentGroupId) continue;
    const first = blockSubtreeEntityIds(doc, g).find((id) => unitOfEnt.has(id));
    if (first === undefined) continue;
    const root = u.find(unitOfEnt.get(first)!);
    if (!blockIds.has(root)) blockIds.set(root, new Set());
    blockIds.get(root)!.add(g.id);
  }

  const byRoot = new Map<number, { ids: EntityId[]; tops: LoopInfo[] }>();
  for (const { l, i } of top) {
    const r = u.find(unitOfTop.get(i)!);
    if (!byRoot.has(r)) byRoot.set(r, { ids: [], tops: [] });
    byRoot.get(r)!.tops.push(l);
  }
  for (const e of ents) {
    const unit = unitOfEnt.get(e.id);
    if (unit !== undefined) byRoot.get(u.find(unit))!.ids.push(e.id);
  }

  const parts: DocPart[] = [];
  const byId = new Map(ents.map((e) => [e.id, e] as const));
  const indexOf = new Map(loops.map((l, i) => [l, i] as const));
  let n = 0;
  for (const [root, { ids, tops }] of [...byRoot].sort((a, b) => a[0] - b[0])) {
    let shape: NestShape;
    if (tops.length === 1) {
      shape = {
        outer: tops[0].loop.verts.map((p) => ({ ...p })),
        holes: childrenOf(indexOf.get(tops[0])!).map((l) => l.loop.verts.map((p) => ({ ...p }))),
      };
    } else {
      // Several outlines that must travel together (the letters of one text):
      // nest them as the hull around all of them. Conservative, never a clash.
      shape = { outer: hull(tops.flatMap((t) => t.loop.verts)), holes: [] };
    }
    // Anything in the part that is not an outline — an engraving line poking
    // past the edge, a drill point — still has to clear the neighbours.
    const outlineIds = [...new Set(tops.flatMap((t) => t.loop.ids))];
    const drawsEdge = new Set(outlineIds);
    const extra = ids.map((id) => byId.get(id)!).filter((e) => e && !drawsEdge.has(e.id));
    const ob = boxOf(shape.outer);
    if (
      extra.some((e) => {
        const b = e.bounds();
        return b.min.x < ob.x0 || b.min.y < ob.y0 || b.max.x > ob.x1 || b.max.y > ob.y1;
      })
    ) {
      const pts = [...shape.outer];
      for (const e of extra) {
        const b = e.bounds();
        pts.push(b.min, b.max, { x: b.min.x, y: b.max.y }, { x: b.max.x, y: b.min.y });
      }
      shape = { outer: hull(pts), holes: [] };
    }
    parts.push({
      id: `part${++n}`,
      entityIds: ids,
      outlineIds,
      outline: tops.map((t) => t.loop.verts),
      blockIds: [...(blockIds.get(root) ?? [])],
      shape,
    });
  }
  const placed = new Set(parts.flatMap((p) => p.entityIds));
  const loose = ents.filter((e) => !placed.has(e.id) && !sheetOutline.has(e.id)).map((e) => e.id);
  return {
    parts,
    loose,
    workholding: loose.filter((id) => clamps.has(id)),
    sheetOutline: [...sheetOutline],
  };
}

/**
 * The parts as the engine sees them. A part carrying a pattern may only take
 * the turns that pattern's definition can follow ({@link patternTurns}): any
 * other would leave copies that regenerate somewhere else.
 *
 * `limits` narrows some parts further: the turns that lay their grain along the
 * sheet's (cam/parts.ts `grainTurns`). A part may end up with none, and then it
 * is not placed.
 */
export function nestItemsOf(
  scan: PartScan,
  doc: CADDocument,
  limits: ReadonlyMap<string, readonly number[]> = new Map(),
): NestItem[] {
  const partOf = partIndex(scan);
  const turns = new Map<string, number[]>([...limits].map(([id, a]) => [id, [...a]]));
  for (const pat of doc.patterns) {
    const owners = new Set(patternEntityIds(pat).map((id) => partOf.get(id)));
    if (owners.size !== 1) continue; // spread over parts: dissolved by applyNest, not a constraint
    const part = [...owners][0];
    if (part === undefined) continue;
    const allowed = patternTurns(pat);
    const prev = turns.get(part);
    turns.set(part, prev ? prev.filter((a) => allowed.includes(a)) : allowed);
  }
  return scan.parts.map((p) => {
    const r = turns.get(p.id);
    return r && r.length < 4
      ? { id: p.id, shape: p.shape, rotations: r }
      : { id: p.id, shape: p.shape };
  });
}

function partIndex(scan: PartScan): Map<EntityId, string> {
  const partOf = new Map<EntityId, string>();
  for (const p of scan.parts) for (const id of p.entityIds) partOf.set(id, p.id);
  return partOf;
}

/** Everything a pattern's definition is tied to: sources, copies and its boundary. */
function patternEntityIds(pat: PatternDef): EntityId[] {
  return [
    ...pat.sourceIds,
    ...pat.instanceIds.flat(),
    ...(pat.boundaryId !== undefined ? [pat.boundaryId] : []),
  ];
}

/**
 * The gap the parts need, mm: what the widest cut removes beside a line. An
 * outside or inside profile takes a full bit diameter (plus any finish
 * allowance) beside the outline; a laser takes its kerf. Without any profile
 * there is nothing to measure, so a quarter-inch bit is assumed.
 */
export function defaultSpacing(doc: CADDocument): number {
  let gap = 0;
  for (const raw of doc.operations) {
    if (raw.type !== "profile") continue;
    const op = resolveOpTool(raw, doc.tools);
    if (doc.isLaser) gap = Math.max(gap, op.kerfWidth ?? 0);
    else if (op.side === "on") gap = Math.max(gap, op.diameter / 2);
    else gap = Math.max(gap, op.diameter + finishAllowance(op));
  }
  if (gap > 0) return Math.ceil(gap * 100) / 100;
  return doc.isLaser ? 1 : 6.35;
}

export interface SheetLayout {
  /** Lower-left of sheet 1, world mm. */
  origin: Vec2;
  sheetW: number;
  sheetH: number;
  /** Clear space between consecutive sheets on the canvas, mm. */
  gap: number;
}

/** Lower-left corner of sheet `k` (0-based): sheets run left to right. */
export function sheetOrigin(layout: SheetLayout, k: number): Vec2 {
  return { x: layout.origin.x + k * (layout.sheetW + layout.gap), y: layout.origin.y };
}

const baseId = (id: string): string => id.split("#")[0];

function dimensionEntityIds(d: Dimension): string[] {
  return [...d.points.map((p) => p.entityId), ...d.entities.map(baseId)];
}

export interface ApplyReport {
  /** Constraints and dimensions removed because they tied parts to each other, or to the origin or stock. */
  removedConstraints: number;
  removedDimensions: number;
  /**
   * Patterns whose geometry was spread over more than one part (a pattern OF
   * parts), or whose part took a turn the definition could not follow. The
   * geometry stays; only the link that would regenerate it is forgotten.
   */
  removedPatterns: number;
  /** Generated features that took a size from the stock and now hold it as a number. */
  keptSize: number;
  /** Pocket/carve regions that stopped naming a loop which no longer surrounds them. */
  regionsFixed: number;
  /** Expected position of every part DOF point after the move, for {@link partsMovedRigidly}. */
  expected: Map<string, Vec2>;
}

const pointKey = (id: string, key: string) => `${id}\u0000${key}`;

/**
 * Where the parts the nest could not place go: in a row above the sheets, turned
 * no way, when they would otherwise be lying on one.
 *
 * Left where they were, they lay under the parts nested on top of them. Each
 * sheet's program then cut them too, through its own parts, and nesting again
 * (which the message suggests, without grain lock) read two overlapping outlines
 * as one part and stacked them for good.
 *
 * A part already clear of every sheet has done no harm and stays put.
 */
function setAside(
  doc: CADDocument,
  scan: PartScan,
  placements: readonly NestPlacement[],
  layout: SheetLayout,
): NestPlacement[] {
  const placed = new Set(placements.map((pl) => pl.id));
  const left = scan.parts.filter((p) => !placed.has(p.id));
  if (left.length === 0 || placements.length === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const boundsOf = (ids: readonly EntityId[]) =>
    boxOf(
      ids.flatMap((id) => {
        const b = byId.get(id)?.bounds();
        return b ? [b.min, b.max] : [];
      }),
    );
  const sheets = 1 + Math.max(...placements.map((pl) => pl.sheet));
  const x1 = sheetOrigin(layout, sheets - 1).x + layout.sheetW;
  const y1 = layout.origin.y + layout.sheetH;
  const onSheet = (b: LoopInfo["box"]) =>
    b.x0 < x1 && b.x1 > layout.origin.x && b.y0 < y1 && b.y1 > layout.origin.y;

  const boxes = left.map((p) => ({ id: p.id, box: boundsOf(p.entityIds) }));
  const staying = boxes.filter(({ box }) => !onSheet(box)).map(({ box }) => box);
  // Clear of whatever else stays where it is, too: shapes in no part, and the parts
  // of another board, which this scan may not list.
  const going = new Set(scan.parts.flatMap((p) => p.entityIds));
  for (const e of doc.entities)
    if (e.id !== ORIGIN_ENTITY_ID && !going.has(e.id)) staying.push(boundsOf([e.id]));
  // On another board's sheet it would be cut from that board.
  for (const s of doc.isRotary || doc.isTufting ? [] : doc.boards)
    staying.push({ x0: s.x, y0: s.y, x1: s.x + s.width, y1: s.y + s.height });
  const y = Math.max(y1, ...staying.map((b) => b.y1).filter(Number.isFinite)) + layout.gap;
  let x = layout.origin.x;
  const out: NestPlacement[] = [];
  for (const { id, box } of boxes) {
    if (!onSheet(box)) continue;
    // Relative to sheet 1's corner, as every placement is.
    out.push({
      id,
      sheet: 0,
      angle: 0,
      x: x - box.x0 - layout.origin.x,
      y: y - box.y0 - layout.origin.y,
    });
    x += box.x1 - box.x0 + layout.gap;
  }
  return out;
}

/**
 * Move the parts to their placements, and any that got none off the sheets
 * ({@link setAside}). Mutates `doc`; the caller owns history and the solve. Does
 * NOT touch the stock — see {@link setNestSheets}.
 */
export function applyNest(
  doc: CADDocument,
  scan: PartScan,
  nested: readonly NestPlacement[],
  layout: SheetLayout,
): ApplyReport {
  const placements = [...nested, ...setAside(doc, scan, nested, layout)];
  const partOf = partIndex(scan);
  const moving = new Set(placements.map((pl) => pl.id));
  /** The part every id belongs to, or null when ids span parts / reach outside a moving part. */
  const soleMovingPart = (ids: string[]): string | null | "static" => {
    const owners = new Set(ids.map((id) => partOf.get(baseId(id)) ?? `~${baseId(id)}`));
    const anyMoving = [...owners].some((o) => moving.has(o));
    if (!anyMoving) return "static";
    return owners.size === 1 ? [...owners][0] : null;
  };

  const before = doc.constraints.length;
  doc.constraints = doc.constraints.filter((c) => soleMovingPart(constraintEntityIds(c)) !== null);
  const removedConstraints = before - doc.constraints.length;
  const beforeD = doc.dimensions.length;
  doc.dimensions = doc.dimensions.filter((d) => soleMovingPart(dimensionEntityIds(d)) !== null);
  const removedDimensions = beforeD - doc.dimensions.length;

  // A region is named by EVERY loop enclosing it, and in a nest from elsewhere
  // that includes the old sheet's border. A part moved off that border would
  // leave the region naming a loop it is no longer inside — the intersection
  // is empty and the pocket stops resolving. Drop the loops that do not travel
  // with the part; its own loops still pin the region exactly.
  const regionsFixed = fixRegionsForMove(doc, partOf, moving);

  // A pattern is a definition in WORLD X/Y that regenerates its copies from
  // its source. Moving the geometry without it leaves it stale, and a
  // regenerate then re-lays the copies in the old axes on the turned part.
  // One wholly inside a moving part turns with it (keys taken now, before
  // anything moves); one spread over parts cannot survive them moving
  // independently, so it is dissolved, like a constraint that tied them.
  const patternPlans = new Map<string, { pat: PatternDef; keys: string[] }[]>();
  let removedPatterns = 0;
  const patternContext = [...doc.patterns];
  const dissolve = (pat: PatternDef) => {
    keepPatternTargets(doc.operations, pat, new Set(doc.entities.map((e) => e.id)), patternContext);
    doc.patterns = doc.patterns.filter((p) => p.id !== pat.id);
    removedPatterns++;
  };
  for (const pat of [...doc.patterns]) {
    const owner = soleMovingPart(patternEntityIds(pat));
    if (owner === "static") continue;
    if (owner === null) {
      dissolve(pat);
      continue;
    }
    const list = patternPlans.get(owner) ?? [];
    list.push({ pat, keys: patternStepKeys(doc, pat) });
    patternPlans.set(owner, list);
  }

  const keptSize = keepSizes(doc, partOf);

  const byId = new Map(scan.parts.map((p) => [p.id, p]));
  for (const pl of placements) {
    const part = byId.get(pl.id);
    if (!part) continue;
    const so = sheetOrigin(layout, pl.sheet);
    const d = { x: pl.x + so.x, y: pl.y + so.y };
    const tf = (p: Vec2): Vec2 => {
      const r = rotQuarter(p, pl.angle);
      return { x: r.x + d.x, y: r.y + d.y };
    };
    const blocks = part.blockIds
      .map((id) => doc.groups.find((g) => g.id === id))
      .filter((g): g is GroupDef => !!g);
    const inBlock = new Set(blocks.flatMap((g) => blockSubtreeEntityIds(doc, g)));
    const ids = new Set(part.entityIds);
    const loose = (): Entity[] => doc.entities.filter((e) => ids.has(e.id) && !inBlock.has(e.id));
    const angle = (pl.angle * Math.PI) / 180;
    if (pl.angle % 360 !== 0) {
      for (const g of blocks) rotateBlock(g, doc, 0, 0, angle);
      applyRotate(loose(), 0, 0, angle, (oldE, newE) => {
        const i = doc.entities.findIndex((x) => x.id === oldE.id);
        if (i >= 0) doc.entities[i] = newE;
      });
    }
    for (const g of blocks) translateBlock(g, doc, d);
    for (const e of loose()) e.translate(d);
    for (const { pat, keys } of patternPlans.get(pl.id) ?? []) {
      if (!turnPattern(doc, pat, pl.angle, tf, keys)) dissolve(pat);
    }

    const quarter = ((Math.round(pl.angle / 90) % 4) + 4) % 4;
    for (const c of doc.constraints) {
      if (soleMovingPart(constraintEntityIds(c)) !== pl.id) continue;
      if (quarter % 2 === 1) {
        if (c.type === "horizontal") c.type = "vertical";
        else if (c.type === "vertical") c.type = "horizontal";
        else if (
          c.type === "center" &&
          c.params &&
          c.params.length > 0 &&
          (c.params[0] === 0 || c.params[0] === 1)
        )
          c.params = [1 - c.params[0], ...c.params.slice(1)];
      }
      if (c.type === "fixedPoint" && c.params && c.params.length >= 2) {
        const p = tf({ x: c.params[0], y: c.params[1] });
        c.params = [p.x, p.y, ...c.params.slice(2)];
      }
    }
    for (const dim of doc.dimensions) {
      if (soleMovingPart(dimensionEntityIds(dim)) !== pl.id) continue;
      if (quarter % 2 === 1) {
        if (dim.type === "horizontal") dim.type = "vertical";
        else if (dim.type === "vertical") dim.type = "horizontal";
      }
      if (dim.type === "angle-x" && quarter !== 0) {
        let v = dim.value + quarter * 90;
        while (v > 180) v -= 360;
        while (v <= -180) v += 360;
        dim.value = v;
      }
      if (dim.textOffset) dim.textOffset = rotQuarter(dim.textOffset, pl.angle);
    }
  }

  const expected = new Map<string, Vec2>();
  for (const e of doc.entities) {
    if (!moving.has(partOf.get(e.id) ?? "")) continue;
    for (const p of e.dofPoints()) expected.set(pointKey(e.id, p.key), { x: p.pos.x, y: p.pos.y });
  }
  return { removedConstraints, removedDimensions, removedPatterns, keptSize, regionsFixed, expected };
}

/** Every built-in keyword whose value a nest can change: the sheet's size, and what is measured from it. */
function sheetKeywords(doc: CADDocument): Set<string> {
  const now = builtinContext(doc);
  const add = (v: number | null) => (v === null ? null : v + 1);
  const before = builtinKeywords(now);
  const after = builtinKeywords({
    ...now,
    stockWidth: add(now.stockWidth),
    stockHeight: add(now.stockHeight),
    sheetWidth: add(now.sheetWidth),
    sheetHeight: add(now.sheetHeight),
    originX: now.originX + 1,
    originY: now.originY + 1,
  });
  return new Set([...after].filter(([k, v]) => v !== before.get(k)).map(([k]) => k));
}

/**
 * Untie the scanned features' parameters from the sheet, at the values they were
 * drawn with. Parts too big to place count as well: they are to stay as they are.
 */
function keepSizes(doc: CADDocument, partOf: ReadonlyMap<EntityId, string>): number {
  const keywords = sheetKeywords(doc);
  let kept = 0;
  for (const f of doc.features) {
    if (!f.paramExprs) continue;
    const group = doc.groups.find((g) => g.id === f.groupId);
    if (!group?.entityIds.some((id) => partOf.has(id))) continue;
    const all = Object.entries(f.paramExprs);
    const left = all.filter(([, expr]) => !readsKeyword(expr, doc.variables, keywords));
    if (left.length === all.length) continue;
    f.paramExprs = left.length > 0 ? Object.fromEntries(left) : undefined;
    kept++;
  }
  return kept;
}

function fixRegionsForMove(
  doc: CADDocument,
  partOf: ReadonlyMap<EntityId, string>,
  moving: ReadonlySet<string>,
): number {
  const ownerOf = (loop: readonly string[]): string | null => {
    const owners = new Set(
      loop.map((id) => partOf.get(regionRefBaseId(id)) ?? partOf.get(id) ?? null),
    );
    return owners.size === 1 ? [...owners][0] : null;
  };
  let fixed = 0;
  for (const op of doc.operations) {
    if (!op.regions) continue;
    for (const r of op.regions) {
      const owners = r.containingLoops.map(ownerOf);
      if (!owners.some((o) => o !== null && moving.has(o))) continue;
      const keep = r.containingLoops.filter((_, i) => owners[i] !== null && moving.has(owners[i]!));
      if (keep.length !== r.containingLoops.length) {
        r.containingLoops = keep;
        fixed++;
      }
    }
  }
  return fixed;
}

/**
 * After the solve, did every part land exactly where it was put? A constraint
 * this module did not know to turn would show up here as a part that the
 * solver bent back — and a bent part cut is scrap, so the caller undoes.
 */
export function partsMovedRigidly(
  doc: CADDocument,
  expected: ReadonlyMap<string, Vec2>,
  tol = 0.01,
): boolean {
  for (const e of doc.entities) {
    for (const p of e.dofPoints()) {
      const want = expected.get(pointKey(e.id, p.key));
      if (want && Math.hypot(p.pos.x - want.x, p.pos.y - want.y) > tol) return false;
    }
  }
  return true;
}
