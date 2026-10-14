import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RasterImageEntity, RectEntity } from "../src/model/entities";

/**
 * A rotary toolpath whose shape runs further round the cylinder than one full turn.
 *
 * Found by driving a rotary project as a newcomer: a 100 x 180 mm rectangle on a 50 mm bar (157.08 mm
 * round) exported A0 to A442 and pre-flight said nothing, so the cutter lapped over its own start.
 * A flat job that runs off the stock is an ERROR; the rotary job had no such check in the wrapped
 * direction, because that axis leaves the program as `A` degrees and the move parser does not read
 * it (so `out-of-bounds` sees every move at one fixed position along it). The LENGTH direction was
 * always caught: a shape 60 mm past the end of the bar raises the usual error.
 *
 * Warning, not error, and only for shapes that close on themselves: the shipped spiral dowel is an
 * open helix several turns long and is meant to be.
 */

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "op1",
    name: "Profile 1",
    type: "profile",
    ...DEFAULTS,
    entityIds: [],
    depth: -3,
    ...over,
  }) as CAMOperation;

/** A 50 mm bar, 200 mm long: one turn is 157.08 mm. Y is the wrapped axis, as New Project makes it. */
function bar(wrapAxis: "x" | "y" = "y") {
  const doc = new CADDocument({ width: 200, height: Math.PI * 50 });
  doc.machineKind = "mill-rotary";
  doc.stockThickness = 10;
  doc.rotary = { axisWord: "A", diameter: 50, wrapAxis };
  return doc;
}

const findings = (doc: CADDocument) =>
  lintDocumentFast(buildLintContext(doc)).filter((f) => f.code === "rotary-wrap-overlap");

/** A rectangle from (20, y0) to (120, y1) with a profile toolpath on it. */
function withRect(doc: CADDocument, y0: number, y1: number) {
  const r = doc.add(new RectEntity({ x: 20, y: y0 }, { x: 120, y: y1 }));
  doc.operations = [op({ entityIds: [r.id] })];
  return doc;
}

describe("a rotary shape longer than one turn", () => {
  it("is reported: 180 mm round a 157.08 mm circumference laps its own start", () => {
    const f = findings(withRect(bar(), 10, 190));
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].opId).toBe("op1");
    expect(f[0].params).toMatchObject({
      name: "Profile 1",
      span: "180",
      circ: "157.08",
      dia: "50",
    });
    expect(f[0].params?.deg).toMatch(/^412\./); // 180 mm of a 157.08 mm turn
  });

  it("says it in plain words, with the numbers", () => {
    const msg = findings(withRect(bar(), 10, 190))[0].message;
    expect(msg).toContain("Profile 1");
    expect(msg).toContain("180 mm around the cylinder");
    expect(msg).toContain("only 157.08 mm");
    expect(msg).toContain("larger diameter");
    // The way out for someone who MEANS a spiral is in the same sentence run.
    expect(msg).toContain("deliberate spiral");
  });

  it("follows the wrapped axis: with wrapAxis x it is the X extent that counts", () => {
    const doc = bar("x");
    // 100 wide x 20 tall: nothing wraps in Y here, but 100 mm in X is fine too (under 157.08)...
    withRect(doc, 10, 30);
    expect(findings(doc)).toHaveLength(0);
    // ...and a rectangle 180 mm in X is not.
    const wide = bar("x");
    const r = wide.add(new RectEntity({ x: 10, y: 20 }, { x: 190, y: 60 }));
    wide.operations = [op({ entityIds: [r.id] })];
    expect(findings(wide)).toHaveLength(1);
  });

  it("covers a picture to carve too: a relief image taller than a turn overlaps itself", () => {
    const doc = bar();
    const img = doc.add(new RasterImageEntity("img1", { x: 20, y: 0 }, 100, 200));
    doc.operations = [op({ type: "engrave", entityIds: [img.id] })];
    expect(findings(doc)).toHaveLength(1);
  });
});

describe("and what must stay quiet", () => {
  it("exactly one turn round: a label that goes all the way round is the common intent", () => {
    expect(findings(withRect(bar(), 0, Math.PI * 50))).toHaveLength(0);
  });

  it("a shape that crosses the seam but is shorter than a turn simply wraps", () => {
    // y 100..200 runs to A 458° (past 360 at the seam), 100 mm of a 157.08 mm turn.
    expect(findings(withRect(bar(), 100, 200))).toHaveLength(0);
  });

  it("a deliberate spiral: an open path several turns long never touches its own start", () => {
    const doc = bar();
    const helix = doc.add(
      new PolylineEntity(
        [
          { x: 20, y: 0 },
          { x: 120, y: 400 },
        ],
        false,
      ),
    );
    doc.operations = [op({ type: "engrave", entityIds: [helix.id] })];
    expect(findings(doc)).toHaveLength(0);
  });

  it("a flat job: the same 180 mm rectangle raises nothing, because nothing wraps", () => {
    const flat = new CADDocument({ width: 200, height: 250 });
    flat.stockThickness = 10;
    // Rotary settings left over from before the machine type was changed: the file keeps them.
    // Without them the guard would be invisible (the defaults fit one turn to the canvas), so the
    // control is that, were this a rotary job, it WOULD be reported.
    flat.rotary = { axisWord: "A", diameter: 50, wrapAxis: "y" };
    withRect(flat, 10, 190);
    expect(flat.isRotary).toBe(false);
    expect(findings(flat)).toHaveLength(0);
    flat.machineKind = "mill-rotary";
    expect(findings(flat)).toHaveLength(1);
  });

  it("a toolpath that names nothing raises nothing", () => {
    const doc = bar();
    doc.operations = [op({ entityIds: [] })];
    expect(findings(doc)).toHaveLength(0);
  });
});

describe("the examples we ship", () => {
  // The rule only means anything if it has been run over what we ship: the spiral dowel is a rotary
  // example whose whole point is to run several turns, and it must not be told it overlaps itself.
  it("raise none of it", () => {
    const rotary: string[] = [];
    for (const f of readdirSync("examples").filter((n) => n.endsWith(".rcam"))) {
      const doc = new CADDocument({ width: 10, height: 10 });
      applyFile(doc, JSON.parse(readFileSync(`examples/${f}`, "utf8")) as RcamFile);
      if (doc.isRotary) rotary.push(f);
      expect(findings(doc), f).toEqual([]);
    }
    // Control: there ARE rotary examples, one of them the spiral, or the loop checked nothing.
    expect(rotary).toContain("rotary-spiral-dowel.rcam");
    expect(rotary.length).toBeGreaterThanOrEqual(2);
  });
});
