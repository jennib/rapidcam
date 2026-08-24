/**
 * STL export — converts the 3D cut simulation / heightfield into a watertight binary STL mesh.
 *
 * Designed for 3D printer slicers (Bambu Studio, PrusaSlicer, OrcaSlicer, Cura)
 * and 3D CAD import. Supports:
 * - Part-only isolation: flood-fills from the stock perimeter to discard the outer waste frame
 *   and cuts through holding tabs for clean standalone part printing.
 * - Full workpiece export: retains the full stock blank, cut grooves, and holding tabs as simulated.
 * - Rotary wrapping: wraps cylinder jobs with closed circular end-caps.
 */

import { type HeightMap, rasterizeStock } from "../cam/stockRasterizer";
import type { CAMOperation } from "../cam/types";
import { defaultRotarySettings } from "../cam/klein";
import type { CADDocument } from "../model/document";

export interface StlExportOptions {
  /**
   * - "part_only": Strips outer waste frame and isolates inner solid part(s).
   * - "full_stock": Exports the complete stock blank including tabs and waste frame.
   */
  scope?: "part_only" | "full_stock";
  /**
   * If true, holding tabs are disabled during rasterization so profile cuts cleanly sever the part.
   * Defaults to true for "part_only", false for "full_stock".
   */
  cutoffTabs?: boolean;
  /** Custom rotary parameters (inferred from document if omitted). */
  rotary?: { diameter: number; wrapAxis: "x" | "y" } | null;
}

export interface StlExportResult {
  buffer: ArrayBuffer;
  triangleCount: number;
  warnings: string[];
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Binary STL constant offsets */
const HEADER_SIZE = 80;
const TRIANGLE_BYTE_SIZE = 50;
const AIR_THRESHOLD_MM = 0.05; // Depths within 0.05 mm of the bed are treated as through-cuts

/**
 * Export the document's simulated 3D model as a binary STL.
 */
export function exportSTL(
  doc: CADDocument,
  ops: CAMOperation[] = doc.operations,
  options: StlExportOptions = {},
): StlExportResult {
  const scope = options.scope ?? "part_only";
  const cutoffTabs = options.cutoffTabs ?? (scope === "part_only");
  const warnings: string[] = [];

  // Determine rotary configuration
  const rotary =
    options.rotary ??
    (doc.isRotary
      ? (() => {
          const s = doc.rotary ?? defaultRotarySettings(doc);
          const wrapX = s.wrapAxis === "x";
          const circ = wrapX ? doc.canvas.width : doc.canvas.height;
          const diameter =
            s.diameter > 0 && Math.abs(s.diameter * Math.PI - circ) < 1e-3
              ? s.diameter
              : circ / Math.PI;
          return { diameter, wrapAxis: s.wrapAxis };
        })()
      : null);

  // Prepare CAM operations for export (sever tabs if requested)
  const exportOps = ops.map((op) => {
    if (cutoffTabs && op.tabs?.enabled) {
      return {
        ...op,
        tabs: { ...op.tabs, enabled: false },
      };
    }
    return op;
  });

  // Rasterize the stock heightfield
  const hm = rasterizeStock(exportOps, doc);
  const { gridW, stockW } = hm;
  const cellMM = hm.cellMM ?? stockW / Math.max(1, gridW - 1);

  // Collect triangles
  const triangles: [Vec3, Vec3, Vec3][] = [];

  if (rotary) {
    triangulateRotary(hm, rotary, triangles);
  } else {
    triangulateFlat(hm, scope, cellMM, triangles);
  }

  if (triangles.length === 0) {
    warnings.push("No solid geometry generated for STL export.");
  }

  // Pack into binary STL buffer
  const buffer = writeBinarySTL(triangles);

  return {
    buffer,
    triangleCount: triangles.length,
    warnings,
  };
}

/**
 * Triangulate flat stock into a watertight solid.
 */
function triangulateFlat(
  hm: HeightMap,
  scope: "part_only" | "full_stock",
  cellMM: number,
  outTriangles: [Vec3, Vec3, Vec3][],
): void {
  const { gridW, gridH, stockW, stockH, data } = hm;
  const nCells = gridW * gridH;

  // Cell state flags: 0 = unvisited, 1 = outer waste/scrap, 2 = solid part, 3 = through-cut (air)
  const state = new Uint8Array(nCells);

  // Identify air cells
  for (let i = 0; i < nCells; i++) {
    if (data[i] <= AIR_THRESHOLD_MM) {
      state[i] = 3;
    }
  }

  let activeMask: (col: number, row: number) => boolean;

  if (scope === "part_only") {
    // Flood-fill from outer edges to identify waste frame
    const queue: number[] = [];

    const pushPerimeter = (c: number, r: number) => {
      const idx = r * gridW + c;
      if (state[idx] !== 3 && state[idx] !== 1) {
        state[idx] = 1;
        queue.push(idx);
      }
    };

    for (let c = 0; c < gridW; c++) {
      pushPerimeter(c, 0);
      pushPerimeter(c, gridH - 1);
    }
    for (let r = 0; r < gridH; r++) {
      pushPerimeter(0, r);
      pushPerimeter(gridW - 1, r);
    }

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const c = curr % gridW;
      const r = Math.floor(curr / gridW);

      // Check 4-connected neighbors
      if (c > 0) checkNeighbor(c - 1, r);
      if (c < gridW - 1) checkNeighbor(c + 1, r);
      if (r > 0) checkNeighbor(c, r - 1);
      if (r < gridH - 1) checkNeighbor(c, r + 1);
    }

    function checkNeighbor(nc: number, nr: number) {
      const nidx = nr * gridW + nc;
      if (state[nidx] === 0) {
        state[nidx] = 1; // Mark as outer waste
        queue.push(nidx);
      }
    }

    // Check if any solid part remains
    let partCells = 0;
    for (let i = 0; i < nCells; i++) {
      if (state[i] === 0) {
        state[i] = 2; // Isolated part solid
        partCells++;
      }
    }

    // If no through-cut isolated the part, fallback to keeping all non-air cells
    if (partCells === 0) {
      activeMask = (col, row) => state[row * gridW + col] !== 3;
    } else {
      activeMask = (col, row) => state[row * gridW + col] === 2;
    }
  } else {
    // Full stock mode: keep all cells
    activeMask = (_col, _row) => true;
  }

