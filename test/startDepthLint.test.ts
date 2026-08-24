/**
 * The pre-flight checks around start depth.
 *
 * `air-cut` is the one that matters: it is the fault that motivated the whole
 * feature, and it is invisible to every other check — the program is valid
 * G-code, the toolpath is a real toolpath, and the part comes off blank.
 */

import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

const op = (over: Partial<CAMOperation> & { id: string }): CAMOperation => ({
  name: over.id,
  type: "pocket",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 1.5,
  stepover: 0.4,
  ...over,
});

/** Lint a document end to end, the way the pre-flight dialog does. */
const lint = (doc: CADDocument): { code: string; severity: string; message: string }[] =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
const codes = (doc: CADDocument): string[] => lint(doc).map((f) => f.code);

/** A 100x100x10 blank with a pocket over [10,90] cut to -3, plus an inner rect. */
const scene = () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  const floor = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
  const inner = doc.add(new RectEntity({ x: 30, y: 30 }, { x: 70, y: 70 }));
  const pocket = op({ id: "p", name: "Pocket 1", entityIds: [floor.id], depth: -3 });
  return { doc, pocket, inner };
};

describe("air-cut", () => {
  it("catches an engrave that runs entirely inside a pocket's cleared air", () => {
    const { doc, pocket, inner } = scene();
    doc.operations.push(
      pocket,
      op({ id: "e", name: "Engrave 1", type: "engrave", entityIds: [inner.id], depth: -1 }),
    );
    const f = lint(doc).find((x) => x.code === "air-cut")!;
    expect(f).toBeDefined();
    expect(f.severity).toBe("warning");
    // The message has to carry the number the user must type, and the name of
    // the op that put the floor there — a bare "this cuts air" is not actionable.
    expect(f.message).toContain('"Engrave 1" cuts nothing');
    expect(f.message).toContain('"Pocket 1"');
    expect(f.message).toContain("3mm");
  });

  it("stays silent once the start depth is set to that floor", () => {
    const { doc, pocket, inner } = scene();
    doc.operations.push(
      pocket,
      op({
        id: "e",
        name: "Engrave 1",
        type: "engrave",
        entityIds: [inner.id],
        depth: -4,
        startDepth: -3,
      }),
    );
    expect(codes(doc)).not.toContain("air-cut");
  });

  it("says how much air a partly-wasted cut wastes, without calling it useless", () => {
    // Deeper than the floor, so it does cut — it just wastes the first 3mm.
    const { doc, pocket, inner } = scene();
    doc.operations.push(pocket, op({ id: "d", name: "Deep 1", entityIds: [inner.id], depth: -6 }));
    const f = lint(doc).find((x) => x.code === "air-cut")!;
    expect(f.message).toContain("its first 3mm cuts air");
    expect(f.message).not.toContain("cuts nothing");
  });

  it("does not fire on an ordinary program", () => {
    // Positive control for every silence above: this document lints clean, so
    // the "not.toContain" assertions are about the check and not about the
    // linter never running.
    const { doc, pocket, inner } = scene();
    doc.operations.push(pocket, op({ id: "x", entityIds: [inner.id], depth: -6, startDepth: -3 }));
    expect(codes(doc)).not.toContain("air-cut");
    expect(codes(doc)).not.toContain("start-depth-solid");
    expect(codes(doc)).not.toContain("start-depth-past-depth");
  });

  it("leaves a first operation alone", () => {
    const { doc, pocket } = scene();
    doc.operations.push(pocket);
    expect(codes(doc)).not.toContain("air-cut");
  });
});

describe("start-depth faults", () => {
  it("errors when the start is at or past the depth", () => {
    const { doc, inner } = scene();
    doc.operations.push(
      op({ id: "z", name: "Zero 1", entityIds: [inner.id], depth: -3, startDepth: -3 }),
    );
    const f = lint(doc).find((x) => x.code === "start-depth-past-depth")!;
    expect(f.severity).toBe("error");
    expect(f.message).toContain("nothing between them to cut");
  });

  it("errors when the field is set on a toolpath that ignores it", () => {
    const { doc, inner } = scene();
    doc.operations.push(
      op({ id: "i", name: "Inlay 1", type: "inlay", entityIds: [inner.id], startDepth: -3 }),
    );
    const f = lint(doc).find((x) => x.code === "start-depth-unsupported")!;
    expect(f.severity).toBe("error");
    expect(f.message).toContain("does not use one");
  });

  it("warns when the start depth plunges through solid stock", () => {
    const { doc, inner } = scene();
    // No pocket before it — the material it is told to begin below is all there.
    doc.operations.push(
      op({ id: "s", name: "Solid 1", entityIds: [inner.id], depth: -6, startDepth: -3 }),
    );
    const f = lint(doc).find((x) => x.code === "start-depth-solid")!;
    expect(f.severity).toBe("warning");
    expect(f.message).toContain("still solid");
  });

  it("warns when only part of the footprint is over the cleared floor", () => {
    // Straddles the pocket rim: half over the -3 floor, half over standing stock.
    const doc = new CADDocument({ width: 100, height: 100 });
    const floor = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
    const straddle = doc.add(new RectEntity({ x: 70, y: 40 }, { x: 99, y: 60 }));
    doc.operations.push(
      op({ id: "p", name: "Pocket 1", entityIds: [floor.id], depth: -3 }),
      op({ id: "r", name: "Rim 1", entityIds: [straddle.id], depth: -6, startDepth: -3 }),
    );
    expect(codes(doc)).toContain("start-depth-solid");
  });
});
