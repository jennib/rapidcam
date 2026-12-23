/**
 * A job nested across several sheets (see {@link ../../model/document.NestSheets}),
 * cut one sheet at a time.
 *
 * Each sheet is turned into a document of its own: the stock moved onto that
 * sheet, only the geometry lying on it, and the operations narrowed to that
 * geometry. Generating G-code from it needs nothing special — the origin is
 * resolved from the blank as always, so each program is zeroed on its own
 * sheet's corner, and pre-flight checks it against its own stock.
 *
 * Narrowing rather than hiding: hidden geometry is reported by pre-flight as
 * "will not be cut", which on a five-sheet job is four sheets of noise per
 * program, and a region whose loops are hidden fails to resolve outright.
 */

import type { Vec2 } from "../../core/vec2";
import {
  type CADDocument,
  CADDocument as Doc,
  type NestSheets,
  stockBox,
  type StockRect,
} from "../../model/document";
import { ORIGIN_ENTITY_ID } from "../../model/ids";
import { constraintEntityIds } from "../../model/constraints";
import { keepPatternTargets } from "../../model/patterns";
import { type CAMOperation, regionRefBaseId } from "../types";
import type { SheetLayout } from "./nestDoc";

/** The sheets of a nested job, sheet 1 first. One rectangle — the stock — when it is not nested. */
export function sheetRects(doc: CADDocument): StockRect[] {
  const s = stockBox(doc);
  const n = doc.nestSheets?.count ?? 1;
  const gap = doc.nestSheets?.gap ?? 0;
  return Array.from({ length: Math.max(1, n) }, (_, k) => ({
    x: s.x + k * (s.width + gap),
    y: s.y,
    width: s.width,
    height: s.height,
  }));
}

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

/** Narrow one operation to the ids still present; null when it had targets and none survived. */
function narrowOp(op: CAMOperation, present: (id: string) => boolean): CAMOperation | null {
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
  if (had === 0) return out; // facing and friends: they belong to every sheet
  const left =
    out.entityIds.length + (out.regions?.length ?? 0) + (out.reliefBoundaryIds?.length ?? 0);
  return left > 0 ? out : null;
}

/**
 * The document narrowed to the shapes in `keep`, on a blank of `rect`: a copy,
 * with the operations that still have something to cut.
 */
function narrowedDocument(
  doc: CADDocument,
  keep: (copy: CADDocument) => Iterable<string>,
  rect: StockRect,
): CADDocument {
  const copy = new Doc({ ...doc.canvas }, doc.displayUnit);
  copy.restore(doc.snapshot());
  const kept = new Set<string>([ORIGIN_ENTITY_ID, ...keep(copy)]);
  const present = (id: string) => kept.has(id);
  copy.entities = copy.entities.filter((e) => kept.has(e.id));
  copy.constraints = copy.constraints.filter((c) => constraintEntityIds(c).every(present));
  copy.dimensions = copy.dimensions.filter(
    (d) =>
      d.points.every((p) => present(p.entityId)) &&
      d.entities.every((id) => present(id.split("#")[0])),
  );
  for (const g of copy.groups) g.entityIds = g.entityIds.filter(present);
  // An operation may be named one hole of a pattern and find this one through it.
  for (const pat of copy.patterns) keepPatternTargets(copy.operations, pat);
  copy.patterns = copy.patterns.filter((p) =>
    [...p.sourceIds, ...p.instanceIds.flat()].every(present),
  );
  copy.operations = copy.operations
    .map((op) => narrowOp(op, present))
    .filter((op): op is CAMOperation => op !== null);
  copy.stockRect = { ...rect };
  copy.nestSheets = null;
  return copy;
}

/**
 * Sheet `k` (0-based) as a document of its own. Geometry belongs to the sheet
 * its bounding-box centre lies on — a part's holes and engravings sit inside
 * its outline, so they always land with it.
 */
export function sheetDocument(doc: CADDocument, k: number): CADDocument {
  const rect = sheetRects(doc)[k];
  const onSheet = (copy: CADDocument) =>
    copy.entities.filter((e) => {
      const b = e.bounds();
      return inRect({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 }, rect);
    });
  return narrowedDocument(doc, (copy) => onSheet(copy).map((e) => e.id), rect);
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
  return narrowedDocument(doc, () => part.entityIds, partPiece(part, room));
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
