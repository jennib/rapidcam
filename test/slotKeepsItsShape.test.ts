// @vitest-environment happy-dom
/**
 * A slot given a size is still a slot.
 *
 * v3 benchmark B4: 40 typed into the Length of a 50 mm slot's side gave 47 and a
 * tilt, and dimensioning it to 40 gave a pear: one side 40, the other 48, the end
 * caps sweeping 224°. Two causes. Nothing said the caps are half circles, and a
 * size typed on a joined line was averaged with where its neighbours stood.
 */
import { afterEach, describe, expect, it, test } from "vitest";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { type Constraint, makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument, type DocSnapshot } from "../src/model/document";
import { ArcEntity, type Entity, LineEntity, RectEntity } from "../src/model/entities";
import { upgradeSlotConstraints } from "../src/model/slotUpgrade";
import { solve } from "../src/solver/solver";
import { reverseSelected } from "../src/tools/reverseCommand";
import { SlotTool } from "../src/tools/slotTool";
import type { ToolContext } from "../src/tools/tool";
import { PropertiesBar } from "../src/ui/propertiesBar";

afterEach(() => {
  document.body.innerHTML = "";
});

/** A slot of radius 3, centres 50 mm apart, drawn by the tool: 6 wide, at `deg`. */
function slot(deg = 0): CADDocument {
  const doc = new CADDocument({ width: 400, height: 400 }, "mm");
  const ctx = {
    doc,
    pushHistory() {},
    solve: () => solve(doc),
    requestRender() {},
    closeTypeToDraw() {},
  } as unknown as ToolContext;
  const a = (deg * Math.PI) / 180;
  const c1 = { x: 150, y: 150 };
  const c2 = { x: c1.x + 50 * Math.cos(a), y: c1.y + 50 * Math.sin(a) };
  const tool = new SlotTool() as unknown as {
    createSlot(c1: object, c2: object, r: number, ctx: ToolContext): void;
  };
  tool.createSlot(c1, c2, 3, ctx);
  return doc;
}

/** The same slot as RapidCAM drew it before: sides parallel, caps held by nothing. */
function oldSlot(deg = 0): CADDocument {
  const doc = slot(deg);
  const { sides } = parts(doc);
  doc.constraints = doc.constraints.filter((c) => c.type !== "tangent");
  doc.constraints.push(makeConstraint("parallel", { entities: sides.map((s) => s.id) }));
  return doc;
}

const parts = (doc: CADDocument) => ({
  sides: doc.entities.filter((e): e is LineEntity => e instanceof LineEntity),
  caps: doc.entities.filter((e): e is ArcEntity => e instanceof ArcEntity),
});
const sweep = (a: ArcEntity) =>
  (((((a.endAngle - a.startAngle) * 180) / Math.PI) % 360) + 360) % 360;
const direction = (l: LineEntity) =>
  (Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x) * 180) / Math.PI;

function expectSlot(doc: CADDocument, length: number, width: number, deg: number): void {
  const { sides, caps } = parts(doc);
  expect(sides).toHaveLength(2);
  for (const s of sides) {
    expect(s.length).toBeCloseTo(length, 2);
    expect(direction(s)).toBeCloseTo(deg, 1);
  }
  for (const c of caps) {
    expect(c.radius * 2).toBeCloseTo(width, 1);
    expect(sweep(c)).toBeCloseTo(180, 1);
  }
}

const lengthDim = (l: Entity, value: number) =>
  makeDimension("distance", {
    points: [
      { entityId: l.id, key: "a" },
      { entityId: l.id, key: "b" },
    ],
    value,
    offset: 0,
  });

/** Type `value` into the `label` field with `e` selected, as a user does. */
function typeSize(doc: CADDocument, e: Entity, label: string, value: string) {
  const history: (DocSnapshot | undefined)[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    doc,
    (snap) => history.push(snap),
    () => solve(doc),
    () => {},
    () => true,
  );
  e.selected = true;
  doc.emitChange();
  const row = [...host.querySelectorAll(".props-row")].find(
    (r) => r.querySelector("span")?.textContent?.trim() === label,
  );
  const input = row!.querySelector("input")!;
  input.value = value;
  input.dispatchEvent(new Event("change"));
  return { history };
}

describe("a slot from the Slot tool", () => {
  it("is free in exactly what a slot has: place, direction, length, width", () => {
    expect(solve(slot(20)).dof).toBe(5);
  });

  it.each([
    [0, 40],
    [28, 40],
    [28, 5],
    [126, 200],
  ])("at %d°, dimensioned from 50 to %d", (deg, value) => {
    const doc = slot(deg);
    doc.dimensions.push(lengthDim(parts(doc).sides[0], value));
    expect(solve(doc).converged).toBe(true);
    expectSlot(doc, value, 6, deg);
  });

  it("control: held only as it used to be, the same dimension bends it", () => {
    const doc = oldSlot();
    doc.dimensions.push(lengthDim(parts(doc).sides[0], 40));
    solve(doc);
    const { sides, caps } = parts(doc);
    expect(Math.abs(sides[1].length - 40)).toBeGreaterThan(1);
    expect(Math.abs(sweep(caps[0]) - 180)).toBeGreaterThan(5);
  });
});

