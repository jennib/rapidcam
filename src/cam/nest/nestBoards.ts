/**
 * Nest, for a job on more than one board: each board's parts are packed onto that
 * board's own sheets. A part never changes board here. That is the thickness it
 * is cut at, and only the person can say it is a different one.
 */

import { type Board, type CADDocument, stockBox } from "../../model/document";
import { ORIGIN_ENTITY_ID } from "../../model/ids";
import { slideShapes } from "../../generators/addedShapes";
import { boardShifts, SHEET_GAP } from "../boards";
import { type ApplyReport, applyNest, type PartScan } from "./nestDoc";
import type { NestPlacement } from "./nestEngine";
import { boardOfPart, boardSheets, layoutFor, otherBoards, setNestSheets, sheetOf } from "./nestSheets";

/** One board and the parts on it. */
export interface BoardGroup {
  /** Null for the stock. */
  board: Board | null;
  scan: PartScan;
}

/**
 * The job's parts by the board they lie on, the stock's first. A part on no sheet
 * is the stock's: that is where Nest has always brought back what it set aside.
 */
export function partsByBoard(doc: CADDocument, scan: PartScan): BoardGroup[] {
  const on = new Map(scan.parts.map((p) => [p.id, boardOfPart(doc, p)]));
  return [null, ...otherBoards(doc)]
    .map((board) => {
      const parts = scan.parts.filter((p) => on.get(p.id) === board);
      return { board, scan: board ? { ...scan, parts, loose: [], sheetOutline: [] } : { ...scan, parts } };
    })
    .filter(({ board, scan: s }) => board === null || s.parts.length > 0);
}

/** A board's parts, placed: on how many sheets, and of what size. */
export interface PlacedGroup extends BoardGroup {
  placements: readonly NestPlacement[];
  sheets: number;
  sheetW: number;
  sheetH: number;
}

/**
 * Put every group where it was placed. The stock may become another size, and a
 * board it grows into moves up with whatever Nest did not place on it.
 */
export function applyBoardNests(doc: CADDocument, groups: readonly PlacedGroup[]): ApplyReport {
  const placed = new Set(
    groups.flatMap((g) => {
      const ids = new Set(g.placements.map((pl) => pl.id));
      return g.scan.parts.filter((p) => ids.has(p.id)).flatMap((p) => p.entityIds);
    }),
  );
  // Read while everything is where it was: what else is on each board.
  const resting = new Map(
    otherBoards(doc).map((b) => {
      const sheets = boardSheets(doc, b);
      const ids = doc.entities
        .filter((e) => e.id !== ORIGIN_ENTITY_ID && !placed.has(e.id) && sheetOf(sheets, e.bounds()) >= 0)
        .map((e) => e.id);
      return [b.id, ids] as const;
    }),
  );
  const { x, y } = stockBox(doc);
  const layoutOf = (g: PlacedGroup) =>
    layoutFor(g.board ? { x: g.board.x, y: g.board.y } : { x, y }, g.sheetW, g.sheetH, SHEET_GAP);
  for (const g of groups) if (!g.board) setNestSheets(doc, layoutOf(g), g.sheets);
  if (otherBoards(doc).length > 0) {
    for (const { board, dy } of boardShifts(doc)) {
      slideShapes(doc, resting.get(board.id) ?? [], { x: 0, y: dy });
      board.y += dy;
    }
  }
  const total: ApplyReport = {
    removedConstraints: 0,
    removedDimensions: 0,
    removedPatterns: 0,
    keptSize: 0,
    regionsFixed: 0,
    expected: new Map(),
  };
  for (const g of groups) {
    const one = applyNest(doc, g.scan, g.placements, layoutOf(g));
    if (g.board) {
      if (g.sheets > 1) g.board.sheets = { count: g.sheets, gap: SHEET_GAP };
      else delete g.board.sheets;
    }
    total.removedConstraints += one.removedConstraints;
    total.removedDimensions += one.removedDimensions;
    total.removedPatterns += one.removedPatterns;
    total.keptSize += one.keptSize;
    total.regionsFixed += one.regionsFixed;
    for (const [k, p] of one.expected) total.expected.set(k, p);
  }
  return total;
}
