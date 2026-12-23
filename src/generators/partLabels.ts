/**
 * Part names cut into the parts, so a stack of panels off the machine can be
 * told apart.
 *
 * A label is ordinary text on a layer of its own, with one toolpath over all of
 * them. Nothing links it to its part but where it stands: the label of a part is
 * the text on that layer inside its outline. So it can be moved, restyled or
 * deleted like any text, Nest carries it along with the part, and running the
 * command again brings the words up to date without making a second set.
 */

import { collectClosedLoops } from "../cam/loops";
import { listParts, nameParts, type PartInfo, type PartRow } from "../cam/parts";
import { resolveRegion } from "../cam/regions";
import { type CAMOperation, seversOutline, type ToolDef } from "../cam/types";
import { defaultFontId, getFont, listFonts } from "../core/fontManager";
import { type Box, rectInsidePolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import { type EntityId, TextEntity } from "../model/entities";
import { ensureLayer } from "./index";
import type { PartNamer } from "./partNames";
import { assignToolNumbers, buildOp } from "./suggestOps";

/** English in every language: it is how a file's labels are found again. */
export const PART_LABEL_LAYER = "Part Labels";
const LAYER_COLOR = "#e0a458";

/** Text sizes to try, mm, biggest first. Below the last, the bit closes the letters up. */
const SIZES = [12, 10, 8, 6, 5];
/** Wood left between a label and the part's edge or anything cut in it, mm: this if it can be, or this. */
const MARGINS = [12, 3];
/**
 * One light line round each letter, mm deep. Not a V-carve, which fills the
 * letters in: that took four minutes a name and this under one, for a mark
 * nobody sees once the thing is put together.
 */
const DEPTH = 0.4;
/** A mark, not a cut: what the toolpath dialog starts a Score at. */
const LASER_MARK_POWER = 15;

export type LabelSkipReason = "no-room" | "no-letters";

export interface PartLabelReport {
  /** Parts that carry their name now. */
  labelled: number;
  /** Labels made or changed by this run. */
  changed: number;
  skipped: { name: string; reason: LabelSkipReason }[];
}

export interface PartLabelOptions {
  library?: readonly ToolDef[];
  say?: PartNamer;
  /** What to call the nth part nobody named, in the reader's language. */
  unnamed?: (n: number) => string;
}

const labelLayerId = (doc: CADDocument): string | null =>
  doc.layers.find((l) => l.name === PART_LABEL_LAYER && !l.fixture)?.id ?? null;

/** Every label in the drawing. */
export function partLabels(doc: CADDocument): TextEntity[] {
  const layer = labelLayerId(doc);
  if (!layer) return [];
  return doc.entities.filter((e): e is TextEntity => e instanceof TextEntity && e.layerId === layer);
}

/** A loaded font with a letter for every character, the default one if it will do. */
function fontFor(text: string): string | null {
  const first = defaultFontId();
  for (const id of [first, ...listFonts().map((f) => f.id)]) {
    const font = getFont(id);
    if (font && [...text].every((ch) => ch === " " || font.charToGlyphIndex(ch) > 0)) return id;
  }
  return null;
}

const turn = (p: Vec2, angle: number): Vec2 => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};

const boxOf = (pts: readonly Vec2[]): Box => ({
  min: { x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)) },
  max: { x: Math.max(...pts.map((p) => p.x)), y: Math.max(...pts.map((p) => p.y)) },
});
const cornersOf = (b: Box): Vec2[] => [
  b.min,
  { x: b.max.x, y: b.min.y },
  b.max,
  { x: b.min.x, y: b.max.y },
];
const grow = (b: Box, by: number): Box => ({
  min: { x: b.min.x - by, y: b.min.y - by },
  max: { x: b.max.x + by, y: b.max.y + by },
});
const meet = (a: Box, b: Box): boolean =>
  a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y;

/** A part laid straight: its outline and what is cut in it, turned so its length runs along x. */
interface Laid {
  angle: number;
  rings: Vec2[][];
  box: Box;
  cuts: Box[];
}

/**
 * How far past its own outline each shape's toolpaths cut, mm. A cut outside a
 * shape, or on its line, takes wood a cutter's width beyond it, and a drilled
 * point is drawn as nothing at all.
 */
function reach(doc: CADDocument): Map<EntityId, number> {
  const out = new Map<EntityId, number>();
  for (const op of doc.operations) {
    if (op.type === "pocket" || (op.type === "profile" && op.side === "inside")) continue;
    for (const id of op.entityIds) out.set(id, Math.max(out.get(id) ?? 0, op.diameter));
  }
  return out;
}

