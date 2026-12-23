/**
 * The parts in a drawing, as a person would list them: a name, a size, a count.
 *
 * What a part IS comes from {@link scanParts}, the same answer Nest works from:
 * a closed outline and everything inside it. Nothing about it is stored.
 *
 * ## Where the name lives
 *
 * On the shape that draws the outline, in the `name` every entity already has.
 * Not in a list of parts beside the drawing: that would be a second record of
 * the same thing, naming shapes by id, and every copy, mirror, pattern, trim and
 * rebuild would have to keep it in step. A name on the shape goes where the
 * shape goes (test/parts.test.ts drives each of those).
 *
 * An outline drawn as separate lines carries the name on its lines, and is
 * called what at least half of them agree on ({@link commonName}), so replacing
 * one line does not lose the name and labelling one line does not become it. A
 * part that is a block is called what the block is called.
 */

import type { Vec2 } from "../core/vec2";
import { generatedPartName, type PartNamer } from "../generators/partNames";
import { renameBlockDefinition } from "../model/blockLibrary";
import { blockSubtreeEntityIds } from "../model/blockTree";
import type { CADDocument, GroupDef } from "../model/document";
import { commonName, type Entity, type EntityId } from "../model/entities";
import { type DocPart, scanParts } from "./nest/nestDoc";
import { signedArea } from "./offset";

export interface PartInfo {
  /** Everything in the part, its outline included. */
  entityIds: EntityId[];
  outlineIds: EntityId[];
  /** Its name, or null when nobody gave it one. */
  name: string | null;
  /** The smallest board it comes out of, longer side first, mm. */
  length: number;
  width: number;
}

/** Parts that are the same: one line of a cut list. */
export interface PartRow {
  /** Steady across rebuilds of the list: the first part's first outline shape. */
  key: EntityId;
  name: string | null;
  /** 1, 2, 3… among the rows with no name, to call them by. 0 when it has one. */
  number: number;
  length: number;
  width: number;
  parts: PartInfo[];
}

/** Two sizes this close are one size (mm). A solve leaves far less than this. */
const SIZE_TOL = 0.02;

/** Below this share of the outline, no direction is "the way its edges run". */
const MAIN_EDGE_SHARE = 0.2;

/**
 * The angle, 0 to 90 degrees in radians, that most of the outline's edge length
 * runs along or square to. Null for a disc or a gear, whose edges go every way.
 */
function mainDirection(verts: readonly Vec2[]): number | null {
  const byAngle: { angle: number; length: number; longest: number }[] = [];
  let total = 0;
  const quarter = Math.PI / 2;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-9) continue;
    total += length;
    let angle = Math.atan2(b.y - a.y, b.x - a.x) % quarter;
    if (angle < 0) angle += quarter;
    if (quarter - angle < 1e-7) angle = 0;
    const same = byAngle.find((d) => Math.abs(d.angle - angle) < 1e-4);
    if (!same) byAngle.push({ angle, length, longest: length });
    else {
      same.length += length;
      // The longest edge knows the angle best.
      if (length > same.longest) Object.assign(same, { angle, longest: length });
    }
  }
  let best: { angle: number; length: number } | null = null;
  for (const d of byAngle) {
    if (!best || d.length > best.length + 1e-6 || (d.angle === 0 && d.length > best.length - 1e-6))
      best = d;
  }
  return best && best.length >= total * MAIN_EDGE_SHARE ? best.angle : null;
}

/** Width and height of the points, measured along `angle`. */
function extentAlong(verts: readonly Vec2[], angle: number): [number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const p of verts) {
    const u = p.x * c + p.y * s;
    const v = p.y * c - p.x * s;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  return [u1 - u0, v1 - v0];
}

/**
 * The board a part is cut from: its size along its own edges, so turning it on
 * the sheet does not change it. Longer side first.
 */
function boardSize(part: DocPart, byId: ReadonlyMap<EntityId, Entity>): [number, number] {
  const verts = part.outline.flat();
  const angle = part.outline.length === 1 ? (mainDirection(verts) ?? 0) : 0;
  let size = extentAlong(verts, angle);
  if (angle === 0) {
    // The points stand on the curve and the straight lines between them cut its
    // bulge off; the shapes' own boxes are exact.
    const boxes = part.outlineIds.flatMap((id) => {
      const b = byId.get(id)?.bounds();
      return b ? [b.min, b.max] : [];
    });
    size = extentAlong([...verts, ...boxes], 0);
  }
  return size[0] >= size[1] ? size : [size[1], size[0]];
}

