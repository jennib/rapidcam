/**
 * What the canvas writes on each part: its name, and an arrow along its grain.
 *
 * A note is worked out from the list of parts, which means finding every outline
 * in the drawing, too slow for each frame. So it is made when the drawing
 * changes and hung on the shape that draws the outline: while a part is dragged
 * its note goes with it, and is made again when the drag is over.
 */

import { listParts, type PartInfo } from "../cam/parts";
import { interiorPoint } from "../cam/regions";
import { pointInPolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import type { PartNamer } from "../generators/partNames";
import { partLabels, upright } from "../generators/partLabels";
import type { CADDocument } from "../model/document";
import type { Entity, EntityId } from "../model/entities";

export interface PartNote {
  /** The outline shape the note is hung on, and where its middle was. */
  entityId: EntityId;
  hungAt: Vec2;
  /** Where the note goes, and the way it reads, radians. */
  at: Vec2;
  angle: number;
  /** The part along and across that line, mm. The note has to fit in it. */
  length: number;
  width: number;
  /** Null when the part has none, or has it engraved: saying it twice is a smudge. */
  name: string | null;
  /** Then the note goes under the engraving: how far down that starts, and the edge is, mm. */
  under: { from: number; to: number } | null;
  grain: "along" | "across" | null;
}

const middleOf = (e: Entity): Vec2 => {
  const b = e.bounds();
  return { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
};

const boxCorners = (e: Entity): Vec2[] => {
  const { min, max } = e.bounds();
  return [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
};

/** How far the points reach below `at`, for someone reading along `angle`. */
const below = (pts: readonly Vec2[], at: Vec2, angle: number): number =>
  Math.max(...pts.map((p) => (p.x - at.x) * Math.sin(angle) - (p.y - at.y) * Math.cos(angle)));

/** The middle of the part, or of its widest stretch when the middle is cut out of it. */
function spotOn(part: PartInfo): Vec2 | null {
  const pts = part.outline.flat();
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const mid = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
  const ring = part.outline.find((r) => pointInPolygon(mid, r));
  if (ring && !part.holes.some((h) => pointInPolygon(mid, h))) return mid;
  return interiorPoint(part.outline[0], part.holes);
}

export function partNotes(doc: CADDocument, say?: PartNamer): PartNote[] {
  // A part is a flat piece of a sheet: a wrapped or a tufted job has none.
  if (doc.isRotary || doc.isTufting) return [];
  const engraved = new Map(partLabels(doc).map((e) => [e.id, e] as const));
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const notes: PartNote[] = [];
  for (const row of listParts(doc, say)) {
    if (!row.name && !row.grain) continue;
    for (const part of row.parts) {
      const outline = byId.get(part.outlineIds[0]);
      const label = part.entityIds.map((id) => engraved.get(id)).find((e) => e?.text === row.name);
      const at = label ? middleOf(label) : spotOn(part);
      if (!outline || !at || (label && !row.grain)) continue;
      const angle = upright(part.angle);
      notes.push({
        entityId: outline.id,
        hungAt: middleOf(outline),
        at,
        angle,
        length: part.length,
        width: part.width,
        name: label ? null : row.name,
        under: label
          ? { from: below(boxCorners(label), at, angle), to: below(part.outline.flat(), at, angle) }
          : null,
        grain: row.grain && (row.grain === "length" ? "along" : "across"),
      });
    }
  }
  return notes;
}

/** Text height and the arrow's long side, px. */
export const NOTE_FONT = "12px system-ui, sans-serif";
const TEXT_H = 12;
const ARROW = 26;
const GAP = 7;
/** Clear space kept to the part's edge, px. */
const EDGE = 4;

export interface PlacedNote {
  /** Screen position of the note's middle, and the turn to draw it at, radians. */
  x: number;
  y: number;
  turn: number;
  /** Middle of each piece along the note's own line, px. Null when it is not drawn. */
  textAt: number | null;
  arrow: { at: number; down: number; across: boolean; half: number } | null;
}

/**
 * Lay a note out at the current zoom, in px, or null when nothing of it fits on
 * its part. The name goes first when there is only room for one.
 */
export function placeNote(
  note: PartNote,
  moved: Vec2,
  toScreen: (p: Vec2) => Vec2,
  scale: number,
  measure: (text: string) => number,
): PlacedNote | null {
  const along = note.length * scale - 2 * EDGE;
  const across = note.width * scale - 2 * EDGE;
  const text = note.name ? measure(note.name) : 0;
  const textFits = note.name !== null && text <= along && TEXT_H <= across;
  // Half of the part at most, so an arrow is a mark on it and not a second outline.
  const run = note.grain === "across" ? across : along;
  const half = Math.min(ARROW / 2, run / 2);
  const wide = note.grain === "across" ? 8 : 2 * half;
  const tall = note.grain === "across" ? 2 * half : 8;
  const beside = textFits ? text + GAP : 0;
  const arrowFits = note.grain !== null && half >= 7 && beside + wide <= along && tall <= across;
  if (!textFits && !arrowFits) return null;
  const at = toScreen({ x: note.at.x + moved.x, y: note.at.y + moved.y });
  const total = (textFits ? text : 0) + (arrowFits ? wide : 0) + (textFits && arrowFits ? GAP : 0);
  // The name is cut into the part already: under it, or not at all.
  const down = note.under ? note.under.from * scale + GAP + tall / 2 : 0;
  if (note.under && down + tall / 2 + EDGE > note.under.to * scale) return null;
  return {
    x: at.x,
    y: at.y,
    turn: -note.angle,
    textAt: textFits ? -total / 2 + text / 2 : null,
    arrow: arrowFits
      ? { at: total / 2 - wide / 2, down, across: note.grain === "across", half }
      : null,
  };
}

/** How far the shape a note hangs on has moved since the note was made. */
export function noteMoved(note: PartNote, e: Entity): Vec2 {
  const now = middleOf(e);
  return { x: now.x - note.hungAt.x, y: now.y - note.hungAt.y };
}
