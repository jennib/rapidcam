/**
 * Facing a drawn area: flatten a proud section down level with the rest of the
 * work. Run with: npx vitest run test/faceRegion.test.ts
 *
 * The job is zeroed on the work AROUND the high spot — where someone flattening
 * it zeroes anyway — so the passes start ABOVE Z0 (`faceTop`) and step down to
 * the finish level (`depth`, 0 = level with zero). Everything that differs from
 * facing the blank follows from that datum, and each test below measures one
 * consequence in the posted program or the preview rather than the code's shape.
 */

import { describe, expect, test } from "vitest";
import { faceRegionPlan, regionFacePasses, regionFaceSpan } from "../src/cam/facing";
import { FACE_REGION_SAFEZ_NOTE, generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { refsFromSeeds } from "../src/cam/regions";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import type { Vec2 } from "../src/core/vec2";
import { pointInPolygon } from "../src/core/polygon";
import { distToSeg } from "../src/cam/tabs";
import { usesRegionPick } from "../src/ui/camBar/dialog/opDialogState";

const P = (x: number, y: number): Vec2 => ({ x, y });
const R = 6; // a 12mm cutter
/** The area to flatten: 40 × 30, well inside a 200 × 150 blank. */
const AREA = { x0: 50, y0: 40, x1: 90, y1: 70 };

function flattenDoc(extra: Partial<CAMOperation> = {}, withHole = false): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 20;
  doc.stockRect = { x: 0, y: 0, width: 200, height: 150 };
  doc.add(new RectEntity({ x: AREA.x0, y: AREA.y0 }, { x: AREA.x1, y: AREA.y1 }));
  if (withHole) doc.add(new CircleEntity({ x: 70, y: 55 }, 4));
  // Seeded clear of the hole, so with one the region is the ring around it.
  const seed = { x: 55, y: 45 };
  doc.operations = [
    {
      id: "f1",
      name: "Flatten",
      type: "face",
      side: "inside",
      entityIds: [],
      toolType: "end-mill",
      toolNumber: 1,
      faceTarget: "region",
      regions: refsFromSeeds(doc, [seed]),
      faceTop: 3,
      diameter: 2 * R,
      depth: 0,
      stepdown: 1.5,
      stepover: 0.6,
      feedrate: 2000,
      plungeRate: 500,
      spindleSpeed: 12000,
      safeZ: 8,
      ...extra,
    } as CAMOperation,
  ];
  return doc;
}

interface Seg {
  a: { x: number; y: number; z: number };
  b: { x: number; y: number; z: number };
}

/** Every G1 move as a segment, tracking modal X/Y/Z through G0 and G1. */
function feedMoves(g: string): Seg[] {
  const pos = { x: 0, y: 0, z: 0 };
  const out: Seg[] = [];
  for (const line of g.split("\n")) {
    const m = /^G([01])\b/.exec(line);
    if (!m) continue;
    const next = { ...pos };
    for (const ax of ["X", "Y", "Z"] as const) {
      const v = new RegExp(`${ax}(-?\\d+(?:\\.\\d+)?)`).exec(line);
      if (v) next[ax.toLowerCase() as "x" | "y" | "z"] = Number(v[1]);
    }
    if (m[1] === "1") out.push({ a: { ...pos }, b: { ...next } });
    Object.assign(pos, next);
  }
  return out;
}

/** Feed moves that remove material: those not purely vertical. */
const cuts = (g: string) => feedMoves(g).filter((s) => s.a.x !== s.b.x || s.a.y !== s.b.y);

function segDist(p: { x: number; y: number }, s: Seg): number {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / L2));
  return Math.hypot(p.x - (s.a.x + t * dx), p.y - (s.a.y + t * dy));
}

/**
 * Post a document's own operations. Always against the SAME document: region
 * refs name entity ids, and a second `flattenDoc()` has fresh ones, so posting
 * one doc's ops against another resolves no region and cuts nothing.
 */
const post = (doc: CADDocument) => generateGCode(doc.operations, doc);

