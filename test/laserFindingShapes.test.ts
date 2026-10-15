import { describe, expect, it } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { lintLaserJob } from "../src/cam/laser/laserLinter";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * A laser finding names the operation it belongs to (`opId`). It must also name
 * the shapes, so the pre-flight screen can light them the same way it does for a
 * mill finding. Without `entityIds` the export preview has nothing to light.
 */

const BASE_OP: CAMOperation = {
  id: "op1",
  name: "Cut",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 3,
  stepover: 0.4,
  feedrate: 1200,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: 0,
  stepdown: 1,
  laserPower: 50,
  laserPasses: 1,
};

function laserDoc(): { doc: CADDocument; id: string } {
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.machineKind = "laser";
  doc.origin = { x: "left", y: "front", z: "top" };
  const r = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 150 }, "R1"));
  return { doc, id: r.id };
}

describe("laser findings name the shapes they are about", () => {
  it("bed overtravel names the operation's shapes", () => {
    const { doc, id } = laserDoc();
    const op = { ...BASE_OP, entityIds: [id] };
    const [f] = lintLaserJob(doc, [op], { bed: { width: 80, height: 80 } }).filter(
      (x) => x.code === "laser-bed-overtravel",
    );
    expect(f).toBeTruthy();
    expect(f.entityIds).toEqual([id]);
  });

  it("zero feedrate names the operation's shapes", () => {
    const { doc, id } = laserDoc();
    const op = { ...BASE_OP, entityIds: [id], feedrate: 0 };
    const [f] = lintLaserJob(doc, [op]).filter((x) => x.code === "laser-zero-feed");
    expect(f).toBeTruthy();
    expect(f.entityIds).toEqual([id]);
  });

  it("control: a finding on an op with no shapes still names none, and does not crash", () => {
    const { doc } = laserDoc();
    const op = { ...BASE_OP, entityIds: [], feedrate: 0 };
    const [f] = lintLaserJob(doc, [op]).filter((x) => x.code === "laser-zero-feed");
    expect(f).toBeTruthy();
    expect(f.entityIds).toEqual([]);
  });
});
