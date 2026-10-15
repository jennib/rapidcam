/**
 * Geometric pre-flight checker for laser toolpaths.
 *
 * Runs checks directly on high-level toolpaths and geometry, without
 * needing to parse G-code text. This enables pre-flight checking for both
 * G-code and binary post-processors (e.g. Ruida).
 */

import type { CADDocument } from "../../model/document";
import { resolveOrigin } from "../../model/document";
import type { CAMOperation } from "../types";
import type { LintFinding } from "../lint";
import type { Vec2 } from "../../core/vec2";
import { type LaserItem, laserOpItems, arcPolyline } from "./laserGeometry";
import { xfPoint } from "../rasterEngrave";

export interface LaserLintOptions {
  bed?: { width: number; height: number } | null;
}

function collectItemPoints(it: LaserItem): Vec2[] {
  if (it.kind === "poly") return it.pts;
  if (it.kind === "circle") {
    return [
      { x: it.cx - it.r, y: it.cy },
      { x: it.cx + it.r, y: it.cy },
      { x: it.cx, y: it.cy - it.r },
      { x: it.cx, y: it.cy + it.r },
    ];
  }
  if (it.kind === "arc") return arcPolyline(it.arc);
  if (it.kind === "fill") return it.segs.flat();
  if (it.kind === "raster") {
    const pts: Vec2[] = [];
    for (const row of it.rows) {
      for (const run of row.runs) {
        pts.push(xfPoint(it.xf, run.x0, row.y), xfPoint(it.xf, run.x1, row.y));
      }
    }
    return pts;
  }
  return [];
}

export function lintLaserJob(
  doc: CADDocument,
  ops: CAMOperation[],
  opts: LaserLintOptions = {},
): LintFinding[] {
  const findings: LintFinding[] = [];
  const bed = opts.bed;
  const { ox, oy } = resolveOrigin(doc);

  for (const op of ops) {
    // 1. Zero or negative feedrate
    if (op.feedrate <= 0) {
      findings.push({
        code: "laser-zero-feed",
        severity: "error",
        message: `Toolpath "${op.name}" has zero or negative feedrate (${op.feedrate} mm/min).`,
        params: { name: op.name, feedrate: op.feedrate },
        opId: op.id,
        entityIds: op.entityIds,
      });
    }

    // 2. 0% power on profile/score cuts
    if ((op.type === "profile" || op.type === "score") && (op.laserPower ?? 0) <= 0) {
      findings.push({
        code: "laser-zero-power",
        severity: "warning",
        message: `Toolpath "${op.name}" has 0% laser power set.`,
        params: { name: op.name },
        opId: op.id,
        entityIds: op.entityIds,
      });
    }

    // 3. Check for empty or unmachinable geometry
    const items = laserOpItems(op, doc, { kerfCompensated: true });
    if (!items.some((it) => it.kind !== "note")) {
      findings.push({
        code: "laser-empty-op",
        severity: "warning",
        message: `Toolpath "${op.name}" contains no machinable geometry.`,
        params: { name: op.name },
        opId: op.id,
        entityIds: op.entityIds,
      });
    }

    // 4. Bed boundary overtravel
    if (bed && bed.width > 0 && bed.height > 0) {
      let overtravel = false;
      for (const it of items) {
        const pts = collectItemPoints(it);
        for (const pt of pts) {
          const rx = pt.x - ox;
          const ry = pt.y - oy;
          if (rx < -0.01 || rx > bed.width + 0.01 || ry < -0.01 || ry > bed.height + 0.01) {
            overtravel = true;
            break;
          }
        }
        if (overtravel) break;
      }

      if (overtravel) {
        findings.push({
          code: "laser-bed-overtravel",
          severity: "error",
          message: `Toolpath "${op.name}" extends beyond the configured machine bed (${bed.width}×${bed.height} mm).`,
          params: { name: op.name, width: bed.width, height: bed.height },
          opId: op.id,
          entityIds: op.entityIds,
        });
      }
    }
  }

  return findings;
}
