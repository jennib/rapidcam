import { describe, expect, it } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { opPathKey, opProgramKey } from "../src/ui/camBar/opProgramKey";

/**
 * An op's cache key must change when ANY entity the op works on moves.
 *
 * `geometryKey` fingerprinted `op.entityIds` and nothing else. A pocket picked by
 * flood fill, or authored the way `enclosure-lid` and `round-bar-center-finder` are,
 * carries `entityIds: []` and names its face in `regions[].containingLoops`; an op
 * clearing around a boss names it in `islandIds`. Neither was in the key, so moving
 * the loop left the key where it was, and the 2-D backplot kept drawing the cutter
 * path at the old position with a stale run-time card — while the posted G-code, which
 * does read the regions, was right. The file's own header says what that costs: "a
 * false hit leaves a wrong answer that nothing ever corrects".
 *
 * Found by changing a variable in the real app and looking: the plate reflowed and a
 * blue strip stayed behind where the slot used to be.
 */

const op = (extra: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "op-1",
    name: "Pocket",
    type: "pocket",
    side: "inside",
    entityIds: [],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 2,
    feedrate: 300,
    plungeRate: 80,
    spindleSpeed: 12000,
    safeZ: 5,
    depth: -3,
    stepdown: 1,
    stepover: 0.4,
    ...extra,
  }) as CAMOperation;

function docWith(...entities: (RectEntity | CircleEntity)[]): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 }, "mm");
  for (const e of entities) doc.add(e);
  return doc;
}

describe("an op's cache key follows everything the op touches", () => {
  it("follows a region's boundary loop when entityIds is empty", () => {
    const slot = new RectEntity({ x: 10, y: 10 }, { x: 14, y: 40 }, "slot");
    const doc = docWith(slot);
    const pocket = op({ regions: [{ containingLoops: [["slot"]] }] });

    const before = [opProgramKey(doc, pocket), opPathKey(doc, pocket, "")];
    slot.translate({ x: 25, y: 0 });
    const after = [opProgramKey(doc, pocket), opPathKey(doc, pocket, "")];

    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it("follows an island the op clears around", () => {
    const outer = new RectEntity({ x: 0, y: 0 }, { x: 60, y: 60 }, "outer");
    const boss = new CircleEntity({ x: 30, y: 30 }, 5, "boss");
    const doc = docWith(outer, boss);
    const pocket = op({ entityIds: ["outer"], islandIds: ["boss"] });

    const before = opProgramKey(doc, pocket);
    boss.translate({ x: 8, y: 0 });

    expect(opProgramKey(doc, pocket)).not.toBe(before);
  });

  // The control. Without it a key that hashed the whole document would pass both
  // tests above, and would also throw away every cached path on every edit.
  it("ignores an entity the op does not touch", () => {
    const slot = new RectEntity({ x: 10, y: 10 }, { x: 14, y: 40 }, "slot");
    const elsewhere = new CircleEntity({ x: 80, y: 80 }, 5, "elsewhere");
    const doc = docWith(slot, elsewhere);
    const pocket = op({ regions: [{ containingLoops: [["slot"]] }] });

    const before = [opProgramKey(doc, pocket), opPathKey(doc, pocket, "")];
    elsewhere.translate({ x: -20, y: 0 });

    expect([opProgramKey(doc, pocket), opPathKey(doc, pocket, "")]).toEqual(before);
  });
});