describe("typed into Properties", () => {
  it.each([0, 28])("a side's Length, at %d°: exact, and still a slot", (deg) => {
    const doc = slot(deg);
    const side = parts(doc).sides[0];
    const { history } = typeSize(doc, side, "Length", "40");
    expectSlot(doc, 40, 6, deg);
    expect(history).toHaveLength(1);
    // What held it is gone: no dimension or pin was left behind.
    expect(doc.dimensions).toHaveLength(0);
    expect(doc.constraints.some((c) => c.type === "fixedPoint")).toBe(false);
  });

  it("a cap's Radius sets the width at both ends", () => {
    const doc = slot(28);
    typeSize(doc, parts(doc).caps[0], "Radius", "4");
    const { caps } = parts(doc);
    for (const c of caps) {
      expect(c.radius).toBeCloseTo(4, 3);
      expect(sweep(c)).toBeCloseTo(180, 1);
    }
    expect(doc.dimensions).toHaveLength(0);
  });

  // A slot 50 long and 6 wide is that at any angle. Turned by the solver alone it
  // came out 200° round, twice as long.
  it.each([30, 90, 200, -100, 380])("a side's Angle of %d° turns the slot, sizes and all", (deg) => {
    const doc = slot(0);
    const side = parts(doc).sides[0];
    const a = { ...side.a };
    const { history } = typeSize(doc, side, "Angle", String(deg));
    expect(document.body.textContent).not.toContain("conflicts");
    expect(history).toHaveLength(1);
    for (const s of parts(doc).sides) {
      expect(s.length).toBeCloseTo(50, 3);
      expect(Math.cos(((direction(s) - deg) * Math.PI) / 180)).toBeCloseTo(1, 8);
    }
    for (const c of parts(doc).caps) {
      expect(c.radius).toBeCloseTo(3, 3);
      expect(sweep(c)).toBeCloseTo(180, 2);
    }
    expect(side.a.x).toBeCloseTo(a.x, 3);
    expect(side.a.y).toBeCloseTo(a.y, 3);
    expect(doc.dimensions).toHaveLength(0);
  });

  it("an Angle with the far end locked turns the slot about that end", () => {
    const doc = slot(0);
    const side = parts(doc).sides[0];
    const b = { ...side.b };
    doc.addConstraint(
      makeConstraint("fixedPoint", { points: [{ entityId: side.id, key: "b" }], params: [b.x, b.y] }),
    );
    typeSize(doc, side, "Angle", "120");
    const live = doc.entities.find((e) => e.id === side.id) as LineEntity;
    expect(live.b.x).toBeCloseTo(b.x, 3);
    expect(live.b.y).toBeCloseTo(b.y, 3);
    expect(direction(live)).toBeCloseTo(120, 3);
    expect(live.length).toBeCloseTo(50, 2);
  });

  it("an Angle on a line held level is refused, and nothing moves", () => {
    const doc = slot(0);
    const side = parts(doc).sides[0];
    doc.addConstraint(makeConstraint("horizontal", { entities: [side.id] }));
    const { history } = typeSize(doc, side, "Angle", "45");
    expectSlot(doc, 50, 6, 0);
    expect(history).toHaveLength(0);
    expect(document.body.textContent).toContain("That size conflicts with");
  });

  it("an Angle on one edge of a plain joined outline turns that edge, not the outline", () => {
    const doc = new CADDocument({ width: 400, height: 400 }, "mm");
    const at = [
      { x: 100, y: 100 },
      { x: 160, y: 100 },
      { x: 160, y: 140 },
      { x: 100, y: 140 },
    ];
    const edges = at.map((p, i) => doc.add(new LineEntity(p, at[(i + 1) % 4])) as LineEntity);
    edges.forEach((e, i) => {
      const points = [
        { entityId: e.id, key: "b" },
        { entityId: edges[(i + 1) % 4].id, key: "a" },
      ];
      doc.addConstraint(makeConstraint("coincident", { points }));
    });
    typeSize(doc, edges[0], "Angle", "20");
    const live = edges.map((e) => doc.entities.find((x) => x.id === e.id) as LineEntity);
    expect(direction(live[0])).toBeCloseTo(20, 3);
    expect(Math.abs(direction(live[2]))).toBeCloseTo(180, 0); // the far edge stays where it was
    live.forEach((e, i) => {
      expect(e.b.x).toBeCloseTo(live[(i + 1) % 4].a.x, 3);
      expect(e.b.y).toBeCloseTo(live[(i + 1) % 4].a.y, 3);
    });
  });

  it("with one end locked, it shortens from the other", () => {
    const doc = slot(0);
    const side = parts(doc).sides[0];
    const b = { ...side.b };
    doc.addConstraint(
      makeConstraint("fixedPoint", { points: [{ entityId: side.id, key: "b" }], params: [b.x, b.y] }),
    );
    typeSize(doc, side, "Length", "40");
    const live = doc.entities.find((e) => e.id === side.id) as LineEntity;
    expect(live.length).toBeCloseTo(40, 2);
    expect(live.b.x).toBeCloseTo(b.x, 2);
  });

  it("a size the sketch can't have is refused, and nothing moves", () => {
    const doc = slot(0);
    const { sides } = parts(doc);
    doc.dimensions.push(lengthDim(sides[1], 50));
    solve(doc);
    const { history } = typeSize(doc, sides[0], "Length", "40");
    expectSlot(doc, 50, 6, 0);
    expect(history).toHaveLength(0);
    expect(doc.dimensions).toHaveLength(1);
    expect(document.body.textContent).toContain("That size conflicts with");
  });

  it("a loose line is still resized from A, with no hold needed", () => {
    const doc = new CADDocument({ width: 400, height: 400 }, "mm");
    const l = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 40, y: 50 })) as LineEntity;
    typeSize(doc, l, "Length", "100");
    expect(l.a).toEqual({ x: 10, y: 10 });
    expect(l.b.x).toBeCloseTo(70, 6);
    expect(l.b.y).toBeCloseTo(90, 6);
  });
});

