import { describe, expect, test } from "vitest";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity, TextEntity } from "../src/model/entities";

/**
 * Cutting a shape out is the last thing you do. An operation that runs after the
 * outline has already been severed is machining a part nothing is holding.
 *
 * Nothing else catches this: both operations are correct, the geometry is
 * identical and the G-code is valid — only the ORDER is unmachinable. So the
 * tests that matter are the ones that must NOT fire, because a check that
 * reports every ordinary job gets switched off and then guards nothing.
 */

const findings = (doc: CADDocument) =>
  lintGCode("", buildLintContext(doc)).filter((f) => f.code === "cut-free-before-finish");

function op(over: Partial<CAMOperation>): CAMOperation {
  return {
    ...DEFAULTS,
    id: `op-${Math.random().toString(36).slice(2, 8)}`,
    name: "op",
    type: "profile",
    side: "outside",
    entityIds: [],
    depth: -12,
    ...over,
  } as CAMOperation;
}

/** A 100x80 plate with a bore in the middle, on 12mm stock. */
function plateWithBore() {
  const doc = new CADDocument({ width: 400, height: 300 });
  doc.stockThickness = 12;
  const plate = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 130 }));
  const bore = doc.add(new CircleEntity({ x: 100, y: 90 }, 15));
  return { doc, plate, bore };
}

describe("the order that scraps the part", () => {
  test("an op that works inside a part already cut free is an error", () => {
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Cut outline", entityIds: [plate.id] }),
      op({ name: "Bore", side: "inside", entityIds: [bore.id] }),
    );
    const f = findings(doc);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("error");
    expect(f[0].message).toMatch(/"Bore" runs after "Cut outline"/);
    expect(f[0].entityIds).toEqual(expect.arrayContaining([plate.id, bore.id]));
  });

  test("the same two ops in the right order say nothing at all", () => {
    // The whole point. Bore first, cut free last — the ordinary job.
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Bore", side: "inside", entityIds: [bore.id] }),
      op({ name: "Cut outline", entityIds: [plate.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });

  test("tabs make it a warning, not an error", () => {
    // Still held by its tabs: it can flex, chatter or snap one loose, but it is
    // not the certain loss that an untabbed cutout is.
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({
        name: "Cut outline",
        entityIds: [plate.id],
        tabs: { enabled: true, count: 4, width: 10, height: 2 },
      }),
      op({ name: "Bore", side: "inside", entityIds: [bore.id] }),
    );
    const f = findings(doc);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].message).toMatch(/held only by its tabs/);
  });

  test("engraving a label after the cutout is caught too", () => {
    // Reached by simply adding the engrave op last, which is how I hit it.
    const { doc, plate } = plateWithBore();
    const label = doc.add(new TextEntity("RCAM", "roboto-regular", 6, { x: 80, y: 85 }));
    doc.operations.push(
      op({ name: "Cut outline", entityIds: [plate.id] }),
      op({ name: "Engrave label", type: "engrave", entityIds: [label.id] }),
    );
    expect(findings(doc).map((f) => f.severity)).toEqual(["error"]);
  });

  test("an INSIDE profile frees what is within it too", () => {
    // The case the first version of this check wrongly excluded, caught by
    // mutation: cutting an opening frees the slug, and machining inside that
    // slug afterwards is the same hazard as machining a freed part.
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Cut opening", side: "inside", entityIds: [plate.id] }),
      op({ name: "Bore the slug", side: "inside", entityIds: [bore.id] }),
    );
    expect(findings(doc).map((f) => f.severity)).toEqual(["error"]);
  });
});