  // Helper coordinate getters (row 0 = Y 0 at canvas bottom, matching data array layout)
  const posX = (c: number) => c * cellMM - stockW * 0.5;
  const posY = (r: number) => r * cellMM - stockH * 0.5;
  const posZ = (c: number, r: number) => Math.max(0, data[r * gridW + c]);

  // Track quad activity for side skirt construction
  const quadW = gridW - 1;
  const quadH = gridH - 1;
  const quadActive = new Uint8Array(quadW * quadH);

  for (let r = 0; r < quadH; r++) {
    for (let c = 0; c < quadW; c++) {
      const a00 = activeMask(c, r);
      const a10 = activeMask(c + 1, r);
      const a01 = activeMask(c, r + 1);
      const a11 = activeMask(c + 1, r + 1);

      if (a00 && a10 && a01 && a11) {
        quadActive[r * quadW + c] = 1;

        // Top surface quad (2 triangles)
        const p00: Vec3 = { x: posX(c), y: posY(r), z: posZ(c, r) };
        const p10: Vec3 = { x: posX(c + 1), y: posY(r), z: posZ(c + 1, r) };
        const p01: Vec3 = { x: posX(c), y: posY(r + 1), z: posZ(c, r + 1) };
        const p11: Vec3 = { x: posX(c + 1), y: posY(r + 1), z: posZ(c + 1, r + 1) };

        outTriangles.push([p00, p10, p01]);
        outTriangles.push([p10, p11, p01]);

        // Bottom base cap (Z = 0) - reversed winding for downward normal
        const b00: Vec3 = { x: posX(c), y: posY(r), z: 0 };
        const b10: Vec3 = { x: posX(c + 1), y: posY(r), z: 0 };
        const b01: Vec3 = { x: posX(c), y: posY(r + 1), z: 0 };
        const b11: Vec3 = { x: posX(c + 1), y: posY(r + 1), z: 0 };

        outTriangles.push([b00, b01, b10]);
        outTriangles.push([b10, b01, b11]);
      } else if (a00 || a10 || a01 || a11) {
        // Partial quads with at least 3 active vertices
        const activeCount = (a00 ? 1 : 0) + (a10 ? 1 : 0) + (a01 ? 1 : 0) + (a11 ? 1 : 0);
        if (activeCount >= 3) {
          quadActive[r * quadW + c] = 1;

          const p00: Vec3 = { x: posX(c), y: posY(r), z: posZ(c, r) };
          const p10: Vec3 = { x: posX(c + 1), y: posY(r), z: posZ(c + 1, r) };
          const p01: Vec3 = { x: posX(c), y: posY(r + 1), z: posZ(c, r + 1) };
          const p11: Vec3 = { x: posX(c + 1), y: posY(r + 1), z: posZ(c + 1, r + 1) };

          const b00: Vec3 = { x: posX(c), y: posY(r), z: 0 };
          const b10: Vec3 = { x: posX(c + 1), y: posY(r), z: 0 };
          const b01: Vec3 = { x: posX(c), y: posY(r + 1), z: 0 };
          const b11: Vec3 = { x: posX(c + 1), y: posY(r + 1), z: 0 };

          if (!a00) {
            outTriangles.push([p10, p11, p01]);
            outTriangles.push([b10, b01, b11]);
          } else if (!a10) {
            outTriangles.push([p00, p11, p01]);
            outTriangles.push([b00, b01, b11]);
          } else if (!a01) {
            outTriangles.push([p00, p10, p11]);
            outTriangles.push([b00, b11, b10]);
          } else if (!a11) {
            outTriangles.push([p00, p10, p01]);
            outTriangles.push([b00, b01, b10]);
          }
        }
      }
    }
  }

