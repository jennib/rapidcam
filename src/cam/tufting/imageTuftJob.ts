/**
 * From a picture's colour groups to a tufting job on the document: one layer
 * per yarn, coloured like the yarn, holding that yarn's outlines, and one Tuft
 * Fill per yarn. Between the fills the program changes yarn the way the
 * machine is set to (M0 or M6), as for any two tufting toolpaths.
 *
 * The colour work is cam/tufting/imageColours.ts; this file only decides which
 * group is which yarn and puts the result on the document.
 */

import type { Vec2 } from "../../core/vec2";
import type { CADDocument, LayerDef } from "../../model/document";
import { PolylineEntity, RasterImageEntity } from "../../model/entities";
import { uniqueId } from "../../model/ids";
import { type CAMOperation, DEFAULTS } from "../types";
import { type LabelMap, traceLabelRings, tuftGrid } from "./imageColours";

/** One yarn: what to call it, its colour, and the colour groups it tufts. */
export interface ImageYarn {
  name: string;
  /** `#rrggbb`: the layer's colour, so the drawing shows the rug. */
  color: string;
  /** Indexes into the picture's colour groups. */
  groups: number[];
}

/** Where the picture lands in the design, mm: lower-left corner and size. */
export interface ImagePlacement {
  x: number;
  y: number;
  widthMM: number;
  heightMM: number;
}

export interface PlannedYarn {
  yarn: ImageYarn;
  /** Outlines and holes, design mm. */
  rings: Vec2[][];
  /** Area this yarn covers, mm². */
  areaMM2: number;
}

export interface ImageTuftSettings {
  /** Row spacing for every fill, mm; the grid is half of it. */
  rowSpacing: number;
  /** A patch narrower than this (mm, as the side of a square) joins its neighbour. */
  smallestPatchMM: number;
}

/** Grid pixels a picture of this size is traced at: half a row each, never finer than the picture. */
export function tuftGridSize(
  pic: { width: number; height: number },
  place: Pick<ImagePlacement, "widthMM" | "heightMM">,
  rowSpacing: number,
): { width: number; height: number } {
  const pitch = Math.max(0.25, rowSpacing / 2);
  return {
    width: Math.max(1, Math.min(pic.width, Math.round(place.widthMM / pitch))),
    height: Math.max(1, Math.min(pic.height, Math.round(place.heightMM / pitch))),
  };
}

/**
 * The picture's labels with each group replaced by its yarn's index; groups
 * no yarn tufts all become one bare label, `yarns.length`.
 */
export function yarnLabels(map: LabelMap, yarns: readonly ImageYarn[], groupCount: number): LabelMap {
  const table = new Int32Array(groupCount).fill(yarns.length);
  yarns.forEach((y, i) => {
    for (const g of y.groups) if (g >= 0 && g < groupCount) table[g] = i;
  });
  const labels = new Int32Array(map.labels.length);
  for (let i = 0; i < labels.length; i++) labels[i] = table[map.labels[i]] ?? yarns.length;
  return { width: map.width, height: map.height, labels };
}

/** The grid that gets traced: the yarn labels shrunk and cleaned (see imageColours.tuftGrid). */
export function yarnGrid(
  map: LabelMap,
  yarns: readonly ImageYarn[],
  groupCount: number,
  place: ImagePlacement,
  s: ImageTuftSettings,
): LabelMap {
  const size = tuftGridSize(map, place, s.rowSpacing);
  const pxArea = (place.widthMM / size.width) * (place.heightMM / size.height);
  const minPixels = Math.ceil((s.smallestPatchMM * s.smallestPatchMM) / pxArea);
  return tuftGrid(yarnLabels(map, yarns, groupCount), size.width, size.height, minPixels);
}

/**
 * The yarns the grid kept less than half of: colour in strokes or specks
 * narrower than about two rows, which the clean-up joins to its neighbours.
 * Physically right (a gun can't tuft a line thinner than its row), and it
 * still has to be SAID: lettering losing three letters of four looks like a
 * fault when nothing explains it. Yarns under 0.2% of the picture are left
 * out of it — a speck is expected to go.
 */
export function thinYarns(
  grid: LabelMap,
  yarns: readonly ImageYarn[],
  groupShares: readonly number[],
): ImageYarn[] {
  const counts = new Float64Array(yarns.length + 1);
  for (const l of grid.labels) counts[l]++;
  const total = grid.labels.length || 1;
  return yarns.filter((y, i) => {
    const want = y.groups.reduce((s, g) => s + (groupShares[g] ?? 0), 0);
    return want >= 0.002 && counts[i] / total < want / 2;
  });
}