describe("a slot saved before this", () => {
  const reopened = (doc: CADDocument) => {
    const next = new CADDocument({ width: 1, height: 1 }, "mm");
    applyFile(next, parseRcam(JSON.stringify(serializeDoc(doc, "slot"))));
    return next;
  };
  const types = (doc: CADDocument) => doc.constraints.map((c) => c.type).sort();

  it("opens where it was, and takes a size without bending", () => {
    const doc = reopened(oldSlot(28));
    expect(types(doc)).toEqual(types(slot(28)));
    expectSlot(doc, 50, 6, 28);
    doc.dimensions.push(lengthDim(parts(doc).sides[0], 40));
    expect(solve(doc).converged).toBe(true);
    expectSlot(doc, 40, 6, 28);
  });

  it("is brought up to date once: opening it again changes nothing", () => {
    const once = reopened(oldSlot());
    expect(reopened(once).constraints).toEqual(once.constraints);
    expect(new Set(once.constraints.map((c) => c.id)).size).toBe(once.constraints.length);
  });

  const upgraded = (doc: CADDocument): Constraint[] =>
    upgradeSlotConstraints(doc.constraints, doc.snapshot().entities);

  test.each<[string, (doc: CADDocument) => void]>([
    ["already bent", (doc) => (parts(doc).caps[0].endAngle += 0.2)],
    ["with a corner no longer joined", (doc) => {
      doc.constraints = doc.constraints.filter((c) => c !== doc.constraints[0]);
    }],
    ["with caps that need not match", (doc) => {
      doc.constraints = doc.constraints.filter((c) => c.type !== "equal");
    }],
    ["with a tangent of the user's own", (doc) => {
      const { sides, caps } = parts(doc);
      doc.constraints.push(makeConstraint("tangent", { entities: [sides[0].id, caps[0].id] }));
    }],
  ])("one %s is left as it was saved", (_, change) => {
    const doc = oldSlot();
    expect(upgraded(doc)).not.toBe(doc.constraints); // control: untouched, it is upgraded
    change(doc);
    expect(upgraded(doc)).toBe(doc.constraints);
  });
});

describe("Reverse on a joined line", () => {
  it("a whole slot: its sides turn round, its caps are left, and it stays a slot", () => {
    const doc = slot(28);
    for (const e of [...parts(doc).sides, ...parts(doc).caps]) e.selected = true;
    expect(reverseSelected(doc)).toMatchObject({ reversed: 2, arcsLeft: 2 });
    expect(solve(doc).converged).toBe(true);
    expectSlot(doc, 50, 6, 28 - 180);
  });

  it("keeps the outline in one piece", () => {
    const doc = slot(28);
    const side = parts(doc).sides[0];
    const { a, b } = { a: { ...side.a }, b: { ...side.b } };
    doc.dimensions.push(lengthDim(side, 50));
    side.selected = true;
    expect(reverseSelected(doc).reversed).toBe(1);
    expect(solve(doc).converged).toBe(true);
    // Turned round, in the same place, still joined to both caps.
    expect(side.a.x).toBeCloseTo(b.x, 3);
    expect(side.b.y).toBeCloseTo(a.y, 3);
    doc.dimensions[0].value = 40;
    solve(doc);
    for (const s of parts(doc).sides) expect(s.length).toBeCloseTo(40, 2);
    for (const c of parts(doc).caps) expect(sweep(c)).toBeCloseTo(180, 1);
  });
});

it("a tied rectangle's W still grows from its lower-left corner", () => {
  const doc = new CADDocument({ width: 400, height: 400 }, "mm");
  const r = doc.add(new RectEntity({ x: 20, y: 30 }, { x: 80, y: 70 })) as RectEntity;
  const corner = (key: string) => ({ entityId: r.id, key });
  doc.dimensions.push(
    makeDimension("vertical", { points: [corner("bl"), corner("tr")], value: 40, offset: 0 }),
  );
  typeSize(doc, r, "Width", "100");
  expect(r.bounds()).toEqual({ min: { x: 20, y: 30 }, max: { x: 120, y: 70 } });
});