  // Construct vertical perimeter skirts
  const isQActive = (c: number, r: number) => {
    if (c < 0 || c >= quadW || r < 0 || r >= quadH) return false;
    return quadActive[r * quadW + c] === 1;
  };

  // Horizontal edges: between row r and row r+1
  for (let r = 0; r <= quadH; r++) {
    for (let c = 0; c < quadW; c++) {
      const southActive = isQActive(c, r - 1);
      const northActive = isQActive(c, r);

      if (northActive !== southActive) {
        const topA: Vec3 = { x: posX(c), y: posY(r), z: posZ(c, r) };
        const topB: Vec3 = { x: posX(c + 1), y: posY(r), z: posZ(c + 1, r) };
        const botA: Vec3 = { x: posX(c), y: posY(r), z: 0 };
        const botB: Vec3 = { x: posX(c + 1), y: posY(r), z: 0 };

        if (northActive) {
          // Wall facing South (-Y)
          outTriangles.push([botA, topA, botB]);
          outTriangles.push([topA, topB, botB]);
        } else {
          // Wall facing North (+Y)
          outTriangles.push([botB, topB, botA]);
          outTriangles.push([topB, topA, botA]);
        }
      }
    }
  }

  // Vertical edges: between col c and col c+1
  for (let c = 0; c <= quadW; c++) {
    for (let r = 0; r < quadH; r++) {
      const westActive = isQActive(c - 1, r);
      const eastActive = isQActive(c, r);

      if (westActive !== eastActive) {
        const topA: Vec3 = { x: posX(c), y: posY(r), z: posZ(c, r) };
        const topB: Vec3 = { x: posX(c), y: posY(r + 1), z: posZ(c, r + 1) };
        const botA: Vec3 = { x: posX(c), y: posY(r), z: 0 };
        const botB: Vec3 = { x: posX(c), y: posY(r + 1), z: 0 };

        if (eastActive) {
          // Wall facing West (-X)
          outTriangles.push([botB, topB, botA]);
          outTriangles.push([topB, topA, botA]);
        } else {
          // Wall facing East (+X)
          outTriangles.push([botA, topA, botB]);
          outTriangles.push([topA, topB, botB]);
        }
      }
    }
  }
}

/**
 * Triangulate a rotary cylinder stock.
 */
