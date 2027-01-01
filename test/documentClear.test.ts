import { test, expect } from "vitest";
import { CADDocument, ORIGIN_ENTITY_ID } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

// Regression guard for the "New Project inherits the old drawing's CAM state"
// bug: clear() must reset EVERY mutable field, not just geometry. If a new
// persisted field is added to the document without being reset in clear(), this
// test should fail (add the field below when you add it to snapshot()).
test("clear() resets every mutable document field", () => {
  const doc = new CADDocument({ width: 100, height: 100 });

  // Populate everything a real project could carry.
  const rect = new RectEntity({ x: 0, y: 0 }, { x: 50, y: 50 });
  doc.add(rect);
  doc.constraints.push({ id: "c1", type: "horizontal", points: [], entities: [rect.id] } as any);
  doc.dimensions.push({
    id: "d1",
    type: "distance",
    points: [],
    entities: [rect.id],
    value: 50,
  } as any);
  doc.variables.push({ id: "v1", name: "pcd", expr: "80", value: 80 } as any);
  doc.bindings.push({ id: "b1", entityId: rect.id, scalarKey: "w", expr: "pcd" } as any);
  doc.groups.push({ id: "g1", name: "grp", entityIds: [rect.id] });
  doc.patterns.push({
    id: "pat1",
    type: "linear",
    sourceIds: [rect.id],
    instanceIds: [],
    params: {},
  } as any);
  doc.layers.push({ id: "layer-1", name: "Extra", color: "#fff", visible: true, locked: false });
  doc.activeLayerId = "layer-1";
  const op: CAMOperation = {
    id: "op1",
    name: "cut",
    type: "profile",
    entityIds: [rect.id],
    side: "outside",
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
  doc.tools.push({ id: "t1", name: "6mm", type: "end-mill", diameter: 6 } as any);
  doc.endPosition = { x: 0, y: 0 };
  doc.metadata = { job: "Bracket", revision: "A", notes: "n" };
  doc.counter = 42;
  doc.isConstructionMode = true;
  doc.toolpathHighlightIds = new Set([rect.id]);
  doc.toolpathHighlightColor = "#f00";

  doc.clear();

  // Geometry: only the origin point survives.
  expect(doc.entities).toHaveLength(1);
  expect(doc.entities[0].id).toBe(ORIGIN_ENTITY_ID);

  expect(doc.constraints).toEqual([]);
  expect(doc.dimensions).toEqual([]);
  expect(doc.variables).toEqual([]);
  expect(doc.bindings).toEqual([]);
  expect(doc.groups).toEqual([]);
  expect(doc.patterns).toEqual([]);
  expect(doc.operations).toEqual([]);
  expect(doc.tools).toEqual([]);
  expect(doc.metadata).toEqual({});
  expect(doc.counter).toBe(1);
  expect(doc.endPosition).toBeNull();
  expect(doc.isConstructionMode).toBe(false);

  // Layers reset to the single default layer.
  expect(doc.layers).toHaveLength(1);
  expect(doc.layers[0].id).toBe("layer-0");
  expect(doc.activeLayerId).toBe("layer-0");

  // Transient highlight/region state cleared.
  expect(doc.toolpathHighlightIds).toBeNull();
  expect(doc.toolpathHighlightColor).toBeNull();
  expect(doc.regionPickHandler).toBeNull();
});

// The guard the comment on clear() asks for. Every key snapshot() captures is
// dirtied below, then clear() must bring it back to what a brand-new document
// holds. A NEW key fails the first assertion until it is dirtied here too, so a
// field cannot be added to snapshot() and silently leak across New Project.
// nestSheets did: a New Project after nesting kept "Sheet 1 of 2 / Sheet 2 of 2".
test("clear() returns every field snapshot() captures to a fresh document's value", () => {
  // The sheet size is the one thing a document is constructed WITH; the New
  // Project dialog derives it from the stock straight after clear().
  const CALLER_SETS = new Set(["canvas"]);
  const fresh = () => new CADDocument({ width: 100, height: 100 });

  const doc = fresh();
  const rect = new RectEntity({ x: 0, y: 0 }, { x: 50, y: 50 });
  doc.add(rect);
  doc.constraints.push({ id: "c1", type: "horizontal", points: [], entities: [rect.id] } as any);
  doc.dimensions.push({
    id: "d1",
    type: "distance",
    points: [],
    entities: [rect.id],
    value: 50,
  } as any);
  doc.variables.push({ id: "v1", name: "w", expr: "8", value: 8 } as any);
  doc.bindings.push({ id: "b1", entityId: rect.id, scalarKey: "w", expr: "w" } as any);
  doc.isConstructionMode = true;
  doc.selectedPoints = [{ entityId: rect.id, pointIndex: 0 } as any];
  doc.selectedSegments = [{ entityId: rect.id, index: 1 }];
  doc.selectedConstraintId = "c1";
  doc.selectedDimensionId = "d1";
  doc.editingBlockPath = ["g1"];
  doc.displayUnit = "in";
  doc.stockThickness = 18;
  doc.fitAllowance = 0.25;
  doc.material = "hardwood";
  doc.counter = 42;
  doc.stockRect = { x: 5, y: 5, width: 50, height: 50 };
  doc.nestSheets = { count: 2, gap: 50 };
  doc.boards = [{ id: "board2", thickness: 6, x: 0, y: 150, width: 50, height: 50 }];
  doc.origin = { x: "center", y: "center", z: "bottom" } as any;
  doc.machineKind = "laser";
  doc.endPosition = { x: 0, y: 0 } as any;
  doc.toolChangePosition = { x: 1, y: 1 } as any;
  doc.flip = { axis: "h", alignment: "none", pins: [] } as any;
  doc.rotary = { axisWord: "A", diameter: 50, wrapAxis: "y" } as any;
  doc.metadata = { job: "Bracket" };
  doc.groups.push({ id: "g1", name: "grp", entityIds: [rect.id] });
  doc.blockDefinitions.push({ id: "blk1", name: "Leg", entities: [] });
  doc.features.push({ id: "f1", type: "hole", params: {} } as any);
  doc.patterns.push({
    id: "p1",
    type: "linear",
    sourceIds: [rect.id],
    instanceIds: [],
    params: {},
  } as any);
  doc.fingerJoints.push({ id: "fj1" } as any);
  doc.layers.push({ id: "layer-1", name: "Extra", color: "#fff", visible: true, locked: false });
  doc.activeLayerId = "layer-1";
  doc.operations.push({ id: "op1", type: "profile", entityIds: [rect.id] } as any);
  doc.tools.push({ id: "t1", name: "6mm", type: "end-mill", diameter: 6 } as any);

  const baseline = fresh().snapshot() as unknown as Record<string, unknown>;
  const dirty = doc.snapshot() as unknown as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(baseline), ...Object.keys(dirty)])].filter(
    (k) => !CALLER_SETS.has(k),
  );
  const undirtied = keys.filter((k) => JSON.stringify(dirty[k]) === JSON.stringify(baseline[k]));
  expect(undirtied, "snapshot() keys this test does not dirty — dirty them above").toEqual([]);

  doc.clear();
  const after = doc.snapshot() as unknown as Record<string, unknown>;
  const leaked = keys.filter((k) => JSON.stringify(after[k]) !== JSON.stringify(baseline[k]));
  expect(leaked, "fields clear() leaves at the old document's value").toEqual([]);
});
