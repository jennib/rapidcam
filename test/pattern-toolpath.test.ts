/**
 * Phase 2: CAM toolpaths follow patterns.
 *
 * An operation that references any member of a pattern is expanded to cover the
 * corresponding source family at toolpath/preview time, so the cut tracks the instance count
 * as it grows or shrinks.
 */

import { describe, it, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import {
  createLinearPattern,
  regenerateLinearPattern,
  createCircularPattern,
  createHexPattern,
} from "../src/model/patternEngine";
import { expandOpPatternTargets, opPatternTargetCount } from "../src/cam/patternExpand";
import { CamHighlighter } from "../src/ui/camBar/camHighlighter";
import { generateGCode } from "../src/cam/gcode";
import { scanParts } from "../src/cam/nest/nestDoc";
import type { CAMOperation } from "../src/cam/types";
import { applyFile, serializeDoc } from "../src/io/fileio";
import type { LinearPatternParams } from "../src/model/patterns";

function lin(countX: number): LinearPatternParams {
  return { countX, countY: 1, spacingX: 30, spacingY: 30 };
}
function drillOp(entityIds: string[]): CAMOperation {
  return {
    id: "op1",
    name: "Drill",
    type: "drill",
    entityIds,
    side: "outside",
    toolType: "drill",
    toolNumber: 1,
    diameter: 3,
    feedrate: 800,
    plungeRate: 250,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 2,
    stepover: 0.4,
  };
}
function freshDoc(): CADDocument {
  return new CADDocument({ width: 500, height: 500 });
}

describe("CAM ops follow patterns", () => {
  it("keeps a deleted drill instance out of the program after save and reopen", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 10, y: 10 }, 3));
    const pat = createLinearPattern(doc, [src.id], lin(3));
    doc.operations.push(drillOp([src.id]));
    const [middle, last] = pat.instanceIds.flat();
    doc.entities.find((e) => e.id === middle)!.selected = true;
    doc.removeSelected();
    const before = generateGCode(doc.operations, doc);
    expect(before).not.toContain("X40");
    expect(before).toContain("X70");
    const loaded = freshDoc();
    applyFile(loaded, JSON.parse(JSON.stringify(serializeDoc(doc, "deleted"))));
    expect(loaded.entities.some((e) => e.id === middle)).toBe(false);
    expect(loaded.operations[0].entityIds).toEqual([src.id, last]);
    expect(generateGCode(loaded.operations, loaded)).toEqual(before);
  });

  it("preserves a keyed gap already saved by an older release", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 10, y: 10 }, 3));
    const pat = createLinearPattern(doc, [src.id], lin(3));
    doc.operations.push(drillOp([src.id]));
    const [missing] = pat.instanceIds.shift()!;
    pat.instanceKeys!.shift();
    doc.remove(missing);
    const loaded = freshDoc();
    applyFile(loaded, JSON.parse(JSON.stringify(serializeDoc(doc, "gap"))));
    expect(loaded.patterns).toHaveLength(0);
    const program = generateGCode(loaded.operations, loaded);
    expect(program).not.toContain("X40");
    expect(program).toContain("X70");
  });

  it("keeps a drill reached through another pattern when the downstream pattern dissolves", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 10, y: 10 }, 3));
    const parent = createLinearPattern(doc, [src.id], lin(2));
    const child = createLinearPattern(doc, parent.instanceIds[0], { ...lin(2), spacingX: 100 });
    doc.operations.push(drillOp([src.id]));
    expect(generateGCode(doc.operations, doc)).toContain("X140");
    doc.removePattern(child.id);
    expect(doc.entities.some((e) => e.id === child.instanceIds[0][0])).toBe(true);
    expect(generateGCode(doc.operations, doc)).toContain("X140");
  });

  it("keeps linked faces and islands separate without pinning unrelated copies", () => {
    const doc = freshDoc();
    const [outer, inner, other] = [9, 3, 1].map((r) => doc.add(new CircleEntity({ x: 10, y: 10 }, r)).id);
    const parent = createLinearPattern(doc, [outer, inner], lin(2));
    const child = createLinearPattern(doc, parent.instanceIds[0], { ...lin(2), spacingX: 100 });
    createLinearPattern(doc, [other], lin(2));
    const pocket: CAMOperation = { ...drillOp([outer, other]), type: "pocket", islandIds: [inner] };
    const face: CAMOperation = {
      ...drillOp([]),
      id: "face",
      type: "pocket",
      regions: [{ containingLoops: [[outer], [inner]] }],
    };
    const fixed = { ...drillOp([outer]), id: "fixed", followPattern: false };
    doc.operations.push(pocket, face, fixed);
    const before = expandOpPatternTargets(face, doc).regions;
    doc.removePattern(child.id);
    expect(expandOpPatternTargets(face, doc).regions).toEqual(before);
    expect(before).toHaveLength(3);
    expect(pocket.entityIds).toEqual([outer, other, parent.instanceIds[0][0], child.instanceIds[0][0]]);
    expect(pocket.islandIds).toEqual([inner, parent.instanceIds[0][1], child.instanceIds[0][1]]);
    expect(fixed.entityIds).toEqual([outer]);
  });

  it("recognizes the same two nested parts for inherited and explicit outside profiles", () => {
    const doc = freshDoc();
    doc.add(new RectEntity({ x: 5, y: 5 }, { x: 155, y: 95 }));
    const part = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 40, y: 40 }));
    const pat = createLinearPattern(doc, [part.id], lin(2));
    const op: CAMOperation = { ...drillOp([part.id]), type: "profile", toolType: "end-mill" };
    doc.operations.push(op);
    expect(scanParts(doc).parts).toHaveLength(2);
    expect(op.entityIds).toEqual([part.id]);
    op.followPattern = false;
    expect(scanParts(doc).parts).toHaveLength(1);
    op.entityIds.push(...pat.instanceIds.flat());
    expect(scanParts(doc).parts).toHaveLength(2);
  });

  it("expands an op that references only the pattern source to all instances", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(3)); // 2 instances
    const resolved = expandOpPatternTargets(drillOp([src.id]), doc);
    expect([...resolved.entityIds].sort()).toEqual([src.id, ...pat.instanceIds.flat()].sort());
  });

  it("follows the count when the pattern grows", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(3));
    const op = drillOp([src.id, ...pat.instanceIds.flat()]); // 3 holes
    expect(expandOpPatternTargets(op, doc).entityIds.length).toBe(3);

    regenerateLinearPattern(doc, pat, lin(6)); // count -> 6
    expect(expandOpPatternTargets(op, doc).entityIds.length).toBe(6); // automatically
  });

  it("follows the count when the pattern shrinks (op refs pruned on regen)", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    const pat = createLinearPattern(doc, [src.id], lin(6)); // 5 instances
    const op = drillOp([src.id, ...pat.instanceIds.flat()]); // 6 holes
    doc.operations.push(op); // so pruneReferences can clean it on regen
    expect(expandOpPatternTargets(op, doc).entityIds.length).toBe(6);

    regenerateLinearPattern(doc, pat, lin(3)); // count -> 3; tail instances removed
    expect(expandOpPatternTargets(op, doc).entityIds.length).toBe(3); // dangling refs gone
  });

  it("generateGCode drills every instance and follows the count end to end", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5)); // origin left/front -> X = hole x
    const pat = createLinearPattern(doc, [src.id], lin(3)); // holes at x = 0, 30, 60
    doc.operations.push(drillOp([src.id])); // op references only the master

    const g3 = generateGCode(doc.operations, doc);
    expect(g3).not.toContain("X150"); // no 6th hole yet

    regenerateLinearPattern(doc, pat, lin(6)); // holes at x = 0..150
    const g6 = generateGCode(doc.operations, doc);
    expect(g6).toContain("X150"); // the new holes are drilled automatically
  });

  it("does not expand an op that opted out with followPattern:false", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    createLinearPattern(doc, [src.id], lin(3));
    const op = { ...drillOp([src.id]), followPattern: false as const };
    expect(expandOpPatternTargets(op, doc)).toBe(op); // unchanged — cuts only the master
  });

  it("reports the pattern member count for the UI hint", () => {
    const doc = freshDoc();
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    createLinearPattern(doc, [src.id], lin(3)); // source + 2 instances = 3 members
    expect(opPatternTargetCount(drillOp([src.id]), doc)).toBe(3);
    expect(opPatternTargetCount(drillOp(["nope"]), doc)).toBe(0);
  });

  it("leaves an op that references no pattern member unchanged", () => {
    const doc = freshDoc();
    const lone = doc.add(new CircleEntity({ x: 200, y: 200 }, 5));
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 5));
    createLinearPattern(doc, [src.id], lin(3));
    const op = drillOp([lone.id]);
    expect(expandOpPatternTargets(op, doc)).toBe(op); // same reference, untouched
  });
});