describe("what it must stay quiet about", () => {
  test("a cut that does not go through leaves the part held", () => {
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Shallow outline", entityIds: [plate.id], depth: -4 }), // 12mm stock
      op({ name: "Bore", side: "inside", entityIds: [bore.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });

  test("a small bore's slug is waste — nothing is inside it to strand", () => {
    // Why the inside-profile case looks harmless most of the time: the slug a
    // bore frees has no geometry on it, so there is nothing to report.
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Bore", side: "inside", entityIds: [bore.id] }),
      op({ name: "Cut outline", entityIds: [plate.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });

  test("a later op on a DIFFERENT part, outside the freed one, is fine", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    doc.stockThickness = 12;
    const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 80 }));
    const b = doc.add(new RectEntity({ x: 200, y: 20 }, { x: 260, y: 80 }));
    const holeInB = doc.add(new CircleEntity({ x: 230, y: 50 }, 8));
    doc.operations.push(
      op({ name: "Cut A", entityIds: [a.id] }),
      op({ name: "Bore B", side: "inside", entityIds: [holeInB.id] }),
      op({ name: "Cut B", entityIds: [b.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });

  test("an op cutting the very outline that freed it is not its own victim", () => {
    const { doc, plate } = plateWithBore();
    doc.operations.push(
      op({ name: "Rough outline", entityIds: [plate.id] }),
      op({ name: "Finish outline", entityIds: [plate.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });

  test("hidden geometry is not cut, so it cannot be stranded", () => {
    const { doc, plate, bore } = plateWithBore();
    bore.visible = false;
    doc.operations.push(
      op({ name: "Cut outline", entityIds: [plate.id] }),
      op({ name: "Bore", side: "inside", entityIds: [bore.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });
});

describe("on a laser", () => {
  const laserDoc = () => {
    const { doc, plate, bore } = plateWithBore();
    doc.machineKind = "laser";
    return { doc, plate, bore };
  };

  test("a beam cut is through by definition — depth does not matter", () => {
    const { doc, plate, bore } = laserDoc();
    doc.operations.push(
      op({ name: "Cut outline", entityIds: [plate.id], depth: 0 }),
      op({ name: "Bore", side: "inside", entityIds: [bore.id], depth: 0 }),
    );
    expect(findings(doc).map((f) => f.severity)).toEqual(["error"]);
  });

  test("a score is not a cutout and frees nothing", () => {
    const { doc, plate, bore } = laserDoc();
    doc.operations.push(
      op({ name: "Fold line", type: "score", entityIds: [plate.id], depth: 0 }),
      op({ name: "Bore", side: "inside", entityIds: [bore.id], depth: 0 }),
    );
    expect(findings(doc)).toEqual([]);
  });
});

test("a cutout naming several shapes is ONE finding, highlighting all of them", () => {
  // The finger box reported its groove pocket four times over — once per panel
  // in the same cutout op. That is one mistake, and the kind of repetition that
  // gets a check switched off.
  const doc = new CADDocument({ width: 500, height: 400 });
  doc.stockThickness = 12;
  const panels = [0, 1, 2, 3].map((i) =>
    doc.add(new RectEntity({ x: 20 + i * 100, y: 20 }, { x: 100 + i * 100, y: 100 })),
  );
  const grooves = panels.map((_, i) =>
    doc.add(new RectEntity({ x: 40 + i * 100, y: 40 }, { x: 80 + i * 100, y: 50 })),
  );
  doc.operations.push(
    op({ name: "Cut panels", entityIds: panels.map((p) => p.id) }),
    op({ name: "Grooves", type: "pocket", entityIds: grooves.map((g) => g.id) }),
  );

  const f = findings(doc);
  expect(f).toHaveLength(1);
  // ...and it still points at every panel and groove involved, so the canvas
  // highlight is not narrowed to the first one by the deduplication.
  for (const e of [...panels, ...grooves]) expect(f[0].entityIds).toContain(e.id);
});

/**
 * The blind spot: an operation that names its geometry by REGION rather than by
 * entity.
 *
 * A pocket is the classic thing that must happen before the cutout, and a pocket
 * picked by flood-fill carries `entityIds: []` — its target lives in
 * `regions[].containingLoops`. The check read `later.entityIds` alone, so for
 * that whole op type it could never fire: `enclosure-lid` ships a pocket and a
 * tabbed profile, and reversing them produced no finding at all.
 *
 * `getAssociatedOperations` in cam/types.ts already knew an op's targets come
 * from three places — `entityIds`, `islandIds` and region loops. This check knew
 * about one.
 */
describe("ops that name their geometry by region", () => {
  test("a flood-filled pocket after the cutout is still caught", () => {
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Cut outline", entityIds: [plate.id] }),
      op({
        name: "Pocket",
        type: "pocket",
        side: "inside",
        entityIds: [],
        regions: [{ containingLoops: [[bore.id]] }],
        depth: -4,
      }),
    );
    const f = findings(doc);
    expect(f, "a region-targeted op is invisible to the order check").toHaveLength(1);
    expect(f[0].message).toMatch(/"Pocket" runs after "Cut outline"/);
  });

  test("an island-only op after the cutout is caught too", () => {
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({ name: "Cut outline", entityIds: [plate.id] }),
      op({
        name: "Clear around boss",
        type: "pocket",
        side: "inside",
        entityIds: [],
        islandIds: [bore.id],
        depth: -4,
      }),
    );
    expect(findings(doc)).toHaveLength(1);
  });

  test("the same pocket in the RIGHT order still says nothing", () => {
    // The control that keeps the fix from being "fire on everything".
    const { doc, plate, bore } = plateWithBore();
    doc.operations.push(
      op({
        name: "Pocket",
        type: "pocket",
        side: "inside",
        entityIds: [],
        regions: [{ containingLoops: [[bore.id]] }],
        depth: -4,
      }),
      op({ name: "Cut outline", entityIds: [plate.id] }),
    );
    expect(findings(doc)).toEqual([]);
  });
});

test("a straight line elsewhere is not stranded inside a bore (zero-area bounds)", () => {
  // A horizontal line's bounding box has no area, and a box with no area is
  // "inside" any loop by area arithmetic alone — so every axis-aligned line of
  // a later cutout read as stranded in every freed hole. Found re-nesting a
  // job: a panel drawn with the line tool, nowhere near the bore, raised this
  // ERROR.
  const { doc, plate, bore } = plateWithBore();
  const pts = [
    { x: 200, y: 50 },
    { x: 350, y: 50 },
    { x: 350, y: 90 },
    { x: 200, y: 90 },
  ];
  const panel = pts.map((p, i) => doc.add(new LineEntity({ ...p }, { ...pts[(i + 1) % 4] })).id);
  doc.operations.push(op({ name: "Bore", side: "inside", entityIds: [bore.id] }));
  doc.operations.push(op({ name: "Cutout", entityIds: [plate.id, ...panel] }));
  expect(findings(doc)).toEqual([]);
  // Control: a line INSIDE the bore is stranded — by the bore, and by the
  // plate around it — and both are still reported.
  const inBore = doc.add(new LineEntity({ x: 95, y: 90 }, { x: 105, y: 90 }));
  doc.operations.push(op({ name: "Score", type: "engrave", entityIds: [inBore.id], depth: -1 }));
  expect(findings(doc).map((f) => `${f.params?.freeing}>${f.params?.later}`)).toEqual([
    "Bore>Score",
    "Cutout>Score",
  ]);
});
