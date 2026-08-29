/**
 * What a relief op's image BYTES mean — the one place that decides it.
 *
 * Four consumers rasterise a relief: `reliefImage` and `reliefRoughImage` post the
 * G-code, `rasRelief` and `rasReliefRough` simulate it for the 3-D preview. Each
 * of them built its own `rasterField` parameter block, so one fact — how this
 * image converts to depth — was already written out four times before STL added
 * anything to it. That is this project's standing defect class, and the relief
 * path states the consequence in its own doc comment:
 *
 * > "The op's depth / gamma / invert / flip should MATCH the finish op or the left
 * > allowance won't be uniform; they're exposed on both ops for that reason."
 *
 * So the parameters are resolved HERE, from the entity and the op, and the four
 * consumers ask rather than restate. A rough pass and its finish pass cannot
 * disagree about the encoding, because neither of them owns it.
 *
 * ## A height map is not a photograph
 *
 * Every tone control in the raster path exists to make a picture read well, and
 * each is a geometry error on bytes that are already lengths:
 *
 * - **`gamma`** bends the depth curve. A dome becomes a different dome, silently.
 * - **`whiteThreshold`** defaults to 0.96, blanking bytes ≥ ~245 so a photo's
 *   background isn't scorched. On a height map it FLATTENS THE TOP 4% OF THE
 *   MODEL'S HEIGHT RANGE — 1 mm off a 25 mm model, with no error anywhere.
 * - **`tone: "linear"`** converts out of sRGB for halftone AREA COVERAGE. A
 *   height byte is a length; linear light is meaningless on it.
 * - **halftoning** reinterprets the field as a V-groove screen, and (via
 *   {@link isHalftone}) also switches off the tool-footprint gouge correction the
 *   model needs most.
 * - **`levelStep`** quantises the cut level so equal-tone neighbours coalesce
 *   into one Z move. Its `1/255` default is one byte of a photo — a quantum
 *   sized in BYTES, imposed on a LENGTH. See {@link heightfieldLevelStep}.
 *
 * The last one is enforced by handing every consumer the op AS IT APPLIES to this
 * image, with `halftone` cleared. `reliefSpacing` and `toolContactField` then see
 * the truth through the predicate they already use, and neither needed changing.
 */

import { heightfieldMeta, type HeightfieldMeta } from "../core/imageManager";
import type { RasterImageEntity } from "../model/entities";
import { DEFAULT_LEVEL_STEP, type RasterFieldParams } from "./rasterEngrave";
import { cuspHeight } from "./scallop";
import type { CAMOperation } from "./types";

/**
 * The white threshold for a height map: above 1, so nothing is ever blanked.
 *
 * `rasterField` blanks a dot when `value >= whiteThreshold`, and values are
 * 0..1 — so any figure over 1 disables the test outright. It must be disabled
 * rather than merely raised, because the top of a model is exactly the byte 255
 * that the photo default throws away.
 */
export const HEIGHTFIELD_WHITE_THRESHOLD = 1.01;

/**
 * Can this bit carve a relief at all?
 *
 * Asked in two places — the emitter skips the image, and the 3-D preview skips
 * the stamp — and they have to give the same answer or the preview shows a carve
 * the program refuses to cut. They were two hand-written lists agreeing by
 * inspection, which is this project's standing defect class; they now read the
 * one predicate.
 *
 * A flat end mill depends on the STEEP PASS, and this used to refuse it outright.
 * Both halves are measured on a 20 mm box by `scripts/vertical-wall-probe.ts`, and
 * GUARDED by `test/reliefSteepWall.test.ts` — the table below was prose citing a
 * script, and the script was wrong twice before anyone noticed:
 *
 * | tool      | steep pass | wall moves | Z levels on the wall |
 * |-----------|-----------|------------|----------------------|
 * | ball-nose | off       |          0 |                    0 |
 * | ball-nose | ON        |     10,019 |                   43 |
 * | end-mill  | off       |          0 |                    0 |
 * | end-mill  | ON        |     10,019 |                   43 |
 *
 * On the raster alone a flat tool has no flank to follow a curve with, the
 * dilation erodes the field until the high ground is never reached, and the
 * program travels the FLOOR across the part — 416 moves, not one above the
 * ground. That is the failure the old blanket refusal was accidentally
 * preventing, and it is real.
 *
 * With the steep pass on, the wall is finished by constant-Z contours, which is
 * a profile cut — exactly where a flat tool belongs. It then cuts the square
 * corner a ball-nose cannot: a hemisphere cannot reach an inside corner tighter
 * than its own radius, so a ball-nose leaves a fillet of that radius at the foot
 * of every wall however fine the sampling (⌀3 measured: the path is correct, the
 * centre holds 1.55 mm clear against a 1.50 mm radius, and the corner is still
 * 1.5 mm round).
 *
 * So the condition is the pass, not the bit. Refusing it outright made the
 * decision for the user in the one case where the flat tool is the right answer.
 */