/** Same mixed-operation motif as the drawer-front/back report. */
function drawer() {
  const doc = new CADDocument({ width: 1219.2, height: 2438.4 });
  doc.stockThickness = 12;
  const outline = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 519.0998, y: 165.1 }));
  const groove = doc.add(
    new PolylineEntity(
      [
        { x: 5.08, y: 12.7 },
        { x: 514.0198, y: 12.7 },
        { x: 514.0198, y: 19.05 },
        { x: 5.08, y: 19.05 },
      ],
      true,
    ),
  );
  doc.operations = [
    {
      ...drillOp([groove.id]),
      id: "pocket",
      name: "Groove",
      type: "pocket",
      toolType: "end-mill",
      diameter: 3.175,
      depth: -6,
      cornerStyle: "dogbone",
      pocketStrategy: "offset",
    },
    {
      ...drillOp([outline.id]),
      id: "profile",
      name: "Outline",
      type: "profile",
      toolType: "end-mill",
      diameter: 3.175,
      depth: -13.2,
      tabs: { enabled: true, count: 4, width: 9.175, height: 3 },
    },
  ];
  return { doc, outline, groove };
}
const drawerRow = (countY: number): LinearPatternParams => ({
  countX: 1,
  countY,
  spacingX: 0,
  spacingY: 177.8,
});

