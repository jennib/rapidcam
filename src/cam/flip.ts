/**
 * Flip — double-sided machining with registration.
 *
 * A two-sided part is drawn once, in the top view ("X-ray" model). Each op is
 * tagged with a `face` ("top" | "bottom"); the top ops are cut as drawn, then
 * the operator flips the stock and cuts the bottom ops from a program whose
 * geometry is mirrored about the flip axis — so a feature drawn at (x, y) lands
 * at the same physical spot on the reverse of the part.
 *
 * Registration: at the END of the top-side program (stock still clamped exactly
 * as it was machined) we bore dowel-pin holes through the stock into the
 * spoilboard. The flipped stock drops back onto those dowels, re-registered. For
 * the flip to align, the pin *set* must be invariant under the mirror — each pin
 * has a mirror-image partner, or sits on the flip-axis centreline (the default).
 *
 * Design note — we mirror at the ENTITY level (a cloned document run through the
 * normal generator), NOT at the coordinate formatter. The entity flip
 * ({@link ../core/transform.applyFlipH}/`applyFlipV`) already reverses arc sweeps
 * and polyline winding, so leads, tabs, dogbones, offsets and climb/conventional
 * all come out correct for the reverse side for free. A mirror injected at the
 * X()/Y() emitters would flip the coordinates but leave G2/G3 arc handedness
 * wrong. Mill-only.
 */

import { CADDocument, type FlipSettings, stockBox } from "../model/document";
import { CircleEntity, TextEntity } from "../model/entities";
import { applyFlipH, applyFlipV } from "../core/transform";
import { generateGCode, type GCodeOptions } from "./gcode";
import { computeSourceSnapshot } from "../model/patterns";
import { patternNeedsSync } from "../model/patternEngine";
import { toAsciiGcode } from "./postprocessors/base";
import { collectClosedLoops, pointInPolygon } from "./loops";
import { tabsStayOn } from "./tabs";
import { DEFAULTS, resolveOpTool, type CAMOperation } from "./types";

/** Positions on/near the flip axis are matched within this tolerance (mm). */
const SYM_TOL = 0.05;

/** A rectangle in work coordinates — position included, unlike `doc.canvas`. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The blank's rectangle in work coordinates.
 *
 * Re-exported from the model, where it now lives: it is a plain fact about the
 * document, and workholding needs the same one. Flip keeps naming it because
 * every flip calculation belongs to the MATERIAL, not the sheet — see the
 * definition for the coincidence that hid this for months.
 */
export { stockBox };

/** The face an op cuts, defaulting undefined → "top". */
export function opFace(op: CAMOperation): "top" | "bottom" {
  return op.face === "bottom" ? "bottom" : "top";
}

/** Whether the job is turned over to be cut from both faces. */
export function isTwoSided(doc: Pick<CADDocument, "flip" | "operations">): boolean {
  return !!doc.flip && doc.operations.some((op) => opFace(op) === "bottom");
}

/** Split ops into top/bottom sets, preserving document order within each. */
export function partitionOps(ops: CAMOperation[]): { top: CAMOperation[]; bottom: CAMOperation[] } {
  const top: CAMOperation[] = [];
  const bottom: CAMOperation[] = [];
  for (const op of ops) (opFace(op) === "bottom" ? bottom : top).push(op);
  return { top, bottom };
}

/**
 * Two registration pins on the flip-axis centreline, inset from the ends — the
 * simplest correct default (centreline points map to themselves under the
 * mirror). For "h" (mirror X) the centreline is vertical at x = W/2; for "v" it
 * is horizontal at y = H/2.
 */
export function defaultPins(
  stock: Box,
  axis: "h" | "v",
  inset?: number,
): { x: number; y: number }[] {
  if (axis === "h") {
    const cx = stock.x + stock.width / 2;
    const d = inset ?? Math.min(15, stock.height * 0.2);
    return [
      { x: cx, y: stock.y + d },
      { x: cx, y: stock.y + stock.height - d },
    ];
  }
  const cy = stock.y + stock.height / 2;
  const d = inset ?? Math.min(15, stock.width * 0.2);
  return [
    { x: stock.x + d, y: cy },
    { x: stock.x + stock.width - d, y: cy },
  ];
}

/** A sensible default flip setup for a document (pins on the centreline). */
export function defaultFlipSettings(doc: CADDocument): FlipSettings {
  const axis: "h" | "v" = "h";
  return {
    axis,
    registration: "pins",
    pinDiameter: 6,
    pinDepth: 4,
    pins: defaultPins(stockBox(doc), axis),
  };
}

