import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultFlipSettings, validateFlip } from "../src/cam/flip";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * A registration pin that falls inside the part.
 *
 * Found building the two-sided guide: a 100 x 70 blank, an 80 x 50 plate cut from it, flip with the
 * default pins. The pins went in at X50 Y15 and Y55, 15 mm in from the blank's edges, and the plate
 * covers Y10 to Y60, so both holes were bored through the plate itself. Pre-flight said nothing: the
 * pins are checked against being symmetric, being inside the BLANK, and the tool that bores them,
 * but not against the part. A pin hole is bored through the whole stock, so one inside the part is a
 * hole in the finished part.
 *
 * "The part" is whatever an outside profile cuts around. With no outside profile the job has no
 * outline to compare against, so nothing is claimed.
 */

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "p1",
    name: "Cut out",
    type: "profile",
    side: "outside",
    ...DEFAULTS,
    entityIds: [],
    depth: -12,
    diameter: 6,
    tabs: { enabled: true, count: 4, width: 10, height: 2 },
    ...over,
  }) as CAMOperation;

const bottomHole = (doc: CADDocument): CAMOperation => {
  const h = doc.add(new CircleEntity({ x: 30, y: 30 }, 3));
  return op({ id: "b1", name: "Back hole", type: "drill", side: "inside", entityIds: [h.id], face: "bottom" });
};

/** A 100 x 70 blank (the canvas) with an 80 x 50 plate in the middle, pins at the defaults. */
function plateInSmallBlank(): { doc: CADDocument; plateId: string } {
  const doc = new CADDocument({ width: 100, height: 70 });
  doc.stockThickness = 12;
  const plate = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 60 }));
  doc.operations = [op({ entityIds: [plate.id] }), bottomHole(doc)];
  doc.flip = defaultFlipSettings(doc);
  return { doc, plateId: plate.id };
}

const warns = (doc: CADDocument) => validateFlip(doc).filter((w) => /inside the part/.test(w));

describe("registration pins that land inside the part", () => {
  it("is reported for the job from the guide: default pins, a plate with a 10 mm margin", () => {
    const { doc } = plateInSmallBlank();
    // The premise: the default pins really are inside the plate's Y range, 10..60.
    expect(doc.flip!.pins.every((p) => p.y > 10 && p.y < 60)).toBe(true);
    const w = warns(doc);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("Cut out");
    expect(w[0]).toMatch(/hole in the finished part/);
    expect(w[0]).toMatch(/Pin inset/);
  });

  it("is reported for a pin whose HOLE breaks the edge, though its centre is outside", () => {
    const { doc } = plateInSmallBlank();
    // Centre 2 mm outside the plate's front edge (y=10); the 6 mm hole reaches 1 mm into it.
    doc.flip = { ...doc.flip!, pins: [{ x: 50, y: 8 }, { x: 50, y: 62 }] };
    expect(warns(doc)).toHaveLength(1);
  });

  it("counts an outline cut on the BOTTOM face too", () => {
    const { doc } = plateInSmallBlank();
    doc.operations[0].face = "bottom";
    expect(warns(doc)).toHaveLength(1);
  });

  // ── the controls ──────────────────────────────────────────────────────────────────────────

  it("says nothing when the pins are in the waste (a blank with room to spare)", () => {
    const doc = new CADDocument({ width: 140, height: 110 });
    doc.stockThickness = 12;
    const plate = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 110, y: 80 }));
    doc.operations = [op({ entityIds: [plate.id] }), bottomHole(doc)];
    doc.flip = defaultFlipSettings(doc); // pins at y 15 and 95; the plate is y 30..80
    expect(warns(doc)).toHaveLength(0);
  });

  it("says nothing when a pin hole just clears the edge (1 mm of material)", () => {
    const { doc } = plateInSmallBlank();
    // Centre 4 mm outside the edge; the 3 mm radius leaves 1 mm.
    doc.flip = { ...doc.flip!, pins: [{ x: 50, y: 6 }, { x: 50, y: 64 }] };
    expect(warns(doc)).toHaveLength(0);
  });

  it("says nothing when no toolpath cuts an outline: there is no part to compare with", () => {
    const { doc } = plateInSmallBlank();
    doc.operations = [bottomHole(doc)];
    expect(warns(doc)).toHaveLength(0);
  });

  it("says nothing for a Profile (inside): that is a hole in the part, not its outline", () => {
    const { doc } = plateInSmallBlank();
    doc.operations[0].side = "inside";
    expect(warns(doc)).toHaveLength(0);
  });

  it("says nothing when registration is not pins", () => {
    const { doc } = plateInSmallBlank();
    doc.flip = { ...doc.flip!, registration: "none" };
    expect(warns(doc)).toHaveLength(0);
  });
});

describe("the examples we ship", () => {
  // The flip example bored its own pins into its own part until this check existed: the
  // default inset is 15 mm and the example leaves 12 mm of blank. A check that has not been
  // run over what we ship has not been tested against the one thing sure to exist.
  it("raise none of the flip advisories", () => {
    const flipped: string[] = [];
    for (const f of readdirSync("examples").filter((n) => n.endsWith(".rcam"))) {
      const doc = new CADDocument({ width: 10, height: 10 });
      applyFile(doc, JSON.parse(readFileSync(`examples/${f}`, "utf8")) as RcamFile);
      if (!doc.flip) continue;
      flipped.push(f);
      expect(validateFlip(doc), f).toEqual([]);
    }
    // Control: there IS a two-sided example, or the loop above checked nothing.
    expect(flipped).toContain("flip-spacer-block.rcam");
  });
});
