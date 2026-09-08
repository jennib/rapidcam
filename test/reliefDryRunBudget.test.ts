import { expect, test } from "vitest";
import { reliefRasterLengthMM } from "../src/cam/reliefEstimate";
import { checkRcamText } from "../src/io/aiCheck";
import { serializeDoc } from "../src/io/fileio";
import { registerHeightfield } from "../src/core/imageManager";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

/**
 * `checkRcamText` dry-runs the real program and reports the pre-flight lint, so
 * an import check says what the export says. Reliefs were exempt: ANY op on a
 * raster image skipped the whole thing and returned "no issues", because a fine
 * relief posts 100k+ lines.
 *
 * The exemption was too broad in one direction and dishonest in the other. The
 * bundled medallion posts in 0.3s and was being skipped; and a skipped file came
 * back indistinguishable from a clean one, which is the exact failure this
 * function exists to prevent — a file that passes every check while nobody
 * looked at its main operation.
 *
 * Generation cost tracks raster length, which is predictable analytically.
 * Measured on the medallion: 120m -> 0.3s, 220m -> 0.8s, 420m -> 4s, 620m ->
 * 11.5s. So: dry-run what is affordable, and SAY SO when it is not.
 */

function reliefDoc(rows: number, laser = false): CADDocument {
  const gray = new Uint8Array(64 * 64);
  for (let i = 0; i < gray.length; i++) gray[i] = (i * 7) % 256;
  const imageId = registerHeightfield(`hf-${rows}-${laser}`, 64, 64, gray, { zRangeMM: 12 });

  const doc = new CADDocument({ width: 120, height: 120 }, "mm");
  doc.stockThickness = 20;
  if (laser) doc.machineKind = "laser";
  const img = doc.add(new RasterImageEntity(imageId, { x: 10, y: 10 }, 100, 100, 0));
  doc.addConstraint(
    makeConstraint("fixedPoint", {
      points: [{ entityId: img.id, key: "center" }],
      params: [60, 60],
    }),
  );
  const op: CAMOperation = {
    id: "op1",
    name: "Relief finish",
    type: "engrave",
    entityIds: [img.id],
    side: "outside",
    toolType: laser ? "end-mill" : "ball-nose",
    toolNumber: 1,
    diameter: laser ? 0.2 : 6,
    feedrate: 2400,
    plungeRate: 400,
    spindleSpeed: laser ? 0 : 20000,
    safeZ: 5,
    depth: -12,
    stepdown: 2,
    stepover: 0.4,
    rasterLineInterval: rows,
    ...(laser ? { laserPower: 60, laserPasses: 1 } : {}),
  };
  doc.operations.push(op);
  return doc;
}

const check = (doc: CADDocument) => checkRcamText(JSON.stringify(serializeDoc(doc, "t")));
const skips = (r: { issues: { check: string; message: string }[] }) =>
  r.issues.filter((i) => i.check === "toolpath" && /checks skipped/.test(i.message));

test("an affordable relief IS dry-run — the exemption is no longer by op type", () => {
  const doc = reliefDoc(0.6);
  const planned = reliefRasterLengthMM(doc.operations[0], doc);
  expect(planned, "0.6mm rows over a 100mm image should be well under budget").toBeLessThan(250_000);

  const r = check(doc);
  expect(r.ok).toBe(true);
  expect(skips(r), "a relief this cheap must not be skipped").toEqual([]);
});

test("an unaffordable relief is skipped AND says so, with the number", () => {
  const doc = reliefDoc(0.05);
  const planned = reliefRasterLengthMM(doc.operations[0], doc) ?? 0;
  expect(planned, "0.05mm rows should be far over budget").toBeGreaterThan(250_000);

  const r = check(doc);
  const [skip] = skips(r);
  // The point of the fix: a skip is REPORTED. Silence would be indistinguishable
  // from a clean bill of health.
  expect(skip, "an over-budget relief must report that nothing was checked").toBeTruthy();
  expect(skip.message).toMatch(/\d+m of raster scanning/);
});

test("a laser raster has no predictor, so it is skipped and says that instead", () => {
  const r = check(reliefDoc(0.6, true));
  const [skip] = skips(r);
  expect(skip, "a laser raster must still report the skip").toBeTruthy();
  expect(skip.message).toMatch(/cannot be dry-run/);
});

test("CONTROL: a document with no raster op is unaffected by the budget", () => {
  const doc = new CADDocument({ width: 120, height: 120 }, "mm");
  doc.stockThickness = 20;
  const r = check(doc);
  expect(skips(r), "the budget must not fire on a file with no images").toEqual([]);
});