const codes = (doc: CADDocument) =>
  lintGCode(post(doc), buildLintContext(doc, {})).map((f) => [
    f.severity,
    f.code,
  ]);

// --- the Z ladder: why the datum matters --------------------------------------
describe("the passes step down from the top of the high spot", () => {
  test("levels run from below faceTop to the finish level, last one exactly on it", () => {
    expect(regionFacePasses(3, 0, 1.5)).toEqual([1.5, 0]);
    // Uneven: the last pass lands on the floor rather than a step short of it.
    expect(regionFacePasses(3, 0, 2)).toEqual([1, 0]);
    expect(regionFacePasses(2, -1, 1)).toEqual([1, 0, -1]);
    // Nothing between top and floor: no passes, rather than one that cuts air.
    expect(regionFacePasses(0, 0, 1)).toEqual([]);
    expect(regionFacePasses(1, 2, 1)).toEqual([0]); // a positive floor clamps to 0
  });

  test("the span reads garbage as zero rather than posting it", () => {
    expect(regionFaceSpan({ faceTop: -4, depth: 3 })).toEqual({ top: 0, floor: 0 });
    expect(regionFaceSpan({ faceTop: Number.NaN, depth: -1 })).toEqual({ top: 0, floor: -1 });
  });

  test("the program cuts at every level and never below the finish", () => {
    const g = post(flattenDoc());
    const levels = new Set(cuts(g).map((s) => s.b.z));
    expect([...levels].sort()).toEqual([0, 1.5]);
  });

  test("the first entry starts from the top of the high spot, never from Z0", () => {
    // Zeroed on the surrounding work, Z0 is INSIDE the material being removed.
    // A ramp that began at Z0 would plunge 3mm into it at the top of the ramp.
    const g = post(flattenDoc());
    const first = cuts(g)[0];
    expect(first.a.z).toBe(3);
    expect(first.b.z).toBe(1.5);
    // Control: the same program with no high spot starts its single level at 0.
    const flat = flattenDoc({ faceTop: 1, depth: 0, stepdown: 5 });
    expect(cuts(post(flat))[0].a.z).toBe(1);
  });
});

// --- the edge -----------------------------------------------------------------
describe("where the cutter runs at the line", () => {
  const span = (g: string) => {
    const xs = cuts(g).flatMap((s) => [s.a.x, s.b.x]);
    const ys = cuts(g).flatMap((s) => [s.a.y, s.b.y]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };

  test("by default the centre reaches the line, so the edge overhangs it a radius", () => {
    // What leaves no lip where the high spot met the rest: outside the line the
    // work is already at the finish level, so the overhang skims air.
    const doc = flattenDoc();
    const s = span(post(doc));
    expect(s.x0).toBeCloseTo(AREA.x0, 2);
    expect(s.x1).toBeCloseTo(AREA.x1, 2);
    expect(s.y0).toBeCloseTo(AREA.y0, 2);
    expect(s.y1).toBeCloseTo(AREA.y1, 2);
  });

  test("Stay inside the line holds the centre a radius in, like a pocket", () => {
    const doc = flattenDoc({ faceStayInside: true });
    const s = span(post(doc));
    expect(s.x0).toBeCloseTo(AREA.x0 + R, 2);
    expect(s.x1).toBeCloseTo(AREA.x1 - R, 2);
    expect(s.y0).toBeCloseTo(AREA.y0 + R, 2);
    expect(s.y1).toBeCloseTo(AREA.y1 - R, 2);
  });

  test("a hole in the shape is left alone, edge and all", () => {
    // A hole is something drawn to be kept: no cutting move may bring the
    // cutter's edge inside it.
    const hole = { x: 70, y: 55 };
    const doc = flattenDoc({}, true);
    const g = post(doc);
    const near = Math.min(...cuts(g).map((s) => segDist(hole, s)));
    expect(near).toBeGreaterThanOrEqual(4 + R - 0.05);
    // Control: without the hole a row passes within a radius of that point, so
    // the cutter sweeps right over it.
    const plain = flattenDoc();
    expect(Math.min(...cuts(post(plain)).map((s) => segDist(hole, s)))).toBeLessThan(R);
  });

  test("the plan with nothing to fit returns null rather than rows", () => {
    const tiny = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ];
    expect(faceRegionPlan(tiny, [], R, 5, { stayInside: true })).toBeNull();
    // Control: running off the edge, the same square is coverable.
    expect(faceRegionPlan(tiny, [], R, 5)).not.toBeNull();
  });
});

