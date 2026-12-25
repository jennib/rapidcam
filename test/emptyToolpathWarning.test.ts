/**
 * A toolpath that removes no material must SAY so — the 3-D preview is faithful,
 * so an empty op draws nothing, and nothing is exactly what a broken preview
 * draws too. Reported from the real design that found this: a ⌀6mm keyring hole
 * pocketed with a ⌀6mm end mill.
 *
 * The three surfaces this guards share one derivation each, deliberately:
 *   - `regionReach`          — the picker row, as you choose the area
 *   - `checkOpMachinability` — the op dialog, as you pick the bit
 *   - `HeightMap.silentOpIds`— the preview, measured off the field it drew
 */
import { expect, test } from "vitest";
import { checkMachinability, checkOpMachinability, regionReach } from "../src/cam/machinability";
import { collectClosedLoops } from "../src/cam/loops";
import { resolveRegion } from "../src/cam/regions";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS, type RegionRef, OP_EXPECTED_TO_CUT } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * The reported design, reduced: a 60×24 tag with a ⌀6 keyring hole. The pocket
 * names BOTH loops as containing, which is the intersection — the hole itself.
 */
interface Tag {
  doc: CADDocument;
  /** The face inside BOTH loops — the intersection, i.e. the keyring hole. */
  holeRef: RegionRef;
  /** The face inside the rectangle only, with the hole as an island. */
  bodyRef: RegionRef;
  ids: string[];
}

function tagDoc(): Tag {
  const doc = new CADDocument({ width: 90, height: 50 });
  doc.stockThickness = 3;
  const body = new RectEntity({ x: 15, y: 12 }, { x: 75, y: 36 });
  const hole = new CircleEntity({ x: 25, y: 24 }, 3);
  doc.entities.push(body, hole);
  return {
    doc,
    holeRef: { containingLoops: [[body.id], [hole.id]] },
    bodyRef: { containingLoops: [[body.id]] },
    ids: [body.id, hole.id],
  };
}

function pocket(tag: Tag, regions: RegionRef[], diameter: number): CAMOperation {
  return {
    ...DEFAULTS,
    id: "cam-pocket-1",
    name: "Pocket 1",
    type: "pocket",
    side: "outside",
    entityIds: tag.ids,
    regions,
    toolType: "end-mill",
    diameter,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    pocketStrategy: "offset",
  };
}

/** The two faces the refs name, so the reach assertions are about real geometry. */
function faces(doc: CADDocument, ref: RegionRef) {
  const region = resolveRegion(ref, collectClosedLoops(doc.entities));
  if (!region) throw new Error("region did not resolve — the fixture is wrong, not the code");
  return region;
}

test("the stored ref names the ⌀6 hole, not the tag body", () => {
  const tag = tagDoc();
  const { doc, holeRef, bodyRef } = tag;
  const hole = faces(doc, holeRef);
  const xs = hole.outer.map((p) => p.x);
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6, 1);
  expect(hole.holes).toHaveLength(0);

  // Positive control: the body ref really is the big face, so a "too small"
  // verdict below is about the tool, not about every region resolving small.
  const bodyXs = faces(doc, bodyRef).outer.map((p) => p.x);
  expect(Math.max(...bodyXs) - Math.min(...bodyXs)).toBeCloseTo(60, 1);
});

test("regionReach: a ⌀6 bit cannot enter the ⌀6 hole, a ⌀3 bit can", () => {
  const tag = tagDoc();
  const { doc, holeRef } = tag;
  const hole = faces(doc, holeRef);
  expect(regionReach(hole.outer, hole.holes, 6)).toBe("dead");
  // Control: the same face with a bit that fits is NOT flagged, so the warning
  // cannot be a constant "dead" that happens to read correctly.
  expect(regionReach(hole.outer, hole.holes, 3)).toBe("ok");
});

test("regionReach: the tag body is cuttable by the same ⌀6 bit", () => {
  const tag = tagDoc();
  const { doc, bodyRef } = tag;
  const body = faces(doc, bodyRef);
  expect(regionReach(body.outer, body.holes, 6)).toBe("ok");
});

