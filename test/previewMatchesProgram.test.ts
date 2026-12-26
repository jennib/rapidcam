/**
 * The 3-D preview must not show a cut the program will not make.
 *
 * Found by driving the app: pocketing 40mm text "robo" with a 6mm end mill
 * produced four `; NOTE: pocket too small for ⌀6mm tool — skipped` notes and
 * ZERO cutting moves, while the preview carved 1417mm² of blobby letters — more
 * material than the four glyphs even contain. A preview that disagrees with the
 * program is worse than no preview, because it is believed; stockRasterizer.ts
 * already says so about rest machining, but the same reasoning was never
 * applied to "the tool does not fit".
 *
 * Two invariants, both independent of how clearing is implemented:
 *   1. The preview may never remove material OUTSIDE the pocket region.
 *   2. If the program cuts nothing, the preview carves nothing.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { collectClosedLoops, pointInPolygon } from "../src/cam/loops";
import { interiorPoint, refAtPoint, resolveRegion } from "../src/cam/regions";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS, type RegionRef } from "../src/cam/types";
import { loadFromFile } from "../src/core/fontManager";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, PolylineEntity, TextEntity } from "../src/model/entities";
import { cutPoints } from "./support/cutPoints";

let fontId: string;

beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
  const fakeFile = {
    name: "roboto.woff",
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  ({ id: fontId } = await loadFromFile(fakeFile));
});

function pocketOp(regions: RegionRef[], diameter: number): CAMOperation {
  return {
    id: "op1",
    name: "Pocket 1",
    type: "pocket",
    side: "inside",
    entityIds: [],
    regions,
    toolType: "end-mill",
    toolNumber: 1,
    diameter,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
  };
}

/** Cells the preview removed, and their total area in mm². */
function carved(ops: CAMOperation[], doc: CADDocument) {
  const hm = rasterizeStock(ops, doc);
  const cell = (hm.cellMM ?? hm.stockW / (hm.gridW - 1)) ** 2;
  let n = 0;
  const cells: Vec2[] = [];
  for (let j = 0; j < hm.gridH; j++)
    for (let i = 0; i < hm.gridW; i++)
      if (hm.data[j * hm.gridW + i] < hm.stockT - 1e-6) {
        n++;
        cells.push({ x: i * (hm.cellMM ?? 1), y: j * (hm.cellMM ?? 1) });
      }
  return { n, mm2: n * cell, cells, hm };
}

const cutMoves = (code: string) => [...code.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+)/g)].length;