/** The block that IS this part: it holds the outline, not just something inside it. */
function blockOf(doc: CADDocument, part: Pick<DocPart, "outlineIds" | "blockIds">): GroupDef | null {
  for (const id of part.blockIds) {
    const g = doc.groups.find((x) => x.id === id);
    if (!g) continue;
    const members = new Set(blockSubtreeEntityIds(doc, g));
    if (part.outlineIds.every((e) => members.has(e))) return g;
  }
  return null;
}

/** What Make Block calls a block nobody named (model/blockLibrary.ts). */
const UNNAMED_BLOCK = "Block";

function nameOf(
  doc: CADDocument,
  part: DocPart,
  byId: ReadonlyMap<EntityId, Entity>,
  say?: PartNamer,
): string | null {
  const block = blockOf(doc, part);
  if (block?.name && block.name !== UNNAMED_BLOCK) return block.name;
  const outline = part.outlineIds.map((id) => byId.get(id)).filter((e): e is Entity => !!e);
  const given = commonName(outline);
  if (given) return given;
  // A file from before parts had names: its generator still knows which is which.
  for (const e of outline) {
    const name = generatedPartName(doc, e.id, say);
    if (name) return name;
  }
  return null;
}

/** What makes two unnamed parts the same one, besides their size. */
function cutOuts(part: DocPart): { count: number; area: number } {
  const holes = part.shape.holes.map((h) => Math.abs(signedArea(h)));
  return {
    count: part.entityIds.length - part.outlineIds.length,
    area: Math.abs(signedArea(part.shape.outer)) - holes.reduce((a, b) => a + b, 0),
  };
}

/**
 * The drawing's parts, the same ones together, in the order they were drawn.
 * `say` puts a generator's own names in the reader's language.
 */
export function listParts(doc: CADDocument, say?: PartNamer): PartRow[] {
  const scan = scanParts(doc);
  if (scan.parts.length === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const order = new Map(doc.entities.map((e, i) => [e.id, i] as const));
  const first = (p: DocPart) => Math.min(...p.outlineIds.map((id) => order.get(id) ?? Infinity));
  const parts = scan.parts
    .map((p) => ({ p, at: first(p) }))
    .sort((a, b) => a.at - b.at)
    .map(({ p }) => p);

  const rows: (PartRow & { inside: ReturnType<typeof cutOuts> })[] = [];
  let unnamed = 0;
  for (const part of parts) {
    const [length, width] = boardSize(part, byId);
    const name = nameOf(doc, part, byId, say);
    const inside = cutOuts(part);
    const info: PartInfo = {
      entityIds: part.entityIds,
      outlineIds: part.outlineIds,
      name,
      length,
      width,
    };
    const row = rows.find(
      (r) =>
        r.name === name &&
        Math.abs(r.length - length) < SIZE_TOL &&
        Math.abs(r.width - width) < SIZE_TOL &&
        // A name says they are the same part. Without one, the shapes have to.
        (name !== null ||
          (r.inside.count === inside.count &&
            Math.abs(r.inside.area - inside.area) < Math.max(length * SIZE_TOL, 0.1))),
    );
    if (row) row.parts.push(info);
    else {
      const number = name === null ? ++unnamed : 0;
      rows.push({ key: part.outlineIds[0], name, number, length, width, parts: [info], inside });
    }
  }
  return rows.map(({ inside: _, ...row }) => row);
}

/**
 * Give parts a name, or take it away with an empty one. Mutates `doc`; the
 * caller owns history and the change event.
 */
export function nameParts(
  doc: CADDocument,
  parts: readonly Pick<PartInfo, "outlineIds" | "name">[],
  name: string,
): void {
  const next = name.trim() || undefined;
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const blocks = doc.groups.filter((g) => g.rigid && !g.parentGroupId).map((g) => g.id);
  for (const part of parts) {
    const block = blockOf(doc, { outlineIds: part.outlineIds, blockIds: blocks });
    if (block) {
      if (block.definitionId) renameBlockDefinition(doc, block.definitionId, next ?? "");
      else block.name = next ?? UNNAMED_BLOCK;
      continue;
    }
    const outline = part.outlineIds.map((id) => byId.get(id)).filter((e): e is Entity => !!e);
    const was = commonName(outline);
    // A line someone labelled for itself keeps its label, if the rest are
    // enough to carry the part's name.
    for (const e of outline) if (!e.name || e.name === was) e.name = next;
    if (next && commonName(outline) !== next) for (const e of outline) e.name = next;
  }
}