export function reliefToolSupported(
  op: Pick<CAMOperation, "toolType" | "reliefSteepPass">,
): boolean {
  const t = op.toolType;
  if (t === "ball-nose" || t === "v-bit" || t === "tapered-ball-nose") return true;
  // The steep contours are what make a flat tool work; without them it is the
  // floor-traversing program above.
  if (t === "end-mill") return op.reliefSteepPass === true;
  return false; // a drill has no side cutting edge, so there is no relief at all
}

/**
 * The level quantum for a height map, in level units (0..1), or `undefined` to
 * leave `rasterField`'s default standing.
 *
 * `rasterField` rounds every level to `levelStep` so equal-Z neighbours coalesce
 * into one move. On a PHOTO the `1/255` default is exactly right: the source has
 * 256 tones, so the ladder costs nothing the bytes had not already cost. On a
 * height map it is the same category error as `gamma` and `whiteThreshold`
 * above — the physical step it imposes is `levelStep × |op.depth|`, i.e. **98 µm
 * on a 25 mm model**, some twenty times the cusp the pass is being tuned to hold.
 *
 * Measured by `scripts/relief-depth-precision.ts` against the same field carrying
 * exact float heights (a double-precision replay of the shipped z-buffer, checked
 * byte-for-byte against `hf.gray` on 10⁶ cells). On a 25 mm dome at a 0.25 mm
 * stepover the shipped path lands **74 µm RMS / 177 µm max** from that ceiling,
 * and this ladder — not the 8-bit store — is ~86% of it. The gouge dilation
 * roughly DOUBLES the gap rather than averaging it away, because it is a min over
 * the tool footprint: a selection, so quantisation noise is picked up rather than
 * cancelled.
 *
 * The quantum is therefore set to the CUSP the pass already leaves — the surface
 * tolerance the user accepted when they chose this stepover. Derived from the
 * tool and the spacing rather than picked, so it is right on both axes at once: a
 * 3 mm relief does not buy moves it cannot use, and a 100 mm model is not starved.
 * Never coarser than the shipped default, so no existing relief gets a rougher
 * ladder than it has today.
 *
 * Costs 1.06–1.57× the Z moves in that measurement and leaves 2.7–12.9 µm RMS
 * standing. That residual is exactly what widening the 8-bit store to 16-bit
 * would buy, and it is below what any spindle holds — which is why there is no
 * second depth channel in the format.
 */
export function heightfieldLevelStep(
  op: CAMOperation,
  lineIntervalMM: number,
): number | undefined {
  const depth = Math.abs(op.depth);
  if (!(depth > 0)) return undefined;
  const cusp = cuspHeight(op, lineIntervalMM);
  // Infinity means the passes never touch (spacing wider than the tool), so there
  // is no cusp to size against and the default ladder stands.
  if (!Number.isFinite(cusp) || !(cusp > 0)) return undefined;
  return Math.min(DEFAULT_LEVEL_STEP, cusp / depth);
}

/** How an image's bytes become cut depth, resolved once per (entity, op). */
export interface ReliefEncoding {
  /**
   * The op as it actually applies to this image. Pass THIS to `reliefSpacing`
   * and `toolContactField` — on a height map its `halftone` flag is cleared.
   */
  op: CAMOperation;
  /** Non-null when the bytes are heights rather than tones. */
  heightfield: HeightfieldMeta | null;
  /**
   * `rasterField` parameters at the given row/dot pitch. `tone` is what the
   * caller's spacing resolver chose; a height map overrides it back to
   * `"encoded"`, along with gamma and the white threshold.
   */
  field(
    lineIntervalMM: number,
    dotPitchMM?: number,
    tone?: "encoded" | "linear",
  ): RasterFieldParams;
}

/** Resolve how this entity's image converts to depth under this op. */
export function reliefEncodingFor(ent: RasterImageEntity, op: CAMOperation): ReliefEncoding {
  const heightfield = heightfieldMeta(ent.imageId);
  // Clearing the flag rather than special-casing downstream: `isHalftone` is the
  // predicate both `reliefSpacing` and `toolContactField` screen on, so an op
  // that says it isn't halftoning is treated as not halftoning by every one of
  // them — including the gouge correction, which a height map must keep.
  const resolved = heightfield && op.halftone ? { ...op, halftone: false } : op;

  return {
    op: resolved,
    heightfield,
    field(lineIntervalMM, dotPitchMM, tone) {
      const params: RasterFieldParams = {
        widthMM: ent.widthMM,
        heightMM: ent.heightMM,
        lineIntervalMM,
        dotPitchMM,
        tone,
        whiteThreshold: resolved.reliefWhiteThreshold,
        invert: resolved.rasterInvert,
        gamma: resolved.reliefGamma,
        flipX: ent.flipX,
        flipY: ent.flipY,
      };
      if (!heightfield) return params;
      return {
        ...params,
        gamma: 1,
        tone: "encoded",
        whiteThreshold: HEIGHTFIELD_WHITE_THRESHOLD,
        levelStep: heightfieldLevelStep(resolved, lineIntervalMM),
      };
    },
  };
}
