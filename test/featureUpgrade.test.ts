import { describe, expect, test } from "vitest";
import { GENERATORS, regenerateFeature, regenerateStaleFeatures, resolveFeatureParams, runGenerator } from "../src/generators/index";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument, type FeatureInstance } from "../src/model/document";
import type { PolylineEntity } from "../src/model/entities";
import { upgradeFeatureParams } from "../src/model/featureUpgrade";

/**
 * An old file's joint clearance. Joint generators named their fit gap
 * `clearance`, and three of them read it as the gap at each face of a finger
 * (half the total). It is now `jointClearance`, always the total, and a file
 * that still says `clearance` is upgraded as it opens so its fingers cut
 * exactly as they did. See model/featureUpgrade.ts.
 */

const feat = (generatorId: string, params: Record<string, number>, paramExprs?: Record<string, string>): FeatureInstance => ({
  id: "f1",
  generatorId,
  params,
  groupId: "g1",
  ...(paramExprs ? { paramExprs } : {}),
});

describe("upgradeFeatureParams", () => {
  test("a per-face clearance doubles into the total, its formula too", () => {
    for (const id of ["finger-box", "box-joint", "sliding-box"]) {
      const up = upgradeFeatureParams(feat(id, { length: 100, clearance: 0.1 }, { clearance: "fit" }));
      expect(up.params, id).toEqual({ length: 100, jointClearance: 0.2 });
      expect(up.paramExprs, id).toEqual({ jointClearance: "2*(fit)" });
    }
  });

  test("the shelf always meant the total: renamed, not changed", () => {
    const up = upgradeFeatureParams(feat("cabinet-shelf", { clearance: 0.3 }, { clearance: "fit + 0.1", thickness: "stock" }));
    expect(up.params).toEqual({ jointClearance: 0.3 });
    expect(up.paramExprs).toEqual({ jointClearance: "fit + 0.1", thickness: "stock" });
  });

  test("runs once: an upgraded feature is left alone", () => {
    const once = upgradeFeatureParams(feat("finger-box", { clearance: 0.1 }, { clearance: "fit" }));
    expect(upgradeFeatureParams(once)).toBe(once);
  });

  test("a file that already says jointClearance keeps it, and loses the stray old key", () => {
    const up = upgradeFeatureParams(feat("finger-box", { clearance: 0.1, jointClearance: 0.15 }, { clearance: "fit" }));
    expect(up.params).toEqual({ jointClearance: 0.15 });
    expect(up.paramExprs).toBeUndefined();
  });

  test("anything else named clearance is not a joint's, and is not touched", () => {
    const plugin = feat("plugin:someone/bracket", { clearance: 2 });
    expect(upgradeFeatureParams(plugin)).toBe(plugin);
    const clamp = feat("clamp", { clearance: 2 });
    expect(upgradeFeatureParams(clamp)).toBe(clamp);
  });
});

describe("opening a file saved before the rename", () => {
  const wallKeys = ["front-wall", "back-wall", "left-wall", "right-wall", "bottom"];
  /** Each keyed part's points, as `doc` has them now. */
  const parts = (doc: CADDocument) =>
    wallKeys.map((k) => {
      const id = doc.features[0].keyIds?.[k];
      return JSON.stringify((doc.entities.find((e) => e.id === id) as PolylineEntity).points);
    });

  /**
   * A finger box as an old build saved it: per-face clearance 0.1, bound to a
   * fit of 0.1, and the parts it cut, read before the file is opened anywhere.
   */
  function oldFile() {
    const doc = new CADDocument({ width: 600, height: 400 });
    doc.stockThickness = 6;
    doc.fitAllowance = 0.1;
    // The fingers an old build cut at a per-face 0.1 are the ones this build
    // cuts at a total of 0.2.
    runGenerator(doc, GENERATORS["finger-box"], { thickness: 6, jointClearance: 0.2 }, {
      paramExprs: { thickness: "stock", jointClearance: "2*(fit)" },
    });
    const file = serializeDoc(doc, "old");
    const f = (file.features as FeatureInstance[])[0];
    f.params = { ...f.params, clearance: 0.1 };
    delete f.params.jointClearance;
    f.paramExprs = { thickness: "stock", clearance: "fit" };
    return { file, cut: parts(doc) };
  }

  test("reads the old name as the total, and nothing rebuilds on open", () => {
    const doc = new CADDocument({ width: 600, height: 400 });
    const old = oldFile();
    applyFile(doc, old.file);
    // Read against the FILE, not the opened document: an open that rebuilt
    // the box at the wrong clearance would agree with any later rebuild.
    expect(parts(doc)).toEqual(old.cut);
    const f = doc.features[0];
    expect(f.params.clearance).toBeUndefined();
    expect(f.params.jointClearance).toBe(0.2);
    expect(f.paramExprs).toEqual({ thickness: "stock", jointClearance: "2*(fit)" });
    expect(resolveFeatureParams(doc, f).jointClearance).toBeCloseTo(0.2, 12);
    expect(regenerateStaleFeatures(doc)).toBe(false);
  });

  test("a rebuild cuts the fingers it always cut", () => {
    const doc = new CADDocument({ width: 600, height: 400 });
    const old = oldFile();
    applyFile(doc, old.file);
    const f = doc.features[0];
    regenerateFeature(doc, f.id, resolveFeatureParams(doc, f));
    // The four walls carry the fingers. (The bottom is the next test: an old
    // build's differed, so this synthetic file cannot stand in for it.)
    expect(parts(doc).slice(0, 4)).toEqual(old.cut.slice(0, 4));
  });

  test("the bottom comes out c smaller than an old build's: looser, never tighter", () => {
    // An old build at a per-face 0.1 cut the bottom L − t − 0.1; the same
    // parameter is now 0.2, and the bottom reads it as the total.
    const doc = new CADDocument({ width: 600, height: 400 });
    applyFile(doc, oldFile().file);
    const f = doc.features[0];
    regenerateFeature(doc, f.id, resolveFeatureParams(doc, f));
    const id = doc.features[0].keyIds?.bottom;
    const pts = (doc.entities.find((e) => e.id === id) as PolylineEntity).points;
    const w = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
    expect(w).toBeCloseTo(100 - 6 - 0.2, 9);
  });

  test("and it saves under the new name", () => {
    const doc = new CADDocument({ width: 600, height: 400 });
    applyFile(doc, oldFile().file);
    const saved = (serializeDoc(doc, "again").features as FeatureInstance[])[0];
    expect(saved.params).toHaveProperty("jointClearance", 0.2);
    expect(saved.params).not.toHaveProperty("clearance");
    expect(saved.paramExprs).toEqual({ thickness: "stock", jointClearance: "2*(fit)" });
  });
});