function expectDrawerTargets(doc: CADDocument) {
  const pat = doc.patterns[0];
  const outlines = [pat.sourceIds[0], ...pat.instanceIds.map((row) => row[0])];
  const grooves = [pat.sourceIds[1], ...pat.instanceIds.map((row) => row[1])];
  expect(expandOpPatternTargets(doc.operations[0], doc)).toEqual({
    ...doc.operations[0],
    entityIds: grooves,
  });
  expect(expandOpPatternTargets(doc.operations[1], doc)).toEqual({
    ...doc.operations[1],
    entityIds: outlines,
  });
  expect(opPatternTargetCount(doc.operations[0], doc)).toBe(grooves.length);
  // Generated toolpaths must match the manually assigned, non-pattern-following targets.
  const explicit = doc.operations.map((op, i) => ({
    ...op,
    entityIds: i === 0 ? grooves : outlines,
    followPattern: false,
  }));
  expect(generateGCode(doc.operations, doc)).toEqual(generateGCode(explicit, doc));
}

describe("mixed pocket/profile patterns", () => {
  it("never cross-assigns the drawer groove and outline, including after count changes and reopening", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(2));
    expectDrawerTargets(doc);
    const before = doc.snapshot();
    regenerateLinearPattern(doc, pat, drawerRow(4));
    expectDrawerTargets(doc);
    const after = doc.snapshot();
    doc.restore(before);
    expectDrawerTargets(doc);
    doc.restore(after);
    expectDrawerTargets(doc);
    const loaded = freshDoc();
    applyFile(loaded, JSON.parse(JSON.stringify(serializeDoc(doc, "drawer"))));
    expectDrawerTargets(loaded);
    regenerateLinearPattern(loaded, loaded.patterns[0], drawerRow(2));
    expectDrawerTargets(loaded);
  });

  it("highlights the actual groove copies and no outlines", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    new CamHighlighter(doc).highlightOp("pocket");
    expect(doc.toolpathHighlightIds).toEqual(
      new Set([groove.id, ...pat.instanceIds.map((r) => r[1])]),
    );
  });

  it("preserves both families when only one of two explicit targets disappears", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    doc.operations[0].entityIds = [outline.id, pat.instanceIds[1][1]];
    regenerateLinearPattern(doc, pat, drawerRow(2));
    expect(doc.operations[0].entityIds).toEqual([outline.id, groove.id]);
  });

  it("only materializes corresponding copies when a pattern is removed", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    const copies = pat.instanceIds.map((row) => [...row]);
    doc.removePattern(pat.id);
    expect(doc.operations[0].entityIds).toEqual([groove.id, ...copies.map((r) => r[1])]);
    expect(doc.operations[1].entityIds).toEqual([outline.id, ...copies.map((r) => r[0])]);
  });

  it("does not shift CAM roles after a member of an instance is deleted", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    const copies = pat.instanceIds.map((row) => [...row]);
    doc.remove(copies[0][0]);
    expect(doc.patterns).toHaveLength(0);
    expect(doc.operations[0].entityIds).toEqual([groove.id, copies[0][1], copies[1][1]]);
    expect(doc.operations[1].entityIds).toEqual([outline.id, copies[1][0]]);
  });

  it("expands islands separately from boundaries and honors opt-out", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    const op = { ...doc.operations[0], entityIds: [outline.id], islandIds: [groove.id] };
    expect(expandOpPatternTargets(op, doc)).toEqual({
      ...op,
      entityIds: [outline.id, ...pat.instanceIds.map((r) => r[0])],
      islandIds: [groove.id, ...pat.instanceIds.map((r) => r[1])],
    });
    const literal = { ...op, followPattern: false };
    expect(expandOpPatternTargets(literal, doc)).toBe(literal);
  });

  it("uses the same corresponding-source rule for circular and hex patterns", () => {
    for (const kind of ["circular", "hex"] as const) {
      const { doc, outline, groove } = drawer();
      const sources = [outline.id, groove.id];
      const pat =
        kind === "circular"
          ? createCircularPattern(doc, sources, {
              count: 4,
              cx: 600,
              cy: 600,
              totalAngle: Math.PI * 2,
            })
          : createHexPattern(doc, sources, { cols: 2, rows: 2, spacing: 600, orientation: "row" });
      expect(expandOpPatternTargets(doc.operations[0], doc).entityIds).toEqual([
        groove.id,
        ...pat.instanceIds.map((r) => r[1]),
      ]);
    }
  });
});

