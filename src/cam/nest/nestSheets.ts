/**
 * A job on several sheets (nested across them, see
 * {@link ../../model/document.NestSheets}, or on boards of different thickness,
 * see {@link ../../model/document.Board}), cut one sheet at a time.
 *
 * Each sheet is turned into a document of its own: the stock moved onto that
 * sheet, only the geometry lying on it, and the operations narrowed to that
 * geometry. Generating G-code from it needs nothing special — the origin is
 * resolved from the blank as always, so each program is zeroed on its own
 * sheet's corner, and pre-flight checks it against its own stock. On another
 * board's sheet the stock is that board: its thickness is what `stock` means, so
 * a cut of depth `-stock` goes through 6 mm there and 12 mm here, and a depth
 * someone typed for the 12 mm board is reported as too deep.
 *
 * Narrowing rather than hiding: hidden geometry is reported by pre-flight as
 * "will not be cut", which on a five-sheet job is four sheets of noise per
 * program, and a region whose loops are hidden fails to resolve outright.
 */

import type { Vec2 } from "../../core/vec2";
import {
  type Board,
  builtinContext,
  type CADDocument,
  CADDocument as Doc,
  type NestSheets,
  stockBox,
  type StockRect,
} from "../../model/document";
import { ORIGIN_ENTITY_ID } from "../../model/ids";
import { constraintEntityIds } from "../../model/constraints";
import { keepPatternTargets } from "../../model/patterns";
import type { Bounds } from "../../model/entities";
import { evaluateAll } from "../../model/variables";
import { applyMaterial } from "../applyMaterial";
import { sanitizePart } from "../exportName";
import { type CAMOperation, regionRefBaseId } from "../types";
import type { SheetLayout } from "./nestDoc";

/** One sheet of the job. */
export interface Sheet extends StockRect {
  /** The board it is a sheet of; null for the stock. */
  board: Board | null;
}

/** The sheets of one board, side by side. */
export function boardSheets(doc: CADDocument, board: Board | null): Sheet[] {
  const s = board ?? stockBox(doc);
  const { count, gap } = (board ? board.sheets : doc.nestSheets) ?? { count: 1, gap: 0 };
  return Array.from({ length: Math.max(1, count) }, (_, k) => ({
    x: s.x + k * (s.width + gap),
    y: s.y,
    width: s.width,
    height: s.height,
    board,
  }));
}

/** The boards beside the stock. A cylinder and a frame of cloth are the only stock there is. */
export const otherBoards = (doc: CADDocument): readonly Board[] =>
  doc.isRotary || doc.isTufting ? [] : doc.boards;

/**
 * Every sheet of the job: the stock's, sheet 1 first, then each other board's.
 * One rectangle, the stock, when there is only that.
 */
export function sheetRects(doc: CADDocument): Sheet[] {
  return [null, ...otherBoards(doc)].flatMap((b) => boardSheets(doc, b));
}

/** Whether the job is more than one program: one for each sheet. */
export const onSeveralSheets = (doc: CADDocument): boolean =>
  otherBoards(doc).length > 0 || (!doc.isRotary && (doc.nestSheets?.count ?? 1) > 1);

/** The layout {@link ./nestDoc.applyNest} places into, for a sheet size and position. */
export function layoutFor(origin: Vec2, sheetW: number, sheetH: number, gap: number): SheetLayout {
  return { origin, sheetW, sheetH, gap };
}

/**
 * Make the document's stock the nest's sheet 1 and record the rest. The stock
 * keeps its lower-left corner; the canvas grows if the new sheet is larger.
 */
export function setNestSheets(doc: CADDocument, layout: SheetLayout, count: number): void {
  doc.stockRect = {
    x: layout.origin.x,
    y: layout.origin.y,
    width: layout.sheetW,
    height: layout.sheetH,
  };
  doc.nestSheets = count > 1 ? ({ count, gap: layout.gap } satisfies NestSheets) : null;
  const needW = layout.origin.x + layout.sheetW;
  const needH = layout.origin.y + layout.sheetH;
  if (doc.canvas.width < needW || doc.canvas.height < needH)
    doc.canvas = {
      ...doc.canvas,
      width: Math.max(doc.canvas.width, needW),
      height: Math.max(doc.canvas.height, needH),
    };
}

const inRect = (p: Vec2, r: StockRect) =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;

/**
 * What an exported file is named for sheet `k`: `sheet2-of-3`, and how thick a
 * board it is when they are not all the stock, since that is the one to put down.
 */