/** Mirror a point about the flip axis of the given stock (position included). */
export function mirrorPoint(
  p: { x: number; y: number },
  axis: "h" | "v",
  stock: Box,
): { x: number; y: number } {
  return axis === "h"
    ? { x: 2 * stock.x + stock.width - p.x, y: p.y }
    : { x: p.x, y: 2 * stock.y + stock.height - p.y };
}

/**
 * Whether the pin set is invariant under the flip mirror — every pin has a
 * partner at its mirror image (a centreline pin is its own partner). Required
 * for the flipped stock's holes to land back on the same physical dowels.
 */
export function pinsSymmetric(
  pins: { x: number; y: number }[],
  axis: "h" | "v",
  stock: Box,
): boolean {
  for (const p of pins) {
    const m = mirrorPoint(p, axis, stock);
    if (!pins.some((q) => Math.hypot(q.x - m.x, q.y - m.y) <= SYM_TOL)) return false;
  }
  return true;
}

/** Deep-clone a document via its own snapshot/restore path. */
export function cloneDoc(doc: CADDocument): CADDocument {
  const c = new CADDocument({ ...doc.canvas }, doc.displayUnit);
  c.restore(doc.snapshot());
  return c;
}

/**
 * A clone of the document with all geometry mirrored about the flip axis — the
 * frame the bottom-side program is generated in. The WCS origin point stays
 * put; see {@link validateFlip}.
 */
export function mirrorDocForFlip(doc: CADDocument, axis: "h" | "v"): CADDocument {
  const c = cloneDoc(doc);
  // The blank's centreline, not the sheet's — see stockBox.
  const stock = stockBox(c);
  const center = axis === "h" ? stock.x + stock.width / 2 : stock.y + stock.height / 2;
  // Text is excluded from the editor-level flip: applyFlipH/V keep text
  // readable and only relocate its footprint (MIRRTEXT=0 convention), but the
  // reverse side needs a TRUE mirror image. The `mirror` flag makes
  // textToContours reflect the glyph outlines — position included — about the
  // axis, so the engrave reads correctly from the flipped face.
  const nonText = c.entities.filter((e) => !(e instanceof TextEntity));
  if (axis === "h") applyFlipH(nonText, center);
  else applyFlipV(nonText, center);
  for (const e of c.entities) {
    if (e instanceof TextEntity) e.mirror = { axis, c: center };
  }
  // A mirror swaps a rectangle's left and right edges and turns a polyline round, and a
  // finger joint is looked up by its edge. Until the joints are put back on, they are on
  // the edges the shapes had before: fingers cut into the plain side of the panel.
  c.syncJoints();
  // This output-only clone is already transformed as a whole. Carry valid
  // checksums into the new frame without blessing a stale source document.
  c.patterns.forEach((pat, i) => {
    if (pat.kind === "hex" || patternNeedsSync(doc, doc.patterns[i])) return;
    pat.sourceSnapshot = computeSourceSnapshot(c.entities, pat.sourceIds, pat.boundaryId);
    pat.copySnapshot = computeSourceSnapshot(c.entities, pat.instanceIds.flat());
  });
  return c;
}

/** What the program calls the toolpath that bores the pin holes. */
export const pinOpName = (flip: FlipSettings): string => `Registration pin holes ⌀${flip.pinDiameter}mm`;

/** A pin hole this much off the pin's size is still the pin's size (mm). */
const PIN_FIT = 0.05;

/**
 * Whether this toolpath's tool makes a pin hole the size of the pin: a flat end mill no
 * wider than it, which bores it out, or a twist drill of that size. A drill only goes
 * straight down, so a narrower one cannot open the hole up.
 */
function boresPin(tool: CAMOperation, pinDiameter: number): boolean {
  const type = tool.toolType ?? "end-mill";
  if (type === "drill") return Math.abs(tool.diameter - pinDiameter) <= PIN_FIT;
  return type === "end-mill" && tool.diameter <= pinDiameter + PIN_FIT;
}

/**
 * The top-side toolpath whose tool bores the pin holes: the last one, so that nothing has
 * to be changed for them, unless its tool cannot do it and an earlier one's can. When none
 * can it is the last all the same, and {@link validateFlip} says what is wrong with it.
 */
function pinTool(top: CAMOperation[], doc: CADDocument, pinDiameter: number): CAMOperation | undefined {
  const tools = top.map((op) => resolveOpTool(op, doc.tools));
  for (let i = tools.length - 1; i >= 0; i--) if (boresPin(tools[i], pinDiameter)) return tools[i];
  return tools[tools.length - 1];
}

