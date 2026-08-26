// @vitest-environment happy-dom
import { expect, test } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { CamBar } from "../src/ui/camBar";
import { OpEstimateManager } from "../src/ui/camBar/opEstimateManager";

/**
 * Per-op run-time estimates are now LAZY. The toolpaths list renders a "⏱ …"
 * placeholder and does NOT generate G-code in the background. A time appears
 * only after the toolpath has actually been generated, via setCachedById (fed
 * by the single-op export path). The old auto-estimation on every document
 * change is gone, so a list of toolpaths never triggers a background G-code
 * pass just to fill in a duration.
 */

function millDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }));
  const op: CAMOperation = {
    id: "op0",
    name: "profile 0",
    type: "profile",
    side: "outside",
    entityIds: [rect.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
  };
  doc.operations.push(op);
  return doc;
}

test("the op list renders placeholders and never estimates in the background", () => {
  const doc = millDoc();
  const host = document.createElement("div");
  document.body.appendChild(host);
  new CamBar(host, doc);

  const times = [...host.querySelectorAll(".tp-op-time")].map((e) => e.textContent);
  expect(times).toEqual(["⏱ …"]);
});

test("setCachedById records and renders a generated toolpath's time", () => {
  const doc = millDoc();
  const mgr = new OpEstimateManager(doc);
  const el = document.createElement("div");
  mgr.registerElement("op0", el);

  mgr.setCachedById("op0", 42);

  expect(mgr.getCached(doc.operations[0])).toBe(42);
  expect(el.textContent).not.toBe("⏱ …");
  expect(el.textContent).toContain("42");
});

test("setCachedById ignores an unknown op id", () => {
  const doc = millDoc();
  const mgr = new OpEstimateManager(doc);
  mgr.setCachedById("nope", 42);
  expect(mgr.getCached(doc.operations[0])).toBeUndefined();
});
