/**
 * Boards beside the stock: a job cut from more than one thickness.
 *
 * A drawer is 12 mm sides on a 6 mm bottom. Each board has sheets of its own on
 * the canvas, above the stock's, and a part is cut from the board whose sheet it
 * lies on. That is the whole rule: nothing on the part says which board it is
 * from, so nothing can disagree with where it is drawn, and copying, moving,
 * nesting and undoing a part need no code to keep a record in step.
 *
 * What cuts them is `nest/nestSheets.ts`: one program per sheet, at that board's
 * thickness. This file is where boards come from and how parts get onto them.
 *
 * Boards sit above the stock's row and not beside it because the stock's own
 * sheets run to the right, and how many there are changes with every nest.
 */

import { type Gaps, findSpot, gapsFor } from "../generators/placeOnStock";
import { slideShapes } from "../generators/addedShapes";
import { type Board, type CADDocument, stockBox, type StockRect } from "../model/document";
import type { Bounds, Entity } from "../model/entities";
import { ORIGIN_ENTITY_ID } from "../model/ids";
import { type ApplyReport, applyNest, type DocPart, type PartScan, scanParts } from "./nest/nestDoc";
import type { NestPlacement } from "./nest/nestEngine";
import { boardSheets, layoutFor, sheetOf, sheetRects } from "./nest/nestSheets";

/** Clear space between sheets on the canvas, mm. Just enough to read them apart. */
export const SHEET_GAP = 50;

/** Two boards this close in thickness are the same board, mm. */
const SAME_THICKNESS = 0.01;

const sameThickness = (a: number, b: number): boolean => Math.abs(a - b) < SAME_THICKNESS;

const boundsOf = (r: StockRect): Bounds => ({
  min: { x: r.x, y: r.y },
  max: { x: r.x + r.width, y: r.y + r.height },
});

export function unionBox(boxes: readonly Bounds[]): Bounds | null {
  if (boxes.length === 0) return null;
  return {
    min: {
      x: Math.min(...boxes.map((b) => b.min.x)),
      y: Math.min(...boxes.map((b) => b.min.y)),
    },
    max: {
      x: Math.max(...boxes.map((b) => b.max.x)),
      y: Math.max(...boxes.map((b) => b.max.y)),
    },
  };
}

/** Everything with a formula in it, as text to look for a board's name in. */
const formulas = (doc: CADDocument, exceptFeature?: string): string =>
  JSON.stringify([
    doc.operations.map((op) => op.paramExprs),
    doc.features.filter((f) => f.id !== exceptFeature).map((f) => f.paramExprs),
    doc.patterns,
    doc.bindings,
    doc.variables.map((v) => [v.name, v.expr]),
    doc.dimensions.map((d) => d.expr),
  ]);

/** Whether any formula in the job, `exceptFeature`'s aside, reads this board's thickness. */
export const boardIsRead = (doc: CADDocument, id: string, exceptFeature?: string): boolean =>
  new RegExp(`\\b${id}\\b`).test(formulas(doc, exceptFeature));

/**
 * The first name free for a new board. One a formula still mentions is not: the
 * formula was about a board that has gone, and would quietly follow this one.
 */
function nextBoardId(doc: CADDocument, planned: readonly Board[]): string {
  const used = new Set([...doc.boards, ...planned].map((b) => b.id));
  const text = formulas(doc);
  let n = 2;
  while (used.has(`board${n}`) || new RegExp(`\\bboard${n}\\b`).test(text)) n++;
  return `board${n}`;
}

/** The top of the stock's row, which no board may reach down into. */
const stockTop = (doc: CADDocument): number => {
  const s = stockBox(doc);
  return Math.max(doc.canvas.height, s.y + s.height);
};

/**
 * A board to add, as big as the stock unless `size` says otherwise, clear of
 * everything drawn so that it does not claim a part by being put under it.
 * Changes nothing: {@link adoptBoards} puts it in the job.
 */
export function newBoard(
  doc: CADDocument,
  thickness: number,
  size: { width: number; height: number } = stockBox(doc),
  planned: readonly Board[] = [],
): Board {
  const tops = [
    stockTop(doc),
    ...[...doc.boards, ...planned].map((b) => b.y + b.height),
    ...doc.entities.filter((e) => e.id !== ORIGIN_ENTITY_ID).map((e) => e.bounds().max.y),
  ];
  return {
    id: nextBoardId(doc, planned),
    thickness,
    x: stockBox(doc).x,
    y: Math.max(...tops) + SHEET_GAP,
    width: size.width,
    height: size.height,
  };
}