function layStraight(
  doc: CADDocument,
  part: PartInfo,
  pockets: readonly Vec2[][],
  past: ReadonlyMap<EntityId, number>,
  ignore: ReadonlySet<EntityId>,
): Laid {
  const rings = part.outline.map((ring) => ring.map((p) => turn(p, -part.angle)));
  const box = boxOf(rings.flat());
  const outline = new Set(part.outlineIds);
  const inside = new Set(part.entityIds.filter((id) => !outline.has(id) && !ignore.has(id)));
  const cuts: Box[] = [];
  for (const e of doc.entities) {
    if (!inside.has(e.id) || e.isConstruction) continue;
    const at = boxOf(cornersOf(e.bounds()).map((p) => turn(p, -part.angle)));
    cuts.push(grow(at, past.get(e.id) ?? 0));
  }
  // A pocket up to the part's edge is bounded by the outline and one line, and
  // the line alone does not say which side of it is cut away. One over the whole
  // part is a skim, and the label goes on what it leaves.
  for (const ring of pockets) {
    const at = boxOf(ring.map((p) => turn(p, -part.angle)));
    if (!meet(at, box)) continue;
    const covers = cornersOf(box).every(
      (c) => c.x > at.min.x - 0.1 && c.x < at.max.x + 0.1 && c.y > at.min.y - 0.1 && c.y < at.max.y + 0.1,
    );
    if (!covers) cuts.push(at);
  }
  return { angle: part.angle, rings, box, cuts };
}

const clear = (at: Box, part: Laid): boolean =>
  !part.cuts.some((c) => meet(at, c)) && part.rings.some((ring) => rectInsidePolygon(at, ring));

/** The middles of the gaps between cuts, and an even spread, along one axis. */
function stops(part: Laid, k: "x" | "y"): number[] {
  const lo = part.box.min[k];
  const hi = part.box.max[k];
  const edges = [lo, hi, ...part.cuts.flatMap((c) => [c.min[k], c.max[k]])]
    .filter((v) => v >= lo && v <= hi)
    .sort((a, b) => a - b);
  const out = [(lo + hi) / 2];
  for (let i = 0; i + 1 < edges.length; i++) out.push((edges[i] + edges[i + 1]) / 2);
  const N = 40;
  for (let i = 1; i < N; i++) out.push(lo + ((hi - lo) * i) / N);
  return out;
}

/** Put `label` where it is on the part and clear of its cuts, as near the middle as it can be. */
function place(label: TextEntity, part: Laid): boolean {
  const mid = { x: (part.box.min.x + part.box.max.x) / 2, y: (part.box.min.y + part.box.max.y) / 2 };
  const spots = stops(part, "x")
    .flatMap((x) => stops(part, "y").map((y) => ({ x, y })))
    .sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y));
  for (const size of SIZES) {
    label.sizeMM = size;
    const ink = label.localBox();
    const w = ink.max.x - ink.min.x;
    const h = ink.max.y - ink.min.y;
    for (const [across, margin] of [
      [false, MARGINS[0]],
      [false, MARGINS[1]],
      [true, MARGINS[0]],
      [true, MARGINS[1]],
    ] as const) {
      const half = across ? { x: h / 2, y: w / 2 } : { x: w / 2, y: h / 2 };
      const spot = spots.find((s) =>
        clear(
          grow({ min: { x: s.x - half.x, y: s.y - half.y }, max: { x: s.x + half.x, y: s.y + half.y } }, margin),
          part,
        ),
      );
      if (!spot) continue;
      label.angle = upright(part.angle + (across ? Math.PI / 2 : 0));
      const centre = turn(spot, part.angle);
      const off = turn({ x: (ink.min.x + ink.max.x) / 2, y: (ink.min.y + ink.max.y) / 2 }, label.angle);
      label.position = { x: centre.x - off.x, y: centre.y - off.y };
      return true;
    }
  }
  return false;
}

/** The same line, read from the bottom or the right: never upside down. */
export function upright(angle: number): number {
  let a = angle % Math.PI;
  if (a > Math.PI / 2 + 1e-6) a -= Math.PI;
  if (a <= -Math.PI / 2 + 1e-6) a += Math.PI;
  return Math.abs(a) < 1e-12 ? 0 : a;
}

/** Whether a label is still on wood that stays, wherever it was put. */
function stillClear(label: TextEntity, part: Laid): boolean {
  const ink = cornersOf(label.localBox()).map((p) => {
    const w = turn(p, label.angle);
    return turn({ x: w.x + label.position.x, y: w.y + label.position.y }, -part.angle);
  });
  return clear(boxOf(ink), part);
}

function sync(
  doc: CADDocument,
  rows: readonly PartRow[],
  opts: PartLabelOptions,
  /** Only parts that have a label already: a rename changes words, it does not add any. */
  existingOnly: boolean,
): PartLabelReport & { made: TextEntity[]; gone: Set<EntityId> } {
  const all = new Set(partLabels(doc).map((e) => e.id));
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const loops = collectClosedLoops(doc.entities);
  const pockets = doc.operations
    .filter((op) => op.type === "pocket")
    .flatMap((op) => op.regions ?? [])
    .flatMap((ref) => {
      const face = resolveRegion(ref, loops);
      return face ? [face.outer] : [];
    });
  const past = reach(doc);
  const report = { labelled: 0, changed: 0, skipped: [] as PartLabelReport["skipped"] };
  const made: TextEntity[] = [];
  const gone = new Set<EntityId>();
  for (const row of rows) {
    const name = row.name ?? (opts.unnamed ?? ((n: number) => `Part ${n}`))(row.number);
    let failed: LabelSkipReason | null = null;
    for (const part of row.parts) {
      const mine = part.entityIds.filter((id) => all.has(id)).map((id) => byId.get(id) as TextEntity);
      if (existingOnly && mine.length === 0) continue;
      const laid = layStraight(doc, part, pockets, past, all);
      if (mine.length > 0 && mine.every((e) => e.text === name && stillClear(e, laid))) {
        report.labelled++;
        continue;
      }
      const font = fontFor(name);
      const label = mine[0] ?? new TextEntity(name, font ?? "", SIZES[0], { x: 0, y: 0 });
      label.text = name;
      if (font && !mine[0]) label.fontId = font;
      const fits = font !== null && place(label, laid);
      for (const extra of fits ? mine.slice(1) : mine) gone.add(extra.id);
      if (!fits) {
        failed = font === null ? "no-letters" : "no-room";
        continue;
      }
      if (!mine[0]) made.push(label);
      report.labelled++;
      report.changed++;
    }
    if (failed) report.skipped.push({ name, reason: failed });
  }
  return { ...report, made, gone };
}