// --- refusals and pre-flight ----------------------------------------------------
describe("what the program refuses, and pre-flight says why", () => {
  test("a safe Z at or below the high spot posts no motion, and is an error", () => {
    const doc = flattenDoc({ safeZ: 3 });
    const g = post(doc);
    expect(g).toContain(FACE_REGION_SAFEZ_NOTE);
    expect(cuts(g)).toHaveLength(0);
    expect(codes(doc)).toContainEqual(["error", "face-region-safez"]);
    // Control: clear of it, the same op cuts and the error is gone.
    const ok = flattenDoc({ safeZ: 3.5 });
    expect(cuts(post(ok)).length).toBeGreaterThan(0);
    expect(codes(ok).map((c) => c[1])).not.toContain("face-region-safez");
  });

  test("nothing between the top and the finish is an error, not a silent no-op", () => {
    // A new area starts at 0 above zero with a finish of 0: exactly this.
    const doc = flattenDoc({ faceTop: 0 });
    expect(cuts(post(doc))).toHaveLength(0);
    expect(codes(doc)).toContainEqual(["error", "face-region-nothing"]);
    expect(codes(flattenDoc()).map((c) => c[1])).not.toContain("face-region-nothing");
  });

  test("finishing below zero while overhanging the line warns: it cuts the work around it", () => {
    const below = flattenDoc({ depth: -0.5 });
    expect(codes(below)).toContainEqual(["warning", "face-region-below-zero"]);
    // Staying inside the line keeps the cutter off the surrounding work.
    const inside = flattenDoc({ depth: -0.5, faceStayInside: true });
    expect(codes(inside).map((c) => c[1])).not.toContain("face-region-below-zero");
    // And at zero there is nothing to warn about.
    expect(codes(flattenDoc()).map((c) => c[1])).not.toContain("face-region-below-zero");
  });

  test("a start depth is ignored here, and pre-flight names it as such", () => {
    const doc = flattenDoc({ startDepth: -1 });
    const f = lintGCode(post(doc), buildLintContext(doc, {})).find(
      (x) => x.code === "start-depth-unsupported",
    );
    expect(f?.i18nKey).toBe("start-depth-unsupported-face-region");
    // The program is the same with or without it: it really is ignored.
    const without = { ...doc.operations[0] };
    delete without.startDepth;
    expect(post(doc)).toBe(generateGCode([without], doc));
    // Control: on the blank, facing honours a start depth and says nothing.
    const blank = flattenDoc({ faceTarget: "stock", startDepth: -0.5, depth: -1, faceTop: undefined });
    expect(codes(blank).map((c) => c[1])).not.toContain("start-depth-unsupported");
  });
});

// --- the preview ------------------------------------------------------------------
describe("the 3-D preview", () => {
  /** Area of the blank's top the preview shows cut, mm². */
  const cutArea = (doc: CADDocument) => {
    const hm = rasterizeStock(doc.operations, doc);
    let n = 0;
    for (const h of hm.data) if (h < hm.stockT - 1e-6) n++;
    return (n * (hm.stockW / hm.gridW) * (hm.stockH / hm.gridH)) as number;
  };

  test("finishing at zero shows nothing: the blank is flat at Z0 already", () => {
    // The material above zero is a high spot the preview's flat blank does not
    // have. Drawing a cut there would picture something the program does not do.
    expect(cutArea(flattenDoc())).toBe(0);
  });

  test("below zero it shows the swept area, a radius wider running off the edge", () => {
    const off = cutArea(flattenDoc({ depth: -1 }));
    const inside = cutArea(flattenDoc({ depth: -1, faceStayInside: true }));
    // 40×30 grown by a 6mm radius (rounded corners) ≈ 2153mm²; held inside,
    // the 40×30 less its four corner fillets ≈ 1169mm².
    expect(off).toBeGreaterThan(2153 * 0.92);
    expect(off).toBeLessThan(2153 * 1.08);
    expect(inside).toBeGreaterThan(1169 * 0.92);
    expect(inside).toBeLessThan(1169 * 1.08);
  });
});