/**
 * Take a board out of the job. Refused, with the reason, while something lies on
 * it or a formula reads its thickness: either would change what gets cut. `ask`
 * only says whether it would be.
 */
export function removeBoard(
  doc: CADDocument,
  id: string,
  ask = false,
): { reason: "shapes" | "formula"; count: number } | null {
  const board = doc.boards.find((b) => b.id === id);
  if (!board) return null;
  const count = shapesOnBoard(doc, board).length;
  if (count > 0) return { reason: "shapes", count };
  if (boardIsRead(doc, id)) return { reason: "formula", count: 0 };
  if (!ask) doc.boards = doc.boards.filter((b) => b.id !== id);
  return null;
}

/** Put boards in the job; one it already has is replaced. */
export function adoptBoards(doc: CADDocument, boards: readonly Board[]): void {
  for (const b of boards) {
    const i = doc.boards.findIndex((x) => x.id === b.id);
    if (i < 0) doc.boards.push(b);
    else doc.boards[i] = b;
  }
}

/**
 * The board of this thickness: null for the stock, undefined when there is none
 * yet. `named` is the one a formula says, which stays the answer when another
 * board, or the stock, happens to be as thick.
 */
export function boardOfThickness(
  boards: readonly Board[],
  stockThickness: number,
  thickness: number,
  named?: string,
): Board | null | undefined {
  const same = boards.filter((b) => sameThickness(b.thickness, thickness));
  const byName = same.find((b) => b.id === named);
  if (byName) return byName;
  return sameThickness(stockThickness, thickness) ? null : same[0];
}

/** `board` with one more sheet. */
const withSheet = (board: Board): Board => ({
  ...board,
  sheets: { count: (board.sheets?.count ?? 1) + 1, gap: board.sheets?.gap ?? SHEET_GAP },
});

/** Whether a box fits on an empty sheet of this size, however little is left round it. */
const fitsSheet = (box: Bounds, sheet: StockRect): boolean =>
  box.max.x - box.min.x <= sheet.width + 1e-6 && box.max.y - box.min.y <= sheet.height + 1e-6;

/** Where a box goes on an empty sheet that leaves no proper room round it. */
function tightSpot(w: number, h: number, sheet: StockRect, gaps: Gaps): { x: number; y: number } {
  const along = (from: number, room: number) => from + (room >= 0 ? room / 2 : gaps.edge);
  return { x: along(sheet.x, sheet.width - w), y: along(sheet.y, sheet.height - h) };
}

/** Where a box goes on a board: how far it moves, and the board, with a sheet more if it needed one. */
export interface BoardSpot {
  move: { x: number; y: number };
  /** 0-based among the board's sheets. */
  sheet: number;
  board: Board;
  fits: boolean;
}

/**
 * A free place for `box` on `board`, clear of `taken`: the first sheet with room,
 * else a sheet more. A box too big for a sheet goes on one of its own, running
 * off it, with `fits` false.
 */
export function spotOnBoard(
  doc: CADDocument,
  board: Board,
  box: Bounds,
  taken: readonly Bounds[],
): BoardSpot {
  const gaps = gapsFor(doc);
  const w = box.max.x - box.min.x;
  const h = box.max.y - box.min.y;
  const at = (x: number, y: number) => ({ x: x - box.min.x, y: y - box.min.y });
  const fits = fitsSheet(box, board);
  const count = boardSheets(doc, board).length;
  const grown = withSheet(board);
  const sheets = boardSheets(doc, grown);
  // The last of these is the sheet it does not have yet, and is empty.
  for (let k = 0; ; k++) {
    const empty = k === count || !taken.some((b) => sheetOf([sheets[k]], b) === 0);
    const spot =
      findSpot(w, h, boundsOf(sheets[k]), taken, gaps) ??
      (empty ? tightSpot(w, h, sheets[k], gaps) : null);
    if (spot) return { move: at(spot.x, spot.y), sheet: k, board: k < count ? board : grown, fits };
  }
}

/** The box round each part, and round each shape that is in none. */
export function boxesOnSheets(
  doc: CADDocument,
  scan: PartScan,
  except: ReadonlySet<string> = new Set(),
): Bounds[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const box = (ids: readonly string[]): Bounds[] => {
    const b = unionBox(ids.map((id) => byId.get(id)).filter((e): e is Entity => !!e).map((e) => e.bounds()));
    return b ? [b] : [];
  };
  return [
    ...scan.parts.filter((p) => !except.has(p.id)).flatMap((p) => box(p.entityIds)),
    ...scan.loose.flatMap((id) => box([id])),
  ];
}

