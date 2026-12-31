/**
 * Ruida DSP (.rd) bytecode encoder.
 *
 * Grounded in verified protocol specifications from meerk40t/ruida/rdjob.py and kkaempf/ruida.
 * Generates binary bytecode for Ruida RDC6442G/S, RDC6445G, RDC6332M controllers.
 */

import { addAll } from "../../postprocessors/base";
import type { CADDocument } from "../../../model/document";
import { resolveOrigin, stockFootprint } from "../../../model/document";
import type { CAMOperation } from "../../types";
import { DEFAULTS, resolveOpLaser } from "../../types";
import { expandOpPatternTargets } from "../../patternExpand";
import { checkPatternExport, orderPatternOps } from "../../patternPlan";
import type { Vec2 } from "../../../core/vec2";
import {
  type LaserPrim,
  circlePolyline,
  arcPolyline,
  laserOpItems,
} from "../../laser/laserGeometry";
import { xfPoint } from "../../rasterEngrave";
import { scrambleRuida } from "./ruidaScramble";

export interface RuidaEncoderOptions {
  magicByte?: number;
  homingCorner?: "top-right" | "top-left" | "bottom-left";
  cornerPowerRatio?: number;
  bed?: { width: number; height: number };
}

export function encode14(v: number): number[] {
  const n = Math.max(0, Math.min(16383, Math.round(v)));
  return [(n >> 7) & 0x7f, n & 0x7f];
}

export function encode32(v: number): number[] {
  const n = Math.max(0, Math.round(v));
  return [
    (n >> 28) & 0x7f,
    (n >> 21) & 0x7f,
    (n >> 14) & 0x7f,
    (n >> 7) & 0x7f,
    n & 0x7f,
  ];
}

/** Encode an absolute coordinate in micrometers (0.001 mm) into 5 bytes base-127. */
export function encodeCoord(um: number): number[] {
  return encode32(um);
}

/** Encode a feedrate (in mm/min) into steps/second (µm/sec) as 0xC9 02 <5-byte>. */
export function encodeSpeedCmd(speedMmPerMin: number): number[] {
  const umPerSec = Math.round((Math.max(1, speedMmPerMin) * 1000) / 60);
  return [0xc9, 0x02, ...encode32(umPerSec)];
}

/** Encode laser power (0–100%) into Ruida Min/Max power commands (0xC6 01 / 0xC6 02). */
export function encodePowerCmds(maxPercent: number, cornerRatio = 0.8): number[] {
  const maxP = Math.max(0, Math.min(100, maxPercent));
  const minP = Math.max(0, Math.min(100, maxP * cornerRatio));
  const maxRaw = (maxP * 16383) / 100;
  const minRaw = (minP * 16383) / 100;
  return [
    0xc6, 0x01, ...encode14(minRaw),
    0xc6, 0x02, ...encode14(maxRaw),
  ];
}

/** Rapid travel move (0x88 Move Absolute, beam off). */
export function encodeMoveAbs(xUm: number, yUm: number): number[] {
  return [0x88, ...encodeCoord(xUm), ...encodeCoord(yUm)];
}

/** Vector cutting move (0xA8 Cut Absolute, beam on). */
export function encodeCutAbs(xUm: number, yUm: number): number[] {
  return [0xa8, ...encodeCoord(xUm), ...encodeCoord(yUm)];
}

/** Air assist solenoid command (0xCA 01 13 on / 12 off). */
export function encodeAirCmd(on: boolean): number[] {
  return [0xca, 0x01, on ? 0x13 : 0x12];
}

/**
 * Transform a point in world mm into machine coordinates (micrometers)
 * based on the machine homing corner and bed envelope.
 */
export function toMachineCoords(
  pt: Vec2,
  ox: number,
  oy: number,
  bedW: number,
  bedH: number,
  corner: "top-right" | "top-left" | "bottom-left" = "top-right",
): { xUm: number; yUm: number } {
  // Relative to WCS origin
  const rx = pt.x - ox;
  const ry = pt.y - oy;

  let mxMm: number;
  let myMm: number;

  if (corner === "bottom-left") {
    mxMm = Math.max(0, rx);
    myMm = Math.max(0, ry);
  } else if (corner === "top-left") {
    mxMm = Math.max(0, rx);
    myMm = Math.max(0, bedH - ry);
  } else {
    // "top-right" (Standard Chinese CO2 laser homing corner)
    mxMm = Math.max(0, bedW - rx);
    myMm = Math.max(0, bedH - ry);
  }

  return {
    xUm: Math.round(mxMm * 1000),
    yUm: Math.round(myMm * 1000),
  };
}

/**
 * Emit bytecode for one cut primitive.
 */