/**
 * Build the registration pin geometry + a synthetic op that bores it, sized from
 * a prototype op (see {@link pinTool}). Bores to `pinDiameter` when it exceeds an
 * end mill (helical pocket), else drills a tool-diameter hole. Depth reaches `pinDepth` into the spoilboard past the
 * stock bottom.
 */
function pinBore(
  doc: CADDocument,
  flip: FlipSettings,
  proto: CAMOperation | undefined,
): { circles: CircleEntity[]; op: CAMOperation } {
  const diameter = proto?.diameter ?? DEFAULTS.diameter;
  const toolNumber = proto?.toolNumber ?? DEFAULTS.toolNumber;
  const feedrate = proto?.feedrate ?? DEFAULTS.feedrate;
  const plungeRate = proto?.plungeRate ?? DEFAULTS.plungeRate;
  const spindleSpeed = proto?.spindleSpeed ?? DEFAULTS.spindleSpeed;
  const safeZ = proto?.safeZ ?? DEFAULTS.safeZ;
  const stepdown = proto?.stepdown ?? DEFAULTS.stepdown;

  const r = flip.pinDiameter / 2;
  // The same ids every time: this is only ever in a copy made for one side, and two copies
  // of the same side have to be recognised as the same job (ui/cutsView.ts).
  const circles = flip.pins.map(
    (p, i) => new CircleEntity({ x: p.x, y: p.y }, r, `flippin-${i + 1}`),
  );
  // A pin wider than the tool is bored out (helical pocket-on-circle); a pin at
  // ~tool diameter is a straight drilled hole.
  const twistDrill = proto?.toolType === "drill";
  const helical = !twistDrill && flip.pinDiameter > diameter + 0.2;
  const depth = -(doc.stockThickness + flip.pinDepth);

  const op: CAMOperation = {
    id: "cam-flippins",
    name: pinOpName(flip),
    type: helical ? "pocket" : "drill",
    entityIds: circles.map((c) => c.id),
    side: "inside",
    // The tool as it is: a twist drill goes straight down. Any other that is not a flat
    // end mill has been warned about (validateFlip) and bores as if it were one.
    toolType: twistDrill ? "drill" : "end-mill",
    toolNumber,
    diameter,
    feedrate,
    plungeRate,
    spindleSpeed,
    safeZ,
    depth,
    stepdown,
    stepover: proto?.stepover ?? DEFAULTS.stepover,
    // Peck a straight-drilled hole so chips clear on the way through the stock.
    ...(helical ? {} : { peckDepth: Math.max(0.5, stepdown) }),
  };
  return { circles, op };
}

export interface FlipPrograms {
  /** Top-side program (cut as drawn), plus registration bores when enabled. */
  sideA: string;
  /** Bottom-side program (geometry mirrored about the flip axis), or "" if no bottom ops. */
  sideB: string;
  hasBottom: boolean;
  hasPins: boolean;
  /** Non-fatal advisories to surface before export (see {@link validateFlip}). */
  warnings: string[];
}

/** Comment banner prepended to a side's program with operator instructions. */
function sideBanner(side: "A" | "B", doc: CADDocument, flip: FlipSettings): string {
  const t = doc.stockThickness;
  const dir =
    flip.axis === "h"
      ? "left ↔ right (about the vertical centreline)"
      : "near ↔ far (about the horizontal centreline)";
  if (side === "A") {
    const pins =
      flip.registration === "pins" && flip.pins.length
        ? `; This program ends by boring ${flip.pins.length} registration pin hole${flip.pins.length > 1 ? "s" : ""} ` +
          `(⌀${flip.pinDiameter}mm, ${flip.pinDepth}mm into the spoilboard) — keep the stock clamped.\n`
        : "";
    return (
      `; === Double-sided job — SIDE A (top) ===\n` +
      `; Cut this side first with the stock as drawn.\n` +
      pins +
      `; Stock thickness ${t}mm must be accurate — the reverse side references it.\n`
    );
  }
  return (
    `; === Double-sided job — SIDE B (bottom) ===\n` +
    `; Flip the stock ${dir}` +
    (flip.registration === "pins" ? ` onto the registration pins` : ``) +
    `.\n` +
    `; Re-zero Z on the NEW top face; keep X/Y zero at the same machine position.\n` +
    `; Geometry is already mirrored to match the flipped stock.\n`
  );
}

