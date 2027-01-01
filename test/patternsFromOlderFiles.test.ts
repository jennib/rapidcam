/**
 * Designs saved by RapidCAM 3.4.0, opened now. The files in fixtures/patterns-3.4.0
 * were written by that version's code, and the positions below are the ones it cut.
 *
 * Every other pattern test builds its pattern with today's code, so none of them
 * noticed when a saved toolpath began to cut more, or fewer, of a pattern's copies.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { expandOpPatternTargets } from "../src/cam/patternExpand";
import { detachInstance } from "../src/cam/patternPlan";
import { parseRcam, applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import type { PatternDef } from "../src/model/patterns";
import { t } from "../src/i18n";
import { cantMoveReason } from "../src/tools/selectTool";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";

function open(name: string): CADDocument {
  const doc = new CADDocument({ width: 500, height: 500 });
  applyFile(doc, parseRcam(readFileSync(`test/fixtures/patterns-3.4.0/${name}.rcam`, "utf8")));
  return doc;
}
function reopen(doc: CADDocument): CADDocument {
  const again = new CADDocument({ width: 500, height: 500 });
  applyFile(again, JSON.parse(JSON.stringify(serializeDoc(doc, "again"))));
  return again;
}
/** The middle of every shape a toolpath cuts, in an order of their own. */
function cuts(doc: CADDocument, index = 0): string[] {
  const op = expandOpPatternTargets(doc.operations[index], doc);
  const ids = op.regions?.length
    ? op.regions.flatMap((r) => r.containingLoops.flat())
    : op.entityIds;
  return ids.map((id) => middle(doc, id)).sort();
}
function middle(doc: CADDocument, id: string): string {
  const { min, max } = doc.entities.find((e) => e.id === id)!.bounds();
  return `${Math.round((min.x + max.x) / 2)},${Math.round((min.y + max.y) / 2)}`;
}
function circles(doc: CADDocument): string[] {
  return doc.entities.filter((e) => e.type === "circle").map((e) => middle(doc, e.id));
}
function coordinator(doc: CADDocument): { solver: SolveCoordinator; stale: () => number } {
  let stale = 0;
  const sinks = new Proxy({} as SolveSinks, {
    get: (_target, name) => (_ids: unknown, count: number) => {
      if (name === "publishPatternStaleness") stale = count;
    },
  });
  const solver = new SolveCoordinator(doc, sinks);
  return { solver, stale: () => stale };
}

describe("a pattern from an older file", () => {
  it("keeps cutting the shape that no other toolpath cuts", () => {
    const doc = open("one-of-two-holes");
    const was = ["100,20", "140,20", "160,20", "20,20", "40,20", "80,20"];
    expect(cuts(doc)).toEqual(was);
    expect(cuts(reopen(doc))).toEqual(was);
  });

  it("does so in a honeycomb pattern too", () => {
    const doc = open("hex-one-of-two");
    expect(cuts(doc)).toHaveLength(8);
    expect(cuts(reopen(doc))).toHaveLength(8);
  });

  it("leaves a shape with a toolpath of its own to that toolpath", () => {
    // 3.4.0 cut the outline as a pocket here: the fault the new rule was made for.
    const doc = open("outline-and-pocket");
    expect(cuts(doc, 0)).toEqual(["143,23", "23,23", "83,23"]);
    expect(cuts(doc, 1)).toEqual(["145,25", "25,25", "85,25"]);
  });

  it("cuts a picked area only where it was picked, until told to follow", () => {
    const doc = open("picked-area");
    expect(cuts(doc)).toEqual(["25,25"]);
    doc.operations[0].followPattern = undefined; // the box is ticked
    expect(cuts(doc)).toHaveLength(3);
    expect(cuts(reopen(doc))).toHaveLength(3); // and the choice is kept
  });

  it("does not add to what a toolpath cuts in a file saved since", () => {
    for (const name of ["one-of-two-holes", "hex-one-of-two"]) {
      const doc = open(name);
      doc.operations[0].entityIds = [doc.patterns[0].sourceIds[0]];
      const one = cuts(doc);
      expect(one).toHaveLength(name === "one-of-two-holes" ? 3 : 4);
      expect(cuts(reopen(doc))).toEqual(one);
    }
  });
});

describe("the reason a linked copy does not move", () => {
  it("names the master, not a constraint that is not there", () => {
    const doc = open("one-of-two-holes");
    const [pat] = doc.patterns;
    const pick = (id: string) => {
      for (const e of doc.entities) e.selected = e.id === id;
    };
    pick(pat.instanceIds[0][0]);
    expect(cantMoveReason(doc)).toBe(t("patterns.copyFollowsMaster"));
    pick(pat.sourceIds[0]);
    expect(cantMoveReason(doc)).toBe(t("appMsgs.cantMoveFullyConstrained"));
  });
});

describe("a master that was moved in an older file, without regenerating", () => {
  const was = ["20,45", "80,20", "140,20"];

  it("leaves the copies where they are, and can be exported", () => {
    const doc = open("master-moved");
    const { solver, stale } = coordinator(doc);
    solver.run();
    expect(circles(doc)).toEqual(was);
    expect(stale()).toBe(1); // still said in the status bar, as it was
    expect(() => generateGCode(doc.operations, doc)).not.toThrow();
  });

  it("does so after saving, and after a copy is made independent", () => {
    const doc = reopen(open("master-moved"));
    detachInstance(doc, doc.patterns[0], 0);
    coordinator(doc).solver.run();
    expect(circles(doc)).toEqual(was);
  });

  it("can be exported without its boundary, as it could be then", () => {
    const file = parseRcam(readFileSync("test/fixtures/patterns-3.4.0/master-moved.rcam", "utf8"));
    (file.patterns as PatternDef[])[0].boundaryId = "deleted";
    const doc = new CADDocument({ width: 500, height: 500 });
    applyFile(doc, file);
    const { solver, stale } = coordinator(doc);
    solver.run();
    expect(circles(doc)).toEqual(was);
    expect(stale()).toBe(1);
    expect(() => generateGCode(doc.operations, doc)).not.toThrow();
  });

  it("moves the copies on Regenerate, and links them from then on", () => {
    const doc = open("master-moved");
    const { solver, stale } = coordinator(doc);
    solver.run();
    solver.regenerateStale();
    expect(circles(doc)).toEqual(["20,45", "80,45", "140,45"]);
    expect(stale()).toBe(0);
    doc.entities.find((e) => e.id === doc.patterns[0].sourceIds[0])!.translate({ x: 0, y: 5 });
    solver.run();
    expect(circles(doc)).toEqual(["20,50", "80,50", "140,50"]);
  });
});