describe("picked regions follow corresponding pattern faces", () => {
  it("repeats the drawer groove as a complete face, including on resize and save/reopen", () => {
    const { doc, outline, groove } = drawer();
    const op = doc.operations[0];
    op.entityIds = [];
    op.regions = [{ containingLoops: [[outline.id], [groove.id]] }];
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    const verify = (d: CADDocument) => {
      const p = d.patterns[0];
      const refs = [p.sourceIds, ...p.instanceIds].map((row) => ({
        containingLoops: [[row[0]], [row[1]]],
      }));
      const actual = expandOpPatternTargets(d.operations[0], d);
      expect(actual.regions).toEqual(refs);
      expect(opPatternTargetCount(d.operations[0], d)).toBe(refs.length);
      expect(generateGCode(d.operations, d)).toEqual(
        generateGCode(
          [{ ...d.operations[0], regions: refs, followPattern: false }, d.operations[1]],
          d,
        ),
      );
    };
    verify(doc);
    regenerateLinearPattern(doc, pat, drawerRow(4));
    verify(doc);
    const loaded = freshDoc();
    applyFile(loaded, JSON.parse(JSON.stringify(serializeDoc(doc, "regions"))));
    verify(loaded);
    regenerateLinearPattern(loaded, loaded.patterns[0], drawerRow(2));
    verify(loaded);
  });

  it("reanchors a picked copy that is removed by shrinking the pattern", () => {
    const { doc, outline, groove } = drawer();
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    const op = doc.operations[0];
    op.entityIds = [];
    op.regions = [{ containingLoops: pat.instanceIds[1].map((id) => [id]) }];
    regenerateLinearPattern(doc, pat, drawerRow(2));
    expect(op.regions).toEqual([{ containingLoops: [[outline.id], [groove.id]] }]);
    expect(expandOpPatternTargets(op, doc).regions).toHaveLength(2);
    doc.removePattern(pat.id);
    expect(op.regions).toHaveLength(2);
  });

  it("retains a fixed enclosing panel and honors explicit opt-out", () => {
    const { doc, outline, groove } = drawer();
    const panel = doc.add(new RectEntity({ x: -10, y: -10 }, { x: 600, y: 1000 }));
    const pat = createLinearPattern(doc, [outline.id, groove.id], drawerRow(3));
    const op = {
      ...doc.operations[0],
      entityIds: [],
      regions: [{ containingLoops: [[panel.id], [groove.id]] }],
    };
    expect(expandOpPatternTargets(op, doc).regions).toEqual(
      [groove.id, ...pat.instanceIds.map((r) => r[1])].map((id) => ({
        containingLoops: [[panel.id], [id]],
      })),
    );
    const literal = { ...op, followPattern: false };
    expect(expandOpPatternTargets(literal, doc)).toBe(literal);
  });

  it("does not invent intersections of separately patterned boundaries or partially patterned loops", () => {
    const { doc, outline, groove } = drawer();
    const outerPattern = createLinearPattern(doc, [outline.id], drawerRow(3));
    createLinearPattern(doc, [groove.id], drawerRow(3));
    const op = {
      ...doc.operations[0],
      entityIds: [],
      regions: [{ containingLoops: [[outline.id], [groove.id]] }],
    };
    expect(expandOpPatternTargets(op, doc)).toBe(op);
    const partial = { ...op, regions: [{ containingLoops: [[outline.id, groove.id]] }] };
    expect(expandOpPatternTargets(partial, doc)).toBe(partial);
    doc.operations = [op];
    doc.removePattern(outerPattern.id);
    expect(op.regions).toHaveLength(1);
  });
});