function emitPrimBytes(
  prim: LaserPrim,
  toMach: (pt: Vec2) => { xUm: number; yUm: number },
): number[] {
  const bytes: number[] = [];

  switch (prim.kind) {
    case "poly": {
      if (prim.pts.length < 2) return [];
      const s = toMach(prim.pts[0]);
      bytes.push(...encodeMoveAbs(s.xUm, s.yUm));
      for (let i = 1; i < prim.pts.length; i++) {
        const p = toMach(prim.pts[i]);
        bytes.push(...encodeCutAbs(p.xUm, p.yUm));
      }
      if (prim.closed && prim.pts.length > 2) {
        bytes.push(...encodeCutAbs(s.xUm, s.yUm));
      }
      break;
    }
    case "circle": {
      const sampled = circlePolyline(prim.cx, prim.cy, prim.r);
      if (sampled.length < 2) return [];
      const s = toMach(sampled[0]);
      bytes.push(...encodeMoveAbs(s.xUm, s.yUm));
      for (let i = 1; i < sampled.length; i++) {
        const p = toMach(sampled[i]);
        bytes.push(...encodeCutAbs(p.xUm, p.yUm));
      }
      bytes.push(...encodeCutAbs(s.xUm, s.yUm));
      break;
    }
    case "arc": {
      const sampled = arcPolyline(prim.arc);
      if (sampled.length < 2) return [];
      const s = toMach(sampled[0]);
      bytes.push(...encodeMoveAbs(s.xUm, s.yUm));
      for (let i = 1; i < sampled.length; i++) {
        const p = toMach(sampled[i]);
        bytes.push(...encodeCutAbs(p.xUm, p.yUm));
      }
      break;
    }
    case "fill": {
      for (const [a, b] of prim.segs) {
        const ma = toMach(a);
        const mb = toMach(b);
        bytes.push(...encodeMoveAbs(ma.xUm, ma.yUm));
        bytes.push(...encodeCutAbs(mb.xUm, mb.yUm));
      }
      break;
    }
    case "raster": {
      for (let ri = 0; ri < prim.rows.length; ri++) {
        const row = prim.rows[ri];
        const ltr = ri % 2 === 0;
        const runs = ltr ? row.runs : [...row.runs].reverse();
        for (const run of runs) {
          const aX = ltr ? run.x0 : run.x1;
          const bX = ltr ? run.x1 : run.x0;
          const pa = xfPoint(prim.xf, aX, row.y);
          const pb = xfPoint(prim.xf, bX, row.y);
          const ma = toMach(pa);
          const mb = toMach(pb);
          bytes.push(...encodeMoveAbs(ma.xUm, ma.yUm));
          bytes.push(...encodeCutAbs(mb.xUm, mb.yUm));
        }
      }
      break;
    }
  }

  return bytes;
}

/**
 * Encode a RapidCAM CADDocument and operations into a Ruida (.rd) binary file.
 */
export function encodeRuidaProgram(
  doc: CADDocument,
  rawOps: CAMOperation[],
  opts: RuidaEncoderOptions = {},
): Uint8Array {
  const magic = opts.magicByte ?? 0x88;
  const corner = opts.homingCorner ?? "top-right";
  const cornerRatio = opts.cornerPowerRatio ?? 0.8;
  const foot = stockFootprint(doc);
  const bedW = opts.bed?.width ?? Math.max(100, foot.width);
  const bedH = opts.bed?.height ?? Math.max(100, foot.height);
  const { ox, oy } = resolveOrigin(doc);

  const toMach = (pt: Vec2) => toMachineCoords(pt, ox, oy, bedW, bedH, corner);

  checkPatternExport(rawOps, doc);
  const ops = orderPatternOps(rawOps.map((op) =>
    expandOpPatternTargets(resolveOpLaser(op, doc.layers, doc.entities), doc),
  ), doc);

  const rawBytes: number[] = [];

  // Job header: Set absolute mode
  rawBytes.push(0xe6, 0x01);

  // Bounding box (Process Top-Left & Bottom-Right)
  const pMin = toMach({ x: 0, y: 0 });
  const pMax = toMach({ x: foot.width, y: foot.height });
  const minX = Math.min(pMin.xUm, pMax.xUm);
  const maxX = Math.max(pMin.xUm, pMax.xUm);
  const minY = Math.min(pMin.yUm, pMax.yUm);
  const maxY = Math.max(pMin.yUm, pMax.yUm);

  rawBytes.push(0xe7, 0x03, ...encodeCoord(minX), ...encodeCoord(minY));
  rawBytes.push(0xe7, 0x07, ...encodeCoord(maxX), ...encodeCoord(maxY));

  let airActive = false;

  for (const op of ops) {
    const items = laserOpItems(op, doc, { kerfCompensated: true });
    if (!items.some((it) => it.kind !== "note")) continue;

    // Set speed
    rawBytes.push(...encodeSpeedCmd(op.feedrate));

    // Set min & max power
    const pwr = op.laserPower ?? DEFAULTS.laserPower;
    rawBytes.push(...encodePowerCmds(pwr, cornerRatio));

    // Air assist
    const wantAir = !!op.airAssist;
    if (wantAir !== airActive) {
      rawBytes.push(...encodeAirCmd(wantAir));
      airActive = wantAir;
    }

    const passes = Math.max(1, Math.round(op.laserPasses ?? DEFAULTS.laserPasses));
    for (let pass = 0; pass < passes; pass++) {
      for (const it of items) {
        if (it.kind === "note") continue;
        addAll(rawBytes, emitPrimBytes(it, toMach));
      }
    }
  }

  if (airActive) {
    rawBytes.push(...encodeAirCmd(false));
  }

  // End of file
  rawBytes.push(0xd7);

  // Apply Ruida scrambling cipher
  const unencrypted = new Uint8Array(rawBytes);
  return scrambleRuida(unencrypted, magic);
}