export function sheetScope(doc: CADDocument, k: number): string {
  const sheets = sheetRects(doc);
  const name = `sheet${k + 1}-of-${sheets.length}`;
  if (otherBoards(doc).length === 0) return name;
  const thickness = sheets[k].board?.thickness ?? doc.stockThickness;
  return sanitizePart(`${name}-${Number(thickness.toFixed(2))}mm`);
}

/** Which of `sheets` something lies on, by the middle of the box round it; -1 for none. */
export function sheetOf(sheets: readonly StockRect[], { min, max }: Bounds): number {
  const c = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 };
  return sheets.findIndex((r) => inRect(c, r));
}

/** The shapes an operation names, islands left out: they are not cut. */
const targetsOf = (op: CAMOperation): string[] => [
  ...(op.entityIds ?? []),
  ...(op.reliefBoundaryIds ?? []),
  ...(op.regions ?? []).flatMap((r) => r.containingLoops.flat().map(regionRefBaseId)),
];

/**
 * The shapes these toolpaths cut that lie on no sheet, so no sheet's program cuts
 * them. An export asks before it leaves them out.
 */
export function offEverySheet(doc: CADDocument, ops: readonly CAMOperation[]): string[] {
  const cut = new Set(ops.flatMap(targetsOf));
  const sheets = sheetRects(doc);
  return doc.entities
    .filter((e) => cut.has(e.id) && e.id !== ORIGIN_ENTITY_ID && sheetOf(sheets, e.bounds()) < 0)
    .map((e) => e.id);
}

/**
 * Narrow one operation to the ids still present; null when it had targets and
 * none survived. One that names no shape faces the stock: every sheet of the
 * stock, and no other board, which it would take below its thickness.
 */
function narrowOp(
  op: CAMOperation,
  present: (id: string) => boolean,
  board: Board | null,
): CAMOperation | null {
  const had =
    (op.entityIds?.length ?? 0) +
    (op.islandIds?.length ?? 0) +
    (op.regions?.length ?? 0) +
    (op.reliefBoundaryIds?.length ?? 0);
  const out: CAMOperation = {
    ...op,
    entityIds: (op.entityIds ?? []).filter(present),
    ...(op.islandIds ? { islandIds: op.islandIds.filter(present) } : {}),
    ...(op.reliefBoundaryIds ? { reliefBoundaryIds: op.reliefBoundaryIds.filter(present) } : {}),
    ...(op.regions
      ? {
          regions: op.regions.filter((r) =>
            r.containingLoops.every((loop) =>
              loop.every((id) => present(id) || present(regionRefBaseId(id))),
            ),
          ),
        }
      : {}),
  };
  if (had === 0) return board ? null : out;
  const left =
    out.entityIds.length + (out.regions?.length ?? 0) + (out.reliefBoundaryIds?.length ?? 0);
  return left > 0 ? out : null;
}

/**
 * Make `board` the stock of `copy`. Everything that asks how thick the stock is
 * then gets this board's answer: the depths that follow it here, and the origin,
 * tabs and pre-flight when the program is made.
 */
function cutFrom(copy: CADDocument, board: Board): void {
  copy.stockThickness = board.thickness;
  if (board.material && board.material !== copy.material) applyMaterial(copy, board.material);
  evaluateAll(
    copy.variables,
    copy.dimensions,
    copy.displayUnit,
    { ...builtinContext(copy), stockWidth: board.width, stockHeight: board.height },
    copy.operations,
  );
}

/**
 * The document narrowed to the shapes in `keep`, on a blank of the given
 * rectangle cut from `board`: a copy, with the operations that still have
 * something to cut.
 */
