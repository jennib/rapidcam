/**
 * A lead-in or lead-out cuts, so it needs room. It was posted at the length asked for
 * whatever stood there: into the far wall of a slot, off a round hole into its wall, and
 * into the next part on a nested sheet.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { LEAD_SHORTENED } from "../src/cam/leads";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { distToSeg } from "../src/cam/tabs";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { pointInPolygon } from "../src/core/polygon";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, PolylineEntity, RectEntity } from "../src/model/entities";

const R = 3;
type Leads = Pick<CAMOperation, "leadIn" | "leadOut">;
const both = (type: "arc" | "linear", length: number): Leads => ({
  leadIn: { type, length },
  leadOut: { type, length },
});

function job(shapes: Entity[], extra: Partial<CAMOperation>) {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 12;
  const entityIds = shapes.map((e) => doc.add(e).id);
  doc.operations.push({
    ...DEFAULTS,
    ...{ id: "op", name: "P", type: "profile", diameter: 2 * R, depth: -3, stepdown: 3, entityIds },
    ...extra,
  } as CAMOperation);
  return { doc, code: generateGCode(doc.operations, doc, {}) };
}

/** Where the cutter's centre goes below the surface, arcs walked along. */
function cutPoints(code: string): Vec2[] {
  const out: Vec2[] = [];
  let at = { x: 0, y: 0, z: 0 };
  for (const ev of parseProgram(code).events) {
    if (ev.kind !== "move") continue;
    const to = { x: ev.x, y: ev.y, z: ev.z };
    if (to.z < 0 || at.z < 0) {
      const c = { x: at.x + (ev.i ?? 0), y: at.y + (ev.j ?? 0) };
      const r = Math.hypot(at.x - c.x, at.y - c.y);
      const a0 = Math.atan2(at.y - c.y, at.x - c.x);
      let turn = Math.atan2(to.y - c.y, to.x - c.x) - a0;
      if (ev.motion === 3) while (turn <= 1e-9) turn += 2 * Math.PI;
      if (ev.motion === 2) while (turn >= -1e-9) turn -= 2 * Math.PI;
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        out.push(
          ev.motion >= 2
            ? { x: c.x + r * Math.cos(a0 + turn * t), y: c.y + r * Math.sin(a0 + turn * t) }
            : { x: at.x + t * (to.x - at.x), y: at.y + t * (to.y - at.y) },
        );
      }
    }
    at = to;
  }
  return out;
}

/** The least distance from the cutter's centre to an outline, on the side it belongs on. */
function nearest(code: string, ring: Vec2[], keep: "inside" | "outside"): number {
  const points = cutPoints(code);
  expect(points.length).toBeGreaterThan(100);
  return Math.min(
    ...points.map((p) => {
      const d = Math.min(...ring.map((a, k) => distToSeg(p, a, ring[(k + 1) % ring.length])));
      return pointInPolygon(p, ring) === (keep === "inside") ? d : -d;
    }),
  );
}

const SLOT = new RectEntity({ x: 50, y: 50 }, { x: 58, y: 110 });
// Taller than wide: a lead goes on the longest side, and that one faces the neighbour.
const PART = new RectEntity({ x: 50, y: 50 }, { x: 90, y: 110 });
const NEXT = new RectEntity({ x: 96, y: 50 }, { x: 136, y: 110 });
const ring = (r: RectEntity) => r.outlinePoints();

describe("a lead on a profile", () => {
  it("stays off the far wall of a slot", () => {
    for (const cutDirection of [undefined, "climb", "conventional"] as const) {
      const { code } = job([SLOT.duplicate()], { side: "inside", cutDirection, ...both("arc", 5) });
      expect(nearest(code, ring(SLOT), "inside")).toBeGreaterThan(R - 0.05);
      expect(code).toContain(LEAD_SHORTENED);
    }
  });

  it("stays off the wall of a round hole when it is straight", () => {
    const tabs = { enabled: true, count: 3, width: 10, height: 1 };
    const { code } = job([new CircleEntity({ x: 80, y: 80 }, 20)], {
      side: "inside",
      finishPass: true,
      tabs,
      ...both("linear", 6),
    });
    const hole = Array.from({ length: 720 }, (_, i) => ({
      x: 80 + 20 * Math.cos((i * Math.PI) / 360),
      y: 80 + 20 * Math.sin((i * Math.PI) / 360),
    }));
    expect(nearest(code, hole, "inside")).toBeGreaterThan(R - 0.05);
  });

  it("stays out of the next part on the sheet", () => {
    // The gap is the bit's own width: there is no room to swing out in.
    const parts = [PART, NEXT];
    const { code } = job(
      parts.map((p) => p.duplicate()),
      { side: "outside", ...both("arc", 3) },
    );
    for (const p of parts) expect(nearest(code, ring(p), "outside")).toBeGreaterThan(R - 0.05);
  });

  it("is as long as asked for where there is room, and nothing is said", () => {
    const { code } = job([PART.duplicate()], { side: "outside", ...both("arc", 4) });
    expect(code).toMatch(/^G[23] .*[IJ]-?4\b/m);
    expect(code).not.toContain(LEAD_SHORTENED);
  });

  it("is drawn in the 3D view as it is cut", () => {
    const { doc } = job([PART.duplicate(), NEXT.duplicate()], {
      side: "outside",
      ...both("arc", 3),
    });
    const hm = rasterizeStock(doc.operations, doc);
    const at = (x: number, y: number) =>
      hm.data[
        Math.round((y / hm.stockH) * (hm.gridH - 1)) * hm.gridW +
          Math.round((x / hm.stockW) * (hm.gridW - 1))
      ];
    for (let y = 52; y < 108; y += 0.5) {
      expect(at(89, y), `left part at ${y}`).toBeCloseTo(12, 3);
      expect(at(97, y), `right part at ${y}`).toBeCloseTo(12, 3);
    }
  });
});

describe("the finishing lap of a pocket", () => {
  it("is fed down beside the wall, not dropped at travel speed", () => {
    const pocket = new PolylineEntity(ring(PART), true);
    const { code } = job([pocket], {
      ...{ type: "pocket", side: "inside", depth: -9, finishPass: true, finishAllowance: 0.5 },
    });
    const lap = code.slice(code.indexOf("; finishing pass"));
    expect(lap).toMatch(/^G1 Z-9\b/m);
    expect(lap).not.toMatch(/^G0 .*Z-/m);
  });
});