describe("3-D preview agrees with the program", () => {
  it("carves nothing when every region is too small for the tool", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.add(new TextEntity("robo", fontId, 40, { x: 60, y: 60 }));
    const loops = collectClosedLoops(doc.entities);

    // Pocket each letter BODY, the way "+ From Selection" seeds them.
    const bodies = loops.filter(
      (l) => !loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    expect(bodies).toHaveLength(4); // r o b o
    const refs = bodies.map((b) => {
      const holes = loops.filter((h) => h !== b && pointInPolygon(h.verts[0], b.verts));
      const p = interiorPoint(
        b.verts,
        holes.map((h) => h.verts),
      ) as Vec2;
      return refAtPoint(p, loops) as RegionRef;
    });

    // A 6mm mill cannot enter the ~5mm strokes: the program says so, four times.
    const op = pocketOp(refs, 6);
    const code = generateGCode([op], doc);
    expect(code).toMatch(/too small for/);
    expect(cutMoves(code)).toBe(0);

    // Therefore the preview must remove nothing at all.
    expect(carved([op], doc).n).toBe(0);
  });

  it("never removes material outside the pocket region", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.add(new TextEntity("robo", fontId, 40, { x: 60, y: 60 }));
    const loops = collectClosedLoops(doc.entities);
    const bodies = loops.filter(
      (l) => !loops.some((o) => o !== l && pointInPolygon(l.verts[0], o.verts)),
    );
    const refs = bodies.map((b) => {
      const holes = loops.filter((h) => h !== b && pointInPolygon(h.verts[0], b.verts));
      const p = interiorPoint(
        b.verts,
        holes.map((h) => h.verts),
      ) as Vec2;
      return refAtPoint(p, loops) as RegionRef;
    });

    // A 1mm mill DOES fit, so there is a real cut to bound.
    const op = pocketOp(refs, 1);
    const doc2 = doc;
    expect(cutMoves(generateGCode([op], doc2))).toBeGreaterThan(0);

    const regions = refs.map((r) => resolveRegion(r, loops)).filter((r) => r !== null);
    expect(regions).toHaveLength(4);
    // Gross area of the regions (holes not subtracted) is a hard upper bound on
    // what any correct toolpath can remove.
    const ringArea = (r: Vec2[]) => {
      let a = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++)
        a += r[j].x * r[i].y - r[i].x * r[j].y;
      return Math.abs(a / 2);
    };
    const grossMM2 = regions.reduce((s, r) => s + ringArea(r.outer), 0);
    const c = carved([op], doc2);
    expect(c.mm2).toBeLessThanOrEqual(grossMM2);
  });

  it("holds for a plain shape with an island too, not just text", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const sq = (x: number, y: number, s: number) => [
      { x, y },
      { x: x + s, y },
      { x: x + s, y: y + s },
      { x, y: y + s },
    ];
    doc.add(new PolylineEntity(sq(40, 40, 60), true));
    doc.add(new PolylineEntity(sq(60, 60, 20), true)); // island
    const loops = collectClosedLoops(doc.entities);
    const ref = refAtPoint({ x: 45, y: 45 }, loops) as RegionRef;
    const region = resolveRegion(ref, loops);
    expect(region).not.toBeNull();
    expect((region as NonNullable<typeof region>).holes).toHaveLength(1);

    const op = pocketOp([ref], 6);
    const c = carved([op], doc);
    // The outer square is 60×60; nothing may be removed beyond it.
    expect(c.mm2).toBeLessThanOrEqual(60 * 60);
    // ...and the island must still be standing in the middle.
    const hm = c.hm;
    const cm = hm.cellMM ?? 1;
    const at = (x: number, y: number) =>
      hm.data[Math.round(y / cm) * hm.gridW + Math.round(x / cm)];
    expect(at(70, 70)).toBeCloseTo(hm.stockT, 3); // island centre: uncut
  });

  it("a round pocket with no islands reaches the same radius as the program cuts", () => {
    // A circle inscribed in its own document — its true boundary is tangent to
    // all four canvas edges — so any shortfall from that radius is visible on
    // every side, not just tucked into a corner the way it would be against a
    // larger square stock.
    const doc = new CADDocument({ width: 127, height: 127 });
    const r = 63.5;
    const circle = doc.add(new CircleEntity({ x: r, y: r }, r));
    const diameter = 6.35;

    const op: CAMOperation = {
      id: "op1",
      name: "Pocket 1",
      type: "pocket",
      side: "outside",
      entityIds: [circle.id],
      toolType: "end-mill",
      toolNumber: 1,
      diameter,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -3,
      stepdown: 1.5,
      stepover: 0.4,
    };

    // The G-code's outermost clearing arc runs its centre at cutR = r - toolR,
    // so the tool's own edge reaches the drawn radius r exactly — see
    // pocketCircle in cam/gcode.ts.
    const code = generateGCode([op], doc);
    const arcRadii = [...code.matchAll(/G2 X[\d.]+ Y[\d.]+ I(-?[\d.]+) J0/g)].map((m) =>
      Math.abs(Number(m[1])),
    );
    expect(Math.max(...arcRadii)).toBeCloseTo(r - diameter / 2, 3);

    const hm = rasterizeStock([op], doc);
    const cell = hm.cellMM ?? 1;
    const gy = Math.round(r / cell);
    let firstCut = -1;
    let lastCut = -1;
    for (let gx = 0; gx < hm.gridW; gx++) {
      if (hm.data[gy * hm.gridW + gx] < hm.stockT - 1e-6) {
        if (firstCut === -1) firstCut = gx;
        lastCut = gx;
      }
    }
    const xOf = (gx: number) => gx * cell;
    // The preview must reach within one cell of the true tangent points (0 and
    // 2r) — not stop a further tool radius short, which is what double-insetting
    // the boundary (once explicitly, once inside rasPocketPolygon) used to do.
    expect(xOf(firstCut)).toBeLessThanOrEqual(cell);
    expect(xOf(lastCut)).toBeGreaterThanOrEqual(2 * r - cell);
  });
});

/**
 * Both ways at once, against the program as posted: a flat end mill run along its own
 * cutting moves has to leave what the preview shows, to within a cell or so of an edge.
 */