function narrowedDocument(
  doc: CADDocument,
  keep: (copy: CADDocument) => Iterable<string>,
  { x, y, width, height }: StockRect,
  board: Board | null,
): CADDocument {
  const copy = new Doc({ ...doc.canvas }, doc.displayUnit);
  copy.restore(doc.snapshot());
  const kept = new Set<string>([ORIGIN_ENTITY_ID, ...keep(copy)]);
  const present = (id: string) => kept.has(id);
  const mates = keepJointsAsDrawn(copy, present);
  copy.entities = copy.entities.filter((e) => kept.has(e.id) || mates.has(e.id));
  for (const e of copy.entities) if (mates.has(e.id)) e.isConstruction = true;
  copy.constraints = copy.constraints.filter((c) => constraintEntityIds(c).every(present));
  copy.dimensions = copy.dimensions.filter(
    (d) =>
      d.points.every((p) => present(p.entityId)) &&
      d.entities.every((id) => present(id.split("#")[0])),
  );
  for (const g of copy.groups) g.entityIds = g.entityIds.filter(present);
  // An operation may be named one hole of a pattern and find this one through it.
  const originalIds = new Set(doc.entities.map((e) => e.id));
  for (const pat of copy.patterns) keepPatternTargets(copy.operations, pat, originalIds, copy.patterns);
  // The program is written by a worker that is sent this copy as a file, and
  // opening a file redraws a generated part or a pattern whose formulas no longer
  // agree with it. Here `stock` and `stock_width` are this piece's, so they never
  // would: only the shapes go, as they are drawn.
  copy.patterns = [];
  copy.features = [];
  copy.operations = copy.operations
    .map((op) => narrowOp(op, present, board))
    .filter((op): op is CAMOperation => op !== null);
  if (board) cutFrom(copy, board);
  copy.stockRect = { x, y, width, height };
  copy.nestSheets = null;
  copy.boards = [];
  copy.syncJoints(); // as the worker does when it opens the copy
  return copy;
}

/**
 * Keep the finger joints of the shapes that are `present` just as they are drawn, and
 * return the shapes that takes besides them.
 *
 * A joint is drawn from both of its panels, and nesting is free to put them on different
 * sheets. Without the other panel the joint is dropped when the copy is opened, and this
 * one is cut with a plain edge. So the other comes along as construction geometry, which
 * nothing cuts, and no operation is left naming it.
 */
function keepJointsAsDrawn(copy: CADDocument, present: (id: string) => boolean): Set<string> {
  const mates = new Set<string>();
  copy.fingerJoints = copy.fingerJoints.flatMap((j) => {
    const sides = [j.a.entityId, j.b.entityId];
    const here = sides.filter(present).length;
    // One that is not drawn stays only to be reported, which takes both of its panels.
    if (here === 0 || (here === 1 && copy.fingerJointProblems.has(j.id))) return [];
    for (const id of sides) if (!present(id)) mates.add(id);
    // Its depth is the drawing's, also when this sheet is a board of another thickness.
    return [{ ...j, depthFromSheet: false }];
  });
  return mates;
}

/**
 * Sheet `k` (0-based) as a document of its own. Geometry belongs to the sheet
 * its bounding-box centre lies on — a part's holes and engravings sit inside
 * its outline, so they always land with it.
 */
export function sheetDocument(doc: CADDocument, k: number): CADDocument {
  const sheets = sheetRects(doc);
  const onSheet = (copy: CADDocument) => copy.entities.filter((e) => sheetOf(sheets, e.bounds()) === k);
  return narrowedDocument(doc, (copy) => onSheet(copy).map((e) => e.id), sheets[k], sheets[k].board);
}

/**
 * One part as a document of its own, on a piece just big enough for it: the
 * extent of its outline as it lies in the drawing, with `room` all round. To cut
 * a part again when it came out wrong, whatever the rest of the job is nested on.
 */
export function partDocument(
  doc: CADDocument,
  part: { entityIds: readonly string[]; outline: readonly (readonly Vec2[])[] },
  room: number,
): CADDocument {
  return narrowedDocument(doc, () => part.entityIds, partPiece(part, room), boardOfPart(doc, part));
}

/** The sheet a part lies on, 0-based; -1 for none. */
export function partSheet(
  doc: CADDocument,
  part: { outline: readonly (readonly Vec2[])[] },
): number {
  const { x, y, width, height } = partPiece(part, 0);
  return sheetOf(sheetRects(doc), { min: { x, y }, max: { x: x + width, y: y + height } });
}

/** The board a part lies on. Null for the stock, and for a part that lies on no sheet. */
export function boardOfPart(
  doc: CADDocument,
  part: { outline: readonly (readonly Vec2[])[] },
): Board | null {
  if (otherBoards(doc).length === 0) return null;
  return sheetRects(doc)[partSheet(doc, part)]?.board ?? null;
}

/** The piece {@link partDocument} cuts a part from, in drawing coordinates. */
export function partPiece(
  part: { outline: readonly (readonly Vec2[])[] },
  room: number,
): StockRect {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of part.outline)
    for (const p of ring) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  return { x: x0 - room, y: y0 - room, width: x1 - x0 + 2 * room, height: y1 - y0 + 2 * room };
}