/**
 * Non-fatal advisories for a flip setup — asymmetric pins, pins off the stock,
 * un-mirrorable text on the bottom, and a top-side through-cut that could free
 * the part before the flip. Returns human sentences; an empty array = all clear.
 */
/** Distance from a point to the nearest edge of a closed polygon. */
function distToPolygon(p: { x: number; y: number }, verts: { x: number; y: number }[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

/**
 * The name of the first Profile (outside) toolpath whose outline a pin hole falls inside, or whose
 * edge it breaks into (the hole's own radius counts). "The part" is whatever an outside profile cuts
 * around, from either face: with none there is no outline to compare against, so nothing is claimed.
 * The pins are symmetric about the flip axis and the bottom face's geometry is mirrored, so the
 * drawn coordinates are the right ones to compare on both sides.
 */
function pinInPart(
  doc: CADDocument,
  pins: { x: number; y: number }[],
  radius: number,
): string | null {
  const loops = collectClosedLoops(doc.entities);
  for (const op of doc.operations) {
    // A part is cut free by an outside profile or by one on the line.
    if (op.type !== "profile" || op.side === "inside") continue;
    const picked = new Set(op.entityIds);
    for (const loop of loops) {
      if (loop.ids.length === 0 || !loop.ids.every((id) => picked.has(id))) continue;
      for (const p of pins) {
        if (pointInPolygon(p, loop.verts) || distToPolygon(p, loop.verts) < radius) return op.name;
      }
    }
  }
  return null;
}

export function validateFlip(doc: CADDocument): string[] {
  const flip = doc.flip;
  if (!flip) return [];
  const out: string[] = [];
  const { top, bottom } = partitionOps(doc.operations);

  if (bottom.length === 0) {
    out.push(
      'No operations are assigned to the bottom face — nothing will be cut on side B. Set an op\'s face to "Bottom".',
    );
  }

  if (flip.registration === "pins") {
    if (flip.pins.length === 0) {
      out.push(
        "Registration is set to pins but none are placed — the flipped stock has nothing to align to.",
      );
    } else {
      const stock = stockBox(doc);
      if (!pinsSymmetric(flip.pins, flip.axis, stock)) {
        out.push(
          "Registration pins are not symmetric about the flip axis — after flipping, the holes won't line up on the dowels. Place pins on the centreline or in mirror-image pairs.",
        );
      }
      for (const p of flip.pins) {
        // Against the blank, which is what this message has always claimed to
        // check. A pin in the sheet's margin is in fresh air, or in a clamp.
        if (
          p.x < stock.x ||
          p.x > stock.x + stock.width ||
          p.y < stock.y ||
          p.y > stock.y + stock.height
        ) {
          out.push("A registration pin lies outside the stock — move it within the material.");
          break;
        }
      }

      // A pin hole is bored through the WHOLE stock, so one that falls inside the part is a hole in
      // the finished part. The defaults put the pins 15 mm in from the blank's edges, which is inside
      // any part with less than about 18 mm of blank around it, and nothing else notices.
      const partName = pinInPart(doc, flip.pins, flip.pinDiameter / 2);
      if (partName) {
        out.push(
          `A registration pin lies inside the part cut by "${partName}": pin holes are bored through the whole stock, so it would be a hole in the finished part. Move the pins into the waste (Pin inset from edge), or use a bigger blank.`,
        );
      }

      // The pins are bored with a top-side tool. Guard the ways that goes wrong.
      const proto = pinTool(top, doc, flip.pinDiameter);
      if (proto?.toolType === "drill" && !boresPin(proto, flip.pinDiameter)) {
        out.push(
          `The registration pins would be drilled with a ${proto.diameter}mm drill, which can only make a ${proto.diameter}mm hole, not one for a ${flip.pinDiameter}mm pin. Add a top toolpath with a flat end mill no wider than the pin, or use a pin the size of the drill.`,
        );
      } else if (proto) {
        if (
          proto.toolType === "v-bit" ||
          proto.toolType === "ball-nose" ||
          proto.toolType === "tapered-ball-nose" ||
          proto.toolType === "thread-mill"
        ) {
          out.push(
            `The registration pins would be bored with the last top-side tool — a ${proto.toolType}, which can't cut a clean straight hole. Use a flat end mill no wider than the pin for one of the top toolpaths, or bore the pins in a separate setup.`,
          );
        }
        if (flip.pinDiameter < proto.diameter - 0.05) {
          out.push(
            `Pin diameter (${flip.pinDiameter}mm) is smaller than the boring tool (${proto.diameter}mm), so the hole comes out tool-sized — too loose for the dowel. Use a pin at least the tool diameter, or a smaller boring tool.`,
          );
        }
      }
    }
  }

  // A top-side outside profile that cuts fully through frees the part before the
  // flip (and before the pins are bored).
  const frees = top.some(
    (op) =>
      op.type === "profile" &&
      op.side !== "inside" &&
      op.depth <= -doc.stockThickness + 1e-6 &&
      !tabsStayOn(op.tabs),
  );
  if (frees && bottom.length > 0) {
    out.push(
      "A top-side outside profile cuts through the full stock thickness and leaves no tabs on the part — the part comes loose before the flip. Add holding tabs (and leave them on), or move the cut-out to the bottom side.",
    );
  }

  return out;
}

/** The ops + (cloned/mirrored) document that define one machining side. */
export interface FlipSide {
  ops: CAMOperation[];
  doc: CADDocument;
}

/** Whether the flip setup bores registration pins (pins mode + at least one pin). */
export function flipUsesPins(doc: CADDocument): boolean {
  const flip = doc.flip ?? defaultFlipSettings(doc);
  return flip.registration === "pins" && flip.pins.length > 0;
}

/**
 * Build side A — a clone carrying the top ops (cut as drawn) plus the
 * registration pin bores appended at the end. Each build is a fresh document
 * clone, so callers that only need one side don't pay to build the other.
 */
export function buildSideA(doc: CADDocument): FlipSide {
  const flip = doc.flip ?? defaultFlipSettings(doc);
  const docA = cloneDoc(doc);
  const topA = docA.operations.filter((op) => opFace(op) !== "bottom");
  if (flipUsesPins(doc)) {
    const { circles, op } = pinBore(docA, flip, pinTool(topA, docA, flip.pinDiameter));
    for (const c of circles) docA.entities.push(c);
    return { ops: [...topA, op], doc: docA };
  }
  return { ops: topA, doc: docA };
}

/**
 * Build side B — a mirrored clone carrying the bottom ops, or `null` when there
 * are none. Only clones/mirrors when actually needed.
 */
export function buildSideB(doc: CADDocument): FlipSide | null {
  const flip = doc.flip ?? defaultFlipSettings(doc);
  if (partitionOps(doc.operations).bottom.length === 0) return null;
  const docB = mirrorDocForFlip(doc, flip.axis);
  return { ops: docB.operations.filter((op) => opFace(op) === "bottom"), doc: docB };
}

/**
 * Resolve a flip setup into both machining sides, as (ops, document) pairs — the
 * single source of truth shared by G-code export ({@link generateFlipPrograms})
 * and the 3D preview. Callers that need only one side should use
 * {@link buildSideA} / {@link buildSideB} directly to avoid cloning the other.
 */
export function flipSides(doc: CADDocument): {
  sideA: FlipSide;
  sideB: FlipSide | null;
  hasPins: boolean;
} {
  return { sideA: buildSideA(doc), sideB: buildSideB(doc), hasPins: flipUsesPins(doc) };
}

/**
 * Generate the top-side and (mirrored) bottom-side G-code programs for a
 * double-sided job. Requires `doc.flip` to be set; partitions ops by face,
 * appends registration bores to side A, and mirrors the document for side B.
 */
export function generateFlipPrograms(doc: CADDocument, opts: GCodeOptions = {}): FlipPrograms {
  const flip = doc.flip ?? defaultFlipSettings(doc);
  const warnings = validateFlip(doc);
  const { sideA, sideB, hasPins } = flipSides(doc);

  const a = toAsciiGcode(
    `${sideBanner("A", doc, flip)}\n${generateGCode(sideA.ops, sideA.doc, opts)}`,
  );
  // Side B is the MIRRORED document, and nothing says where the clamps stand once the
  // part has been turned over — they are bolted to the table, the geometry is not.
  // Mirroring their footprints with it would be a guess, so the clamp-clearance lift
  // (which would raise a retract over a footprint) is not offered for this side. The
  // pre-flight linter still reports a collision here as an error, as it always has.
  const b = sideB
    ? toAsciiGcode(
        `${sideBanner("B", doc, flip)}\n${generateGCode(sideB.ops, sideB.doc, { ...opts, clampCeiling: null })}`,
      )
    : "";

  return { sideA: a, sideB: b, hasBottom: sideB !== null, hasPins, warnings };
}