describe("the preview shows what the posted program cuts, and only that", () => {
  const P = (x: number, y: number): Vec2 => ({ x, y });
  const S = [P(60, 70), P(130, 70), P(130, 95), P(95, 95), P(95, 120), P(60, 120)];

  function disagreement(doc: CADDocument): { cutButNotShown: number; shownButNotCut: number } {
    const hm = rasterizeStock(doc.operations, doc);
    const cell = hm.cellMM ?? hm.stockW / (hm.gridW - 1);
    const R = doc.operations[0].diameter / 2;
    const slack = 1.6 * cell;
    const run = (r: number) => {
      const field = new Float32Array(hm.data.length).fill(hm.stockT);
      for (const c of cutPoints(generateGCode(doc.operations, doc), 0.3)) {
        const h = hm.stockT + c.z;
        for (let j = Math.ceil((c.y - r) / cell); j <= (c.y + r) / cell; j++)
          for (let i = Math.ceil((c.x - r) / cell); i <= (c.x + r) / cell; i++) {
            const k = j * hm.gridW + i;
            if (Math.hypot(i * cell - c.x, j * cell - c.y) <= r && h < field[k]) field[k] = h;
          }
      }
      return field;
    };
    const [narrow, wide] = [run(R - slack), run(R + slack)];
    let cutButNotShown = 0;
    let shownButNotCut = 0;
    hm.data.forEach((h, k) => {
      if (Math.max(0, h) > Math.max(0, narrow[k]) + 0.3) cutButNotShown++;
      if (Math.max(0, h) < Math.max(0, wide[k]) - 0.3) shownButNotCut++;
    });
    expect(narrow.some((h) => h < hm.stockT - 0.5)).toBe(true); // the program did cut
    return { cutButNotShown, shownButNotCut };
  }

  function job(shape: Entity, extra: Partial<CAMOperation>): CADDocument {
    const doc = new CADDocument({ width: 200, height: 200 }, "mm");
    doc.stockThickness = 12;
    const id = doc.add(shape).id;
    doc.operations.push({
      ...DEFAULTS,
      ...{ id: "o", name: "Job", type: "profile", side: "outside", entityIds: [id] },
      ...{ diameter: 6, depth: -6, stepdown: 3 },
      ...extra,
    } as CAMOperation);
    return doc;
  }
  const leads: Partial<CAMOperation> = {
    leadIn: { type: "linear", length: 6 },
    leadOut: { type: "arc", length: 3 },
  };
  const finish: Partial<CAMOperation> = { finishPass: true, finishAllowance: 1 };
  const tabs = { enabled: true, count: 3, width: 8, height: 3 };

  it.each<[string, () => CADDocument]>([
    ["leads of two lengths", () => job(new PolylineEntity(S, true), leads)],
    ["a finishing lap", () => job(new PolylineEntity(S, true), finish)],
    ["a finishing lap with leads", () => job(new PolylineEntity(S, true), { ...finish, ...leads })],
    ["a finishing lap round a circle", () => job(new CircleEntity(P(100, 100), 25), finish)],
    [
      "tabs, leads and a finishing lap",
      () => job(new PolylineEntity(S, true), { ...finish, ...leads, tabs, depth: -12 }),
    ],
    [
      "parts one cutter apart, each riding over the other's tabs",
      () => {
        const rect = (x: number, y: number, w: number, h: number) =>
          new PolylineEntity([P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)], true);
        const four = { ...tabs, count: 4, width: 12 };
        const doc = job(rect(20, 20, 80, 51), { tabs: four, depth: -12 });
        doc.operations[0].entityIds.push(doc.add(rect(106, 20, 80, 126)).id);
        return doc;
      },
    ],
    [
      "flattening, from one row to the next",
      () => {
        const doc = job(new PolylineEntity(S, true), { type: "face", entityIds: [], faceTarget: "region" });
        const ref = refAtPoint(P(70, 80), collectClosedLoops(doc.entities)) as RegionRef;
        Object.assign(doc.operations[0], { regions: [ref], faceTop: 0, depth: -2, stepover: 0.8 });
        return doc;
      },
    ],
  ])("%s", (_, make) => {
    const { cutButNotShown, shownButNotCut } = disagreement(make());
    expect(cutButNotShown).toBeLessThan(5);
    expect(shownButNotCut).toBeLessThan(5);
  });
});
