/**
 * Toolpath suggestions for a drawing the user drew themselves (see
 * src/generators/drawingSuggest.ts). Each rule is pinned on a small fixture, and
 * one invariant is pinned on every bundled example: every shape is either
 * proposed or skipped with a reason, exactly once.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { registerBundledFonts } from "../cli/core";
import { generateGCode } from "../src/cam/gcode";
import {
  DRILL_MAX_MM,
  type DrawingSuggestions,
  LETTERING_DEPTH_MM,
  suggestDrawingOps,
} from "../src/generators/drawingSuggest";
import { buildOp } from "../src/generators/suggestOps";
import { applyFile, parseRcam } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  LineEntity,
  PointEntity,
  PolylineEntity,
  TextEntity,
} from "../src/model/entities";

const here = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(here, "..", "examples");

beforeAll(() => {
  // Text contours need the bundled font before collectClosedLoops can read them.
  registerBundledFonts();
});

function square(doc: CADDocument, x: number, y: number, s: number) {
  return doc.add(
    new PolylineEntity(
      [
        { x, y },
        { x: x + s, y },
        { x: x + s, y: y + s },
        { x, y: y + s },
      ],
      true,
    ),
  );
}

function circle(doc: CADDocument, x: number, y: number, r: number) {
  return doc.add(new CircleEntity({ x, y }, r));
}

/** Every entity id the suggestion accounts for, across proposals and skips. */
function accountedFor(s: DrawingSuggestions): string[] {
  return [...s.ops.flatMap((o) => o.entityIds), ...s.skipped.flatMap((k) => k.entityIds)];
}

/** The ids a suggestion should account for: every cuttable entity in the drawing. */
function cuttableIds(doc: CADDocument): string[] {
  return doc.entities
    .filter((e) => !e.isConstruction && !(e instanceof PointEntity))
    .map((e) => e.id);
}

describe("outlines and holes", () => {
  test("a lone outline is cut through, with the usual tabs", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = square(doc, 10, 10, 50);

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([]);
    expect(s.ops).toHaveLength(1);
    const [op] = s.ops;
    expect(op.type).toBe("profile");
    expect(op.side).toBe("outside");
    expect(op.entityIds).toEqual([sq.id]);
    expect(op.depth).toBe(-doc.stockThickness);
    expect(op.tabs?.enabled).toBe(true);
  });

  test("a round hole is drilled at its own diameter, and drilled before the outline", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = square(doc, 10, 10, 50);
    const hole = circle(doc, 35, 35, 3.1);

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([]);
    // Inside-out: the hole is made while the part is still held by the sheet.
    expect(s.ops.map((o) => o.type)).toEqual(["drill", "profile"]);
    const [drill, outline] = s.ops;
    expect(drill.name).toBe("Hole ⌀6.2 — Drill");
    expect(drill.toolType).toBe("drill");
    expect(drill.diameter).toBeCloseTo(6.2);
    expect(drill.entityIds).toEqual([hole.id]);
    expect(drill.depth).toBe(-doc.stockThickness);
    expect(outline.entityIds).toEqual([sq.id]);
    // A drill bit and an end mill are different cutters, so they get different numbers.
    expect(drill.toolNumber).not.toBe(outline.toolNumber);
  });

  test("holes of one size are one toolpath, drilled before any part comes free", () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    const ids: string[] = [];
    for (const x of [10, 80]) {
      square(doc, x, 10, 50);
      for (const dx of [10, 40]) ids.push(circle(doc, x + dx, 20, 3.1).id);
    }
    const odd = circle(doc, 35, 40, 2);

    const s = suggestDrawingOps(doc);

    expect(s.ops.map((o) => o.type)).toEqual(["drill", "drill", "profile", "profile"]);
    const four = s.ops.find((o) => o.entityIds.length === 4)!;
    expect(four.name).toBe("4 holes ⌀6.2 — Drill");
    expect([...four.entityIds].sort()).toEqual([...ids].sort());
    const one = s.ops.find((o) => o.entityIds.includes(odd.id))!;
    expect(one.name).toBe("Hole ⌀4 — Drill");
    expect([...accountedFor(s)].sort()).toEqual([...cuttableIds(doc)].sort());
  });

  test("a hole too small for the default cutter is skipped with its reason, not shrunk", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = square(doc, 10, 10, 50);
    const tiny = square(doc, 30, 30, 3);

    const s = suggestDrawingOps(doc);

    expect(s.ops.map((o) => o.entityIds)).toEqual([[sq.id]]);
    expect(s.skipped).toEqual([{ entityIds: [tiny.id], reason: "tooSmall", diameter: 6 }]);
  });

  test("a hole the default cutter can enter is an inside profile, with no tabs", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = square(doc, 10, 10, 50);
    const window = square(doc, 25, 25, 20);

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([]);
    expect(s.ops).toHaveLength(2);
    const [inside, outline] = s.ops;
    expect(inside.type).toBe("profile");
    expect(inside.side).toBe("inside");
    expect(inside.entityIds).toEqual([window.id]);
    expect(inside.tabs).toBeUndefined();
    expect(outline.entityIds).toEqual([sq.id]);
  });

  test("a round hole up to DRILL_MAX_MM is drilled; a bigger one is cut as a profile", () => {
    expect(DRILL_MAX_MM).toBe(12);

    const doc = new CADDocument({ width: 200, height: 200 });
    square(doc, 0, 0, 100);
    const atLimit = circle(doc, 20, 20, DRILL_MAX_MM / 2);
    const past = circle(doc, 70, 70, DRILL_MAX_MM / 2 + 0.5);

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([]);
    const drill = s.ops.find((o) => o.type === "drill")!;
    expect(drill.entityIds).toEqual([atLimit.id]);
    const profile = s.ops.find((o) => o.side === "inside")!;
    expect(profile.entityIds).toEqual([past.id]);
  });

  test("a circle with nothing around it is a round part, cut out like an outline", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const disc = circle(doc, 50, 50, 20);

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([]);
    expect(s.ops).toHaveLength(1);
    expect(s.ops[0].type).toBe("profile");
    expect(s.ops[0].side).toBe("outside");
    expect(s.ops[0].entityIds).toEqual([disc.id]);
  });
});

