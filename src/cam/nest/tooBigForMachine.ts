/**
 * Is a job laid out on a sheet this machine cannot cut?
 *
 * A cabinet program nests for the sheet the shop buys, 4 × 8 feet; a hobby
 * router takes half of that or less. Such files used to be sorted out by hand,
 * deleting, moving and turning parts, with Nest parts on sheets one menu away.
 * So opening one says so and offers it.
 *
 * What counts is how far the PARTS on one sheet reach, plus the cut round them,
 * not the size of the sheet: a big sheet with parts in one corner can hang off
 * the machine. The export check (`exceeds-machine-travel`) measures the program
 * itself; before there are toolpaths, this is the nearest thing to it.
 *
 * Only the stock's sheets are measured. Nest never changes another board's size,
 * so for those it would be no answer.
 */

import type { MachineBed } from "../../core/prefs";
import type { CADDocument } from "../../model/document";
import type { EntityId } from "../../model/entities";
import { partsByBoard } from "./nestBoards";
import { type DocPart, defaultSpacing, scanParts } from "./nestDoc";
import { boardSheets, sheetOf } from "./nestSheets";

/** Rounding in an imported file is not a sheet that is too big (mm). */
const TOL = 0.01;

export interface TooBigForMachine {
  /** The furthest the parts on any one sheet reach, across and up, with the cut round them, mm. */
  width: number;
  height: number;
  /** Parts no sheet of the machine's size can hold, however they are turned. */
  oversize: number;
  /** The outlines of all the parts measured. */
  ids: EntityId[];
}

interface Box {
  min: { x: number; y: number };
  max: { x: number; y: number };
}

function around(boxes: Iterable<Box>): Box {
  const box: Box = {
    min: { x: Number.POSITIVE_INFINITY, y: Number.POSITIVE_INFINITY },
    max: { x: Number.NEGATIVE_INFINITY, y: Number.NEGATIVE_INFINITY },
  };
  for (const b of boxes) {
    box.min.x = Math.min(box.min.x, b.min.x);
    box.min.y = Math.min(box.min.y, b.min.y);
    box.max.x = Math.max(box.max.x, b.max.x);
    box.max.y = Math.max(box.max.y, b.max.y);
  }
  return box;
}

/**
 * The reach of a job that is too big for the machine and that nesting would help,
 * or null: it fits, the machine's size is not set, or no part would fit anyway.
 */
export function tooBigForMachine(doc: CADDocument, bed: MachineBed | null): TooBigForMachine | null {
  if (!bed || doc.isRotary || doc.isTufting) return null;
  const sheets = boardSheets(doc, null);
  // Finding the parts of a big nest takes a moment, and most files fit.
  if (sheets[0].width <= bed.width + TOL && sheets[0].height <= bed.height + TOL) return null;

  const { parts } = partsByBoard(doc, scanParts(doc))[0].scan;
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const boxOf = (p: DocPart): Box => around(p.outlineIds.map((id) => byId.get(id)!.bounds()));
  const boxes = parts.map(boxOf);
  const cut = defaultSpacing(doc);
  const onBed = (w: number, h: number): boolean =>
    w + cut <= bed.width + TOL && h + cut <= bed.height + TOL;

  let width = 0;
  let height = 0;
  sheets.forEach((_, k) => {
    const on = boxes.filter((b) => sheetOf(sheets, b) === k);
    if (on.length === 0) return;
    const { min, max } = around(on);
    width = Math.max(width, max.x - min.x);
    height = Math.max(height, max.y - min.y);
  });
  if (onBed(width, height)) return null;

  const oversize = boxes.filter(({ min, max }) => {
    const w = max.x - min.x;
    const h = max.y - min.y;
    return !onBed(w, h) && !onBed(h, w);
  }).length;
  if (oversize === parts.length) return null;
  return { width: width + cut, height: height + cut, oversize, ids: parts.flatMap((p) => p.outlineIds) };
}