function triangulateRotary(
  hm: HeightMap,
  rotary: { diameter: number; wrapAxis: "x" | "y" },
  outTriangles: [Vec3, Vec3, Vec3][],
): void {
  const { gridW, gridH, stockW, stockH, stockT, data } = hm;
  const wrapX = rotary.wrapAxis === "x";
  const axialLen = wrapX ? stockH : stockW;
  const radius = rotary.diameter / 2;
  const circ = Math.PI * rotary.diameter;

  const cylPoint = (c: number, r: number): Vec3 => {
    const u = c / (gridW - 1);
    const v = r / (gridH - 1);
    const h = data[r * gridW + c];

    const axialParam = wrapX ? v : u;
    const wrapParam = 1.0 - (wrapX ? u : v);

    const axial = (axialParam - 0.5) * axialLen;
    const theta = wrapParam * (circ / radius);
    const rCut = radius - (stockT - h);

    return {
      x: axial,
      y: rCut * Math.cos(theta),
      z: rCut * Math.sin(theta),
    };
  };

  // Triangulate cylindrical surface
  for (let r = 0; r < gridH - 1; r++) {
    for (let c = 0; c < gridW - 1; c++) {
      const p00 = cylPoint(c, r);
      const p10 = cylPoint(c + 1, r);
      const p01 = cylPoint(c, r + 1);
      const p11 = cylPoint(c + 1, r + 1);

      outTriangles.push([p00, p01, p10]);
      outTriangles.push([p10, p01, p11]);
    }
  }

  // Add circular end-caps
  const nearCenter: Vec3 = { x: -axialLen * 0.5, y: 0, z: 0 };
  const farCenter: Vec3 = { x: axialLen * 0.5, y: 0, z: 0 };

  if (wrapX) {
    for (let c = 0; c < gridW - 1; c++) {
      const pA = cylPoint(c, 0);
      const pB = cylPoint(c + 1, 0);
      outTriangles.push([nearCenter, pB, pA]);

      const qA = cylPoint(c, gridH - 1);
      const qB = cylPoint(c + 1, gridH - 1);
      outTriangles.push([farCenter, qA, qB]);
    }
  } else {
    for (let r = 0; r < gridH - 1; r++) {
      const pA = cylPoint(0, r);
      const pB = cylPoint(0, r + 1);
      outTriangles.push([nearCenter, pA, pB]);

      const qA = cylPoint(gridW - 1, r);
      const qB = cylPoint(gridW - 1, r + 1);
      outTriangles.push([farCenter, qB, qA]);
    }
  }
}

/**
 * Compute the normal vector for a triangle.
 */
function computeNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const abX = b.x - a.x;
  const abY = b.y - a.y;
  const abZ = b.z - a.z;

  const acX = c.x - a.x;
  const acY = c.y - a.y;
  const acZ = c.z - a.z;

  const nx = abY * acZ - abZ * acY;
  const ny = abZ * acX - abX * acZ;
  const nz = abX * acY - abY * acX;

  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-9) {
    return { x: nx / len, y: ny / len, z: nz / len };
  }
  return { x: 0, y: 0, z: 0 };
}

/**
 * Write standard binary STL buffer from triangle list.
 */
function writeBinarySTL(triangles: [Vec3, Vec3, Vec3][]): ArrayBuffer {
  const count = triangles.length;
  const byteLength = HEADER_SIZE + 4 + count * TRIANGLE_BYTE_SIZE;
  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);

  // 80-byte header string
  const headerText = "RapidCAM Binary STL Export - rapidcam.app";
  for (let i = 0; i < Math.min(headerText.length, 80); i++) {
    view.setUint8(i, headerText.charCodeAt(i));
  }

  // 32-bit integer triangle count
  view.setUint32(HEADER_SIZE, count, true);

  let offset = HEADER_SIZE + 4;

  for (let i = 0; i < count; i++) {
    const [v1, v2, v3] = triangles[i];
    const n = computeNormal(v1, v2, v3);

    // Normal vector
    view.setFloat32(offset, n.x, true);
    view.setFloat32(offset + 4, n.y, true);
    view.setFloat32(offset + 8, n.z, true);

    // Vertex 1
    view.setFloat32(offset + 12, v1.x, true);
    view.setFloat32(offset + 16, v1.y, true);
    view.setFloat32(offset + 20, v1.z, true);

    // Vertex 2
    view.setFloat32(offset + 24, v2.x, true);
    view.setFloat32(offset + 28, v2.y, true);
    view.setFloat32(offset + 32, v2.z, true);

    // Vertex 3
    view.setFloat32(offset + 36, v3.x, true);
    view.setFloat32(offset + 40, v3.y, true);
    view.setFloat32(offset + 44, v3.z, true);

    // 16-bit attribute byte count (0)
    view.setUint16(offset + 48, 0, true);

    offset += TRIANGLE_BYTE_SIZE;
  }

  return buffer;
}
