/**
 * Laser / fixed-Z "cutting head" post-processors. Each controller family lives in
 * its own file in this folder and is a small, self-contained {@link LaserPost}
 * value — add or edit one without touching the generator (lasergcode.ts), which
 * drives heads only through this interface.
 *
 * What differs between heads, and nothing else:
 *   - the beam on/off commands (GRBL `M4` dynamic vs `M3` constant, etc.),
 *   - how a 0–100 % power maps to an `S` word (0–1000, 0–255, or a 0–1 fraction),
 *   - whether power is set once (modal) or rides on every cut move (`inlinePower`,
 *     e.g. Smoothieware),
 *   - the program-start setup/comment lines.
 *
 * The XY motion itself (G0 travels, G1/G2/G3 cuts) is identical across heads and
 * lives in the generator. `pierce()` is the hook a future waterjet/plasma head
 * would implement (a `G4` dwell before each cut); lasers pierce instantly and
 * leave it undefined.
 */
import type { CADDocument } from "../../model/document";
import type { CAMOperation } from "../types";

export type LaserPostFormat = "gcode" | "binary";

export interface BaseLaserPost {
  /** Stable id stored in the document (as `postProcessor`) and used for lookup. */
  readonly id: string;
  /** Human label for the machine-settings dropdown. */
  readonly name: string;
  /** Post output format ("gcode" text or "binary" bytecode). Defaults to "gcode". */
  readonly format?: LaserPostFormat;
  /** Whether closed profiles should be kerf-compensated (true for every beam/jet). */
  readonly kerfCompensated: boolean;
  /** Whether this post-processor is experimental (triggers safety confirmation in UI). */
  readonly isExperimental?: boolean;
}

export interface LaserGCodePost extends BaseLaserPost {
  readonly format?: "gcode";
  /**
   * When true, power rides on each cutting move as an inline `S` word (Smoothie);
   * when false, {@link beamOn} sets it modally and cut moves carry no `S`.
   */
  readonly inlinePower: boolean;
  /**
   * True where M3 keeps the beam lit through a G0, so the program has to switch it off for
   * every travel move and on again for the cut. GRBL's laser mode does that by itself.
   */
  readonly litInTravel?: boolean;
  /** Setup/comment lines emitted once after the G21/G90/G17 block. */
  programStart(): string[];
  /**
   * Format an op's 0–100 % power as this controller's `S` value, e.g. `"800"`,
   * `"204"`, or `"0.8"`. `maxOverride` lets a machine's actual max (GRBL `$30`,
   * Marlin `LASER_POWER`) win for numeric scales; fractional heads ignore it.
   */
  formatPower(percent: number, maxOverride?: number): string;
  /** Beam-enable lines at the start of an operation (modal heads set M3/M4 S here). */
  beamOn(power: string): string[];
  /** Beam-disable lines (operation end / program end). */
  beamOff(): string[];
  /**
   * Air-assist on/off, emitted around operations that request it. Optional —
   * the generator falls back to {@link AIR_ON_DEFAULT}/{@link AIR_OFF_DEFAULT}
   * (`M8`/`M9`). Override in a controller's file if it drives air from a
   * different output.
   */
  airOn?(): string[];
  airOff?(): string[];
  /**
   * The last line of the program. Optional: the generator writes `M30` when
   * undefined. Smoothieware overrides it, since its `M30` deletes an SD file
   * unless grbl_mode is on.
   */
  programEnd?(): string;
  /** Optional pierce step before a cut (waterjet/plasma); unused by lasers. */
  pierce?(): string[];
}

export interface LaserBinaryPost extends BaseLaserPost {
  readonly format: "binary";
  /** File extension without leading dot, e.g. "rd". */
  readonly extension: string;
  /** MIME type for file download, e.g. "application/octet-stream". */
  readonly mimeType: string;
  /** Encode CAD document and operations into native controller bytecode. */
  encode(doc: CADDocument, ops: CAMOperation[], opts?: Record<string, unknown>): Uint8Array;
}

export type LaserPost = LaserGCodePost | LaserBinaryPost;

/** Type guard checking whether a post-processor produces binary bytecode. */
export function isBinaryLaserPost(p: LaserPost): p is LaserBinaryPost {
  return p.format === "binary";
}


/** Default air-assist commands (a relay on the flood output) when a post doesn't override. */
export const AIR_ON_DEFAULT = ["M8 ; air assist on"];
export const AIR_OFF_DEFAULT = ["M9 ; air assist off"];

/** Clamp a percentage into 0–100. */
export function clampPercent(p: number): number {
  return Math.max(0, Math.min(100, p));
}

/** Scale a 0–100 % power to an integer `S` against a numeric max (e.g. 1000, 255). */
export function scaledPower(percent: number, max: number): string {
  return String(Math.round((clampPercent(percent) / 100) * max));
}

/** Scale a 0–100 % power to a 0–1 fraction with up to 3 dp, trailing zeros trimmed. */
export function fractionalPower(percent: number): string {
  const f = clampPercent(percent) / 100;
  return f.toFixed(3).replace(/\.?0+$/, "") || "0";
}