/**
 * Put every part's name on it, with one toolpath that cuts them all before the
 * parts are cut free. Parts with no name are called Part 1, Part 2, and keep it,
 * so the list and the wood say the same. Mutates `doc`; the caller owns history,
 * and must have the fonts loaded.
 */
export function engravePartNames(doc: CADDocument, opts: PartLabelOptions = {}): PartLabelReport {
  if (doc.isRotary || doc.isTufting) return { labelled: 0, changed: 0, skipped: [] };
  nameTheRest(doc, opts);
  const rows = listParts(doc, opts.say);
  const { made, gone, ...report } = sync(doc, rows, opts, false);
  if (made.length > 0) {
    const layerId = ensureLayer(doc, { name: PART_LABEL_LAYER, color: LAYER_COLOR });
    for (const e of made) {
      e.layerId = layerId;
      doc.entities.push(e);
    }
  }
  // A label that is on no part any more would be cut into the waste.
  const onParts = new Set(rows.flatMap((r) => r.parts.flatMap((p) => p.entityIds)));
  for (const e of partLabels(doc)) if (!made.includes(e) && !onParts.has(e.id)) gone.add(e.id);

  const ids = partLabels(doc)
    .map((e) => e.id)
    .filter((id) => !gone.has(id));
  if (ids.length > 0) addLabelOp(doc, ids, opts);
  if (gone.size > 0) doc.batchRemove(gone);
  return report;
}

/**
 * Name the parts nobody has. Written down rather than counted off each time:
 * the count shifts as soon as one of them is named, and the wood cannot.
 */
function nameTheRest(doc: CADDocument, opts: PartLabelOptions): void {
  const rows = listParts(doc, opts.say);
  const taken = new Set(rows.map((r) => r.name));
  const english = (n: number) => `Part ${n}`;
  // The built-in fonts have no Japanese or Chinese letters.
  const call = opts.unnamed && fontFor(opts.unnamed(1)) !== null ? opts.unnamed : english;
  let n = 1;
  for (const row of rows) {
    if (row.name !== null) continue;
    while (taken.has(call(n))) n++;
    taken.add(call(n));
    nameParts(doc, row.parts, call(n));
  }
}

function addLabelOp(doc: CADDocument, ids: EntityId[], opts: PartLabelOptions): void {
  const labels = new Set(ids);
  const cutting = doc.operations.filter((op) => op.entityIds.some((id) => labels.has(id)));
  const covered = new Set(cutting.flatMap((op) => op.entityIds));
  const missing = ids.filter((id) => !covered.has(id));
  if (missing.length === 0) return;
  if (cutting.length > 0) {
    cutting[0].entityIds = [...cutting[0].entityIds, ...missing];
    return;
  }
  const name = "Part names";
  const depth = Math.min(DEPTH, doc.stockThickness / 3);
  const op = buildOp(doc, { name, kind: "engrave", depth: -depth, stepdown: depth }, ids, {
    library: opts.library,
    toolType: "v-bit",
  });
  if (!op) return;
  // The app's usual engrave power would burn a thin sheet through.
  if (doc.isLaser) Object.assign(op, { type: "score", laserPower: LASER_MARK_POWER } satisfies Partial<CAMOperation>);
  assignToolNumbers(doc, [op], opts.library);
  const stock = { thickness: doc.stockThickness, isLaser: doc.isLaser };
  const free = doc.operations.findIndex((o) => seversOutline(o, stock));
  doc.operations.splice(free < 0 ? doc.operations.length : free, 0, op);
}

/**
 * After parts are renamed: the ones that carry a label carry the new name. One
 * whose new name does not fit loses its label, rather than be cut with the old
 * name. Mutates `doc`; the caller owns history and the change event.
 */
export function updatePartNames(doc: CADDocument, opts: PartLabelOptions = {}): PartLabelReport {
  if (partLabels(doc).length === 0) return { labelled: 0, changed: 0, skipped: [] };
  const { made: _, gone, ...report } = sync(doc, listParts(doc, opts.say), opts, true);
  if (gone.size > 0) doc.batchRemove(gone);
  return report;
}