describe("what the rules do not place", () => {
  test("a shape nested more than one level deep is skipped, the rest is still proposed", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const outer = square(doc, 0, 0, 80);
    const island = circle(doc, 40, 40, 20);
    const deep = circle(doc, 40, 40, 5);

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([{ entityIds: [deep.id], reason: "deep" }]);
    expect(s.ops.map((o) => o.entityIds).sort()).toEqual([[island.id], [outer.id]].sort());
  });

  test("a hole inside an outline an operation already cuts is skipped, so the cut order stays the user's", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = square(doc, 10, 10, 50);
    const hole = circle(doc, 35, 35, 3.1);
    const existing = buildOp(doc, { name: "Existing", kind: "profile-outside", depth: "through" }, [
      sq.id,
    ]);
    doc.operations.push(existing!);

    const s = suggestDrawingOps(doc);

    expect(s.ops).toEqual([]);
    expect(s.skipped).toEqual([{ entityIds: [hole.id], reason: "parentCut" }]);
  });

  test("a shape a toolpath already cuts is left alone, and not reported", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const sq = square(doc, 10, 10, 50);
    doc.operations.push(
      buildOp(doc, { name: "Existing", kind: "profile-outside", depth: "through" }, [sq.id])!,
    );

    const s = suggestDrawingOps(doc);

    expect(s.ops).toEqual([]);
    expect(s.skipped).toEqual([]);
  });

  test("open lines are skipped with a reason, not dropped", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 }));

    const s = suggestDrawingOps(doc);

    expect(s.ops).toEqual([]);
    expect(s.skipped).toEqual([{ entityIds: [line.id], reason: "open" }]);
  });

  test("lettering is V-carved as one operation per text shape", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    const text = doc.add(new TextEntity("Oo", "bundled-sans", 10, { x: 20, y: 20 }));

    const s = suggestDrawingOps(doc);

    expect(s.skipped).toEqual([]);
    expect(s.ops).toHaveLength(1);
    const [op] = s.ops;
    expect(op.name).toBe("Lettering 1 — V-carve");
    expect(op.type).toBe("vcarve");
    expect(op.toolType).toBe("v-bit");
    expect(op.vAngle).toBe(60);
    expect(op.depth).toBe(LETTERING_DEPTH_MM);
    expect(op.entityIds).toEqual([text.id]);
  });

  test("the lettering posts as a real cut, with nothing skipped", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.add(new TextEntity("Ag", "bundled-sans", 10, { x: 20, y: 20 }));

    const gcode = generateGCode(suggestDrawingOps(doc).ops, doc);

    expect(gcode).not.toMatch(/skipped/i);
    expect(gcode).toMatch(/G1/);
  });

  test("a laser document gets no suggestions: its job comes from its layers", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.machineKind = "laser";
    square(doc, 10, 10, 50);

    expect(suggestDrawingOps(doc)).toEqual({ ops: [], skipped: [] });
  });
});

describe("the invariant: every cuttable shape is proposed or skipped, exactly once", () => {
  test("a mixed drawing accounts for every shape once", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    square(doc, 0, 0, 120);
    circle(doc, 20, 20, 3);
    square(doc, 50, 50, 3);
    circle(doc, 90, 90, 25);
    circle(doc, 90, 90, 6);
    doc.add(new LineEntity({ x: 200, y: 0 }, { x: 210, y: 0 }));
    doc.add(new TextEntity("Ag", "bundled-sans", 10, { x: 200, y: 50 }));

    const s = suggestDrawingOps(doc);

    expect([...accountedFor(s)].sort()).toEqual([...cuttableIds(doc)].sort());
  });

  test("every bundled mill example accounts for every shape once, and posts without a skipped note", () => {
    const files = readdirSync(examplesDir).filter((f) => f.endsWith(".rcam"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const file = parseRcam(readFileSync(join(examplesDir, f), "utf8"));
      const doc = new CADDocument({ width: 100, height: 100 });
      applyFile(doc, file);
      // The rules are mill rules: a laser or tufting document is proposed nothing.
      if (doc.isLaser || doc.isTufting) continue;
      // Strip the example's own toolpaths: the question is what the rules propose
      // for the bare drawing, not whether they agree with a hand-made job.
      doc.operations = [];

      const s = suggestDrawingOps(doc);

      expect([...accountedFor(s)].sort(), f).toEqual([...cuttableIds(doc)].sort());
      if (s.ops.length > 0) {
        expect(generateGCode(s.ops, doc), f).not.toMatch(/skipped/i);
      }
    }
  });
});