export interface PutReport extends ApplyReport {
  /** Parts bigger than a sheet of the board. They were left where they were. */
  tooBig: DocPart[];
}

/**
 * Move parts onto a sheet of `board` (null: the stock), where there is room, with
 * everything on them; a sheet is added when there is none. Null when none of them
 * fits on a sheet. Mutates `doc`: the caller owns history, the solve after it and
 * the change event.
 *
 * Moved as Nest moves them ({@link applyNest}), so what tied a part to one that
 * stays behind is let go of here for the same reason.
 */
export function putOnBoard(
  doc: CADDocument,
  isMoving: (part: DocPart) => boolean,
  board: Board | null,
): PutReport | null {
  const scan = scanParts(doc);
  const moving = scan.parts.filter(isMoving);
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const taken = boxesOnSheets(doc, scan, new Set(moving.map((p) => p.id)));
  // The stock is placed on as any board is, and its sheets written back.
  let on: Board = board ?? {
    ...stockBox(doc),
    id: "stock",
    thickness: doc.stockThickness,
    ...(doc.nestSheets ? { sheets: { ...doc.nestSheets } } : {}),
  };
  const placements: NestPlacement[] = [];
  const tooBig: DocPart[] = [];
  for (const part of moving) {
    const box = unionBox(part.entityIds.map((id) => byId.get(id)!.bounds()))!;
    if (!fitsSheet(box, on)) {
      tooBig.push(part);
      continue;
    }
    const spot = spotOnBoard(doc, on, box, taken);
    on = spot.board;
    const { x, y } = spot.move;
    const sheet = boardSheets(doc, on)[spot.sheet];
    placements.push({ id: part.id, sheet: spot.sheet, angle: 0, x: x - sheet.x, y: y - sheet.y });
    taken.push({
      min: { x: box.min.x + x, y: box.min.y + y },
      max: { x: box.max.x + x, y: box.max.y + y },
    });
  }
  if (placements.length === 0) return null;
  const placed = new Set(placements.map((p) => p.id));
  const report = applyNest(
    doc,
    { ...scan, parts: moving.filter((p) => placed.has(p.id)) },
    placements,
    layoutFor({ x: on.x, y: on.y }, on.width, on.height, on.sheets?.gap ?? SHEET_GAP),
  );
  if (board) adoptBoards(doc, [on]);
  else if (on.sheets && on.sheets.count !== (doc.nestSheets?.count ?? 1)) {
    doc.stockRect = stockBox(doc);
    doc.nestSheets = on.sheets;
  }
  return { ...report, tooBig };
}

/** The shapes lying on `board`'s sheets. */
export function shapesOnBoard(doc: CADDocument, board: Board): string[] {
  const sheets = sheetRects(doc);
  return doc.entities
    .filter((e) => e.id !== ORIGIN_ENTITY_ID && sheets[sheetOf(sheets, e.bounds())]?.board?.id === board.id)
    .map((e) => e.id);
}

/**
 * Where each board has to sit so that none lies on the stock or on another, for a
 * stock whose row reaches up to `top`. Only the ones that have to move are listed.
 */
export function boardShifts(
  doc: CADDocument,
  top: number = stockTop(doc),
): { board: Board; dy: number }[] {
  const out: { board: Board; dy: number }[] = [];
  let floor = top;
  for (const board of [...doc.boards].sort((a, b) => a.y - b.y)) {
    const y = board.y < floor - 1e-6 ? floor + SHEET_GAP : board.y;
    if (y !== board.y) out.push({ board, dy: y - board.y });
    floor = y + board.height;
  }
  return out;
}

/**
 * Move boards up, with what is on them, when the stock or a board below has
 * grown into them. Under another board's sheet, a part would be cut from the
 * wrong one.
 */
export function keepBoardsClear(doc: CADDocument): void {
  const shifts = boardShifts(doc);
  // What was on a board is what lies on its own sheets, whatever has grown over
  // them. Read before anything moves: one board can pass through another's place.
  const ids = shifts.map(({ board }) => {
    const sheets = boardSheets(doc, board);
    return doc.entities
      .filter((e) => e.id !== ORIGIN_ENTITY_ID && sheetOf(sheets, e.bounds()) >= 0)
      .map((e) => e.id);
  });
  shifts.forEach(({ board, dy }, i) => {
    slideShapes(doc, ids[i], { x: 0, y: dy });
    board.y += dy;
  });
}