/**
 * Each yarn's outlines in design mm, largest yarn first, yarns with nothing to
 * tuft left out.
 */
export function planImageTuft(
  grid: LabelMap,
  yarns: readonly ImageYarn[],
  place: ImagePlacement,
): PlannedYarn[] {
  const sx = place.widthMM / grid.width;
  const sy = place.heightMM / grid.height;
  // One whole pixel, as Trace Image uses and for its reason: a slanted edge's
  // staircase sits up to a pixel off the line it stands for, and anything
  // tighter keeps the steps. Measured: at 0.75 an oval drawn at 2 mm a pixel
  // came out visibly stepped. Borders are shared, so smoothing can't open a
  // gap between two colours whatever this is.
  const rings = traceLabelRings(grid, 1);
  const counts = new Float64Array(yarns.length + 1);
  for (const l of grid.labels) counts[l]++;
  const out: PlannedYarn[] = [];
  yarns.forEach((yarn, i) => {
    const r = rings.get(i);
    if (!r || r.length === 0) return;
    out.push({
      yarn,
      rings: r.map((ring) => ring.map((p) => ({ x: place.x + p.x * sx, y: place.y + place.heightMM - p.y * sy }))),
      areaMM2: counts[i] * sx * sy,
    });
  });
  // Largest first. Any order tufts the same rug; this one is a start the
  // operator can drag into their own.
  return out.sort((p, q) => q.areaMM2 - p.areaMM2);
}

export interface AddedImageTuft {
  layers: LayerDef[];
  ops: CAMOperation[];
  entities: PolylineEntity[];
}

/**
 * Put a planned job on the document: a layer, its outlines and a Tuft Fill per
 * yarn, plus the picture itself (greyscale) on a layer of its own when an image
 * id is given, to check the outlines against. The caller takes the undo
 * checkpoint first.
 */
export function addImageTuftJob(
  doc: CADDocument,
  planned: readonly PlannedYarn[],
  s: Pick<ImageTuftSettings, "rowSpacing">,
  reference?: { imageId: string; name: string; place: ImagePlacement },
): AddedImageTuft {
  const added: AddedImageTuft = { layers: [], ops: [], entities: [] };
  const newLayer = (name: string, color: string): LayerDef => {
    const layer: LayerDef = { id: uniqueId("layer"), name, color, visible: true, locked: false };
    doc.layers.push(layer);
    added.layers.push(layer);
    return layer;
  };

  if (reference) {
    const layer = newLayer(reference.name, "#888888");
    const p = reference.place;
    const img = new RasterImageEntity(reference.imageId, { x: p.x, y: p.y }, p.widthMM, p.heightMM);
    img.layerId = layer.id;
    doc.add(img);
    // Locked, so a click aimed at an outline doesn't pick up the picture under it.
    layer.locked = true;
  }

  for (const { yarn, rings } of planned) {
    const layer = newLayer(yarn.name, yarn.color);
    const ids: string[] = [];
    for (const ring of rings) {
      const pl = new PolylineEntity(ring, true);
      // Set before adding: `doc.add` moves a default-layer entity to the active layer.
      pl.layerId = layer.id;
      added.entities.push(doc.add(pl));
      ids.push(pl.id);
    }
    const op: CAMOperation = {
      id: uniqueId("cam"),
      name: yarn.name,
      type: "tuft-fill",
      side: "outside",
      entityIds: ids,
      toolType: DEFAULTS.toolType,
      toolNumber: DEFAULTS.toolNumber,
      diameter: DEFAULTS.diameter,
      feedrate: DEFAULTS.feedrate,
      plungeRate: DEFAULTS.plungeRate,
      spindleSpeed: DEFAULTS.spindleSpeed,
      safeZ: DEFAULTS.safeZ,
      depth: DEFAULTS.depth,
      stepdown: DEFAULTS.stepdown,
      stepover: DEFAULTS.stepover,
      tuftRowSpacing: s.rowSpacing,
      // Neighbouring colours share their border: outlining both would tuft
      // every border twice.
      tuftOutline: false,
    };
    doc.operations.push(op);
    added.ops.push(op);
  }
  doc.emitChange();
  return added;
}