test("checkOpMachinability names the op and the bit that cannot reach it", () => {
  const tag = tagDoc();
  const { doc, holeRef } = tag;
  const op = pocket(tag, [holeRef], 6);
  const findings = checkOpMachinability(doc, op);
  expect(findings).toHaveLength(1);
  expect(findings[0].code).toBe("unreachable-features");
  expect(findings[0].message).toContain("the toolpath will be empty");
  expect(findings[0].message).toContain("⌀6 mm");
  // The op id is what lets the preview and the op list attribute a finding
  // without parsing the name back out of the sentence.
  expect(findings[0].opId).toBe("cam-pocket-1");
  expect(checkOpMachinability(doc, pocket(tag, [holeRef], 3))).toHaveLength(0);
});

test("checkOpMachinability is reached through checkMachinability unchanged", () => {
  // The per-op split must not have dropped anything from the doc-level entry
  // point the pre-flight dialog still calls.
  const tag = tagDoc();
  const { doc, holeRef } = tag;
  doc.operations.push(pocket(tag, [holeRef], 6));
  const viaDoc = checkMachinability(doc);
  expect(viaDoc.map((f) => f.message)).toEqual(
    checkOpMachinability(doc, doc.operations[0]).map((f) => f.message),
  );
});

test("the preview reports the empty pocket as removing nothing", () => {
  const tag = tagDoc();
  const { doc, holeRef } = tag;
  const hm = rasterizeStock([pocket(tag, [holeRef], 6)], doc);
  expect(hm.silentOpIds).toEqual(["cam-pocket-1"]);
});

test("an op that DOES cut is not reported silent", () => {
  // The negative control that stops `silentOpIds` from being "every op, always"
  // — which would pass the test above while telling the user nothing.
  const tag = tagDoc();
  const { doc, bodyRef } = tag;
  const hm = rasterizeStock([pocket(tag, [bodyRef], 6)], doc);
  expect(hm.silentOpIds).toEqual([]);
  // And the field really did change, so "not silent" is not just bookkeeping.
  expect(hm.data.some((h) => h < doc.stockThickness)).toBe(true);
});

test("shrinking the bit both clears the warning and makes the pocket appear", () => {
  // The user's own fix, end to end across two of the three surfaces.
  const tag = tagDoc();
  const { doc, holeRef } = tag;
  const small = pocket(tag, [holeRef], 2);
  expect(checkOpMachinability(doc, small)).toHaveLength(0);
  const hm = rasterizeStock([small], doc);
  expect(hm.silentOpIds).toEqual([]);
  expect(hm.data.some((h) => h < doc.stockThickness)).toBe(true);
});

test("silent ops are reported per op, not collapsed", () => {
  const tag = tagDoc();
  const { doc, holeRef, bodyRef } = tag;
  const dead = pocket(tag, [holeRef], 6);
  const live = { ...pocket(tag, [bodyRef], 6), id: "cam-pocket-2", name: "Pocket 2" };
  const hm = rasterizeStock([dead, live], doc);
  expect(hm.silentOpIds).toEqual(["cam-pocket-1"]);
});

/**
 * `score` and `face` remove nothing BY DESIGN — a score marks a fold line
 * without cutting through, and a facing pass skims nothing when the blank is
 * already flat. Before this table they were filtered by a hand-written
 * `op.type !== "face"` in app.ts, so the fold-tray example opened with a
 * standing "1 toolpath removes no material" banner naming its score pass.
 *
 * Asserted from both ends: the two exemptions are exactly these, and every
 * other op type still reports. A one-sided check would pass on a table that
 * had quietly exempted everything.
 */
test("only the ops that legitimately cut nothing are exempt from the silent notice", () => {
  const exempt = Object.entries(OP_EXPECTED_TO_CUT)
    .filter(([, cuts]) => !cuts)
    .map(([type]) => type)
    .sort();
  // The two tufting types too: a tufting gun adds yarn and removes nothing, so
  // "left the stock untouched" is every tufting job's correct result.
  // A thread cuts, but not in a preview that keeps one height for each spot; the
  // preview says so in its own words (app.ts, updateBoardNote).
  const BY_DESIGN = ["face", "score", "thread", "tuft-fill", "tuft-line"];
  expect(exempt).toEqual(BY_DESIGN);

  for (const [type, cuts] of Object.entries(OP_EXPECTED_TO_CUT)) {
    if (BY_DESIGN.includes(type)) continue;
    expect(cuts, `${type} removing nothing is a defect and must still be reported`).toBe(true);
  }
});