// --- the dialog's one shared rule --------------------------------------------------
describe("which toolpaths pick by clicking inside an area", () => {
  const s = (combo: string, mode: "regions" | "entities", target: "stock" | "bed" | "region") =>
    usesRegionPick({ combo: combo as never, pocketBoundaryMode: mode, faceTarget: target });

  test("facing does exactly when its target is a drawn area, whatever the boundary mode", () => {
    expect(s("face", "entities", "region")).toBe(true);
    expect(s("face", "regions", "stock")).toBe(false);
    expect(s("face", "regions", "bed")).toBe(false);
  });

  test("the three clearing types follow their boundary mode, and nothing else does", () => {
    for (const c of ["pocket", "vcarve", "inlay"]) {
      expect(s(c, "regions", "stock")).toBe(true);
      expect(s(c, "entities", "region")).toBe(false);
    }
    expect(s("profile-outside", "regions", "region")).toBe(false);
  });
});

// --- from one row to the next ---------------------------------------------------------
describe("getting from one row to the next", () => {
  /** An L (or a star) to flatten, and every cutting move the program makes on it. */
  function flatten(ring: Vec2[], extra: Partial<CAMOperation>, seed: Vec2) {
    const doc = flattenDoc();
    doc.entities = doc.entities.filter((e) => !(e instanceof RectEntity));
    doc.add(new PolylineEntity(ring, true));
    Object.assign(doc.operations[0], { regions: refsFromSeeds(doc, [seed]), ...extra });
    return generateGCode(doc.operations, doc);
  }
  const L = [P(50, 40), P(110, 40), P(110, 60), P(75, 60), P(75, 100), P(50, 100)];
  const slack = 0.05;

  test.each(["x", "y"] as const)("never crosses a notch in the shape (rows along %s)", (faceDirection) => {
    // Each arm on its own is a run of rows; the way between them must not cut the corner.
    const U = [P(50, 40), P(130, 40), P(130, 100), P(105, 100), P(105, 65), P(75, 65), P(75, 100), P(50, 100)];
    // Which rows meet the notch, and from which end, depends on the spacing.
    const jobs = [L, U].flatMap((ring) => [0.3, 0.4, 0.5, 0.6, 0.7].map((stepover) => ({ ring, stepover })));
    for (const { ring, stepover } of jobs) {
      let nearest = Infinity;
      let cuts = 0;
      const op = { faceStayInside: true, faceDirection, stepover };
      for (const { a, b } of feedMoves(flatten(ring, op, P(55, 45)))) {
        if (a.z >= 3 && b.z >= 3) continue;
        for (let i = 0; i <= 20; i++) {
          const p = P(a.x + ((b.x - a.x) * i) / 20, a.y + ((b.y - a.y) * i) / 20);
          cuts++;
          const edge = Math.min(...ring.map((q, k) => distToSeg(p, q, ring[(k + 1) % ring.length])));
          nearest = Math.min(nearest, pointInPolygon(p, ring) ? edge : -edge);
        }
      }
      expect(cuts).toBeGreaterThan(200);
      expect(nearest).toBeGreaterThan(R - slack);
    }
  });

  test("a shape with a sharp tip posts a program of a sane length", () => {
    // The row at the very tip is a thousandth of a millimetre long; ramping in along it
    // took hundreds of thousands of moves, or crashed.
    const star = Array.from({ length: 16 }, (_, i) => {
      const r = i % 2 ? 12 : 25;
      return P(80 + r * Math.cos((i * Math.PI) / 8), 80 + r * Math.sin((i * Math.PI) / 8));
    });
    const code = flatten(star, {}, P(80, 80));
    expect(feedMoves(code).length).toBeGreaterThan(10);
    expect(code.split("\n").length).toBeLessThan(500);
  });
});
