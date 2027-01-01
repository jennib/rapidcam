// @vitest-environment happy-dom
/**
 * The constraint bar refuses out loud, and offers only what the selection can
 * take. Both were already true — found by driving the app against Fusion and
 * SolidWorks, which is what made it worth pinning rather than fixing.
 *
 * Nothing asserted either. The two refusals live in `constraintBar.ts` as bare
 * `this.message(...)` calls, and `test/dropToJoin.test.ts` covers the analogous
 * logic in `selectTool` but not this. A refactor could have turned either into
 * a silent no-op and every test would still have passed — which is exactly the
 * defect class that had to be fixed in fillet, chamfer and extend, and it costs
 * nothing to stop it arriving here.
 *
 * The split between the two states is the CAD convention and is worth keeping
 * straight: a button is NOT SHOWN when the selection is the wrong shape for it
 * (two circles cannot be perpendicular), and SHOWN-then-refused when the
 * geometry is right but the maths says no: whether a constraint over-defines a
 * sketch is not knowable from the types of the things selected.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { AlignBar } from "../src/ui/alignBar";
import { ConstraintBar } from "../src/ui/constraintBar";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import { makeConstraint } from "../src/model/constraints";
import { solve } from "../src/solver/solver";

function mount(doc: CADDocument) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  // A real undo, because the conflict path rolls the constraint back by calling
  // it — a no-op stub leaves the bad constraint in place and the test then
  // reports the code as broken when it is the harness that is.
  let snapshot = doc.snapshot();
  const bar = new ConstraintBar(
    host,
    doc,
    () => solve(doc),
    () => {
      snapshot = doc.snapshot();
    },
    () => doc.restore(snapshot),
  );
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`.cbtn[aria-label="${label}"]`);
  return {
    bar,
    host,
    button,
    /** Labels of every button currently shown. */
    undo: () => doc.restore(snapshot),
    offered: () =>
      [...host.querySelectorAll<HTMLButtonElement>(".cbtn")]
        .filter((b) => !b.hidden && !b.disabled)
        .map((b) => b.getAttribute("aria-label")),
    // Built without an id unless the page already has one (index.html does).
    msg: () => host.querySelector(".cb-msg")?.textContent ?? "",
    /** The line shown in place of buttons, or null when it is hidden. */
    hint: () => {
      const el = host.querySelector<HTMLElement>(".cb-hint");
      return el && !el.hidden ? el.textContent : null;
    },
    click: (label: string) => button(label)?.click(),
  };
}

function select(doc: CADDocument, ids: string[]): void {
  for (const e of doc.entities) e.selected = ids.includes(e.id);
  doc.emitChange();
}

describe("what the bar offers depends on the selection", () => {
  let doc: CADDocument;
  let ui: ReturnType<typeof mount>;
  let lineA: string;
  let lineB: string;
  let circ1: string;
  let circ2: string;

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 220, height: 160 });
    // `Entity.id` is readonly, so take the ids the document assigns rather
    // than naming them — the tests only need to say WHICH entities, not what
    // they are called.
    lineA = doc.add(new LineEntity({ x: 20, y: 40 }, { x: 120, y: 40 })).id;
    lineB = doc.add(new LineEntity({ x: 30, y: 90 }, { x: 140, y: 110 })).id;
    circ1 = doc.add(new CircleEntity({ x: 60, y: 130 }, 20)).id;
    circ2 = doc.add(new CircleEntity({ x: 160, y: 60 }, 30)).id;
    ui = mount(doc);
  });

  it("offers nothing at all with an empty selection", () => {
    select(doc, []);
    expect(ui.offered()).toEqual([]);
    // With no buttons to look at, the bar has to say what it is for.
    expect(ui.hint()).toBe("Select shapes, lines or points to see what fits them");
  });

  it("drops the hint as soon as there is a button to press", () => {
    select(doc, [lineA]);
    expect(ui.hint()).toBeNull();
  });

  it("shows each constraint's name, and says what it does", () => {
    select(doc, [lineA]);
    const h = ui.button("Horizontal");
    expect(h?.textContent).toBe("Horizontal");
    // Not "Select 1 line": the button is only there once that is done.
    expect(h?.title).toBe(
      "Horizontal — Keeps the line level, or the two points at the same height",
    );
    for (const b of ui.host.querySelectorAll<HTMLButtonElement>(".cbtn"))
      expect(b.title).not.toMatch(/select \d|constraints\./i);
  });

  it("does not offer to collapse a rectangle by turning a single side", () => {
    const rect = doc.add(new RectEntity({ x: 20, y: 30 }, { x: 70, y: 80 }));
    doc.selectedSegments = [{ entityId: rect.id, index: 0 }];
    select(doc, [rect.id]);
    expect(ui.offered()).not.toContain("Vertical");
    expect(ui.offered()).not.toContain("Horizontal");
  });

  it("undo restores the sides used by Equal and redo clears them", () => {
    const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 60 }));
    const sides = [0, 1].map((index) => ({ entityId: rect.id, index }));
    doc.selectedSegments = [...sides];
    select(doc, [rect.id]);
    ui.click("Equal");
    expect(doc.constraints[0]?.type).toBe("equal");
    const applied = doc.snapshot();
    doc.toggleSegment({ entityId: rect.id, index: 2 });
    ui.undo();
    expect(doc.selectedSegments).toEqual(sides);
    expect(ui.offered()).toContain("Equal");
    doc.restore(applied);
    expect(doc.selectedSegments).toEqual([]);
  });

  it("offers one edge of a polyline what a line can take", () => {
    const poly = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 50, y: 5 },
          { x: 60, y: 60 },
        ],
        false,
      ),
    );
    select(doc, []);
    doc.selectedSegments = [{ entityId: poly.id, index: 0 }];
    doc.emitChange();
    expect(ui.offered()).toEqual(["Horizontal", "Vertical"]);
  });

  it("says so when something is selected and nothing fits it", () => {
    const poly = doc.add(
      new PolylineEntity(
        [
          { x: 0, y: 0 },
          { x: 50, y: 5 },
          { x: 60, y: 60 },
          { x: 0, y: 70 },
        ],
        false,
      ),
    );
    select(doc, []);
    doc.selectedSegments = [0, 1, 2].map((index) => ({ entityId: poly.id, index }));
    doc.emitChange();
    expect(ui.offered()).toEqual([]);
    expect(ui.hint()).toBe("No constraint fits this selection");
  });

  it("offers a single line only what one line can take", () => {
    select(doc, [lineA]);
    expect(ui.offered()).toEqual(["Horizontal", "Vertical", "Fix"]);
  });

  it("offers two lines the pair constraints, and nothing circular", () => {
    select(doc, [lineA, lineB]);
    const o = ui.offered();
    expect(o).toContain("Parallel");
    expect(o).toContain("Perpendicular");
    expect(o).toContain("Equal");
    expect(o).toContain("Collinear");
    expect(o).not.toContain("Concentric");
  });

  it("offers two circles the circular ones, and nothing about angle", () => {
    select(doc, [circ1, circ2]);
    const o = ui.offered();
    expect(o).toContain("Concentric");
    expect(o).toContain("Tangent");
    expect(o).toContain("Equal");
    // Two circles have no directions to be parallel or square to.
    expect(o).not.toContain("Parallel");
    expect(o).not.toContain("Perpendicular");
    expect(o).not.toContain("Collinear");
  });
});

describe("the bar refuses out loud", () => {
  let doc: CADDocument;
  let ui: ReturnType<typeof mount>;
  let lineA: string;
  let lineB: string;

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 220, height: 160 });
    lineA = doc.add(new LineEntity({ x: 20, y: 40 }, { x: 120, y: 40 })).id;
    lineB = doc.add(new LineEntity({ x: 30, y: 90 }, { x: 140, y: 110 })).id;
    ui = mount(doc);
  });

  function selectEndpoints() {
    doc.selectedPoints = [lineA, lineB].map((entityId) => ({ entityId, key: "a" }));
    select(doc, [lineA, lineB]);
  }

  it("Fix locks a free shape and skips already fixed members of a mixed selection", () => {
    select(doc, [lineA]);
    ui.click("Fix");
    expect(doc.isMovable(doc.entities.find((e) => e.id === lineA)!)).toBe(false);
    select(doc, [lineA, lineB]);
    ui.click("Fix");
    expect(doc.constraints.map((c) => [c.type, ...c.entities])).toEqual([
      ["fixed", lineA],
      ["fixed", lineB],
    ]);
    ui.undo();
    expect(doc.constraints).toHaveLength(1);
    expect(doc.isMovable(doc.entities.find((e) => e.id === lineB)!)).toBe(true);
  });

  it.each(["Horizontal", "Vertical"])(
    "%s uses both picked points, not the parent line",
    (label) => {
      const circle = doc.add(new CircleEntity({ x: 50, y: 95 }, 10));
      const points = [
        { entityId: lineB, key: "a" },
        { entityId: circle.id, key: "c" },
      ];
      doc.selectedPoints = [...points];
      select(doc, [lineB, circle.id]);
      ui.click(label);
      expect(doc.constraints[0]?.points).toEqual(points);
      const axis = label === "Horizontal" ? "y" : "x";
      expect(doc.entities.find((e) => e.id === lineB)!.getPoint("a")[axis]).toBeCloseTo(
        circle.getPoint("c")[axis],
        3,
      );
    },
  );

  it("undo restores the original endpoint as well as removing coincidence", () => {
    selectEndpoints();
    ui.click("Coincident");
    expect(doc.constraints[0]?.type).toBe("coincident");
    ui.undo();
    expect(doc.entities.find((e) => e.id === lineA)?.getPoint("a")).toEqual({ x: 20, y: 40 });
    expect(doc.constraints).toHaveLength(0);
  });

  it("a refused join leaves both fixed endpoints where they were", () => {
    doc.addConstraint(makeConstraint("fixed", { entities: [lineA, lineB] }));
    selectEndpoints();
    ui.click("Coincident");
    expect(doc.constraints).toHaveLength(1);
    expect(doc.entities.find((e) => e.id === lineA)?.getPoint("a")).toEqual({ x: 20, y: 40 });
  });

  it("a fixed first endpoint stays put when joined to a free endpoint", () => {
    doc.addConstraint(makeConstraint("fixed", { entities: [lineA] }));
    selectEndpoints();
    ui.click("Coincident");
    expect(doc.constraints[1]?.type).toBe("coincident");
    for (const id of [lineA, lineB]) {
      const p = doc.entities.find((e) => e.id === id)!.getPoint("a");
      expect(p.x).toBeCloseTo(20, 3);
      expect(p.y).toBeCloseTo(40, 3);
    }
  });

  it("applies a constraint that fits, and says it did", () => {
    select(doc, [lineA, lineB]);
    ui.click("Parallel");
    expect(doc.constraints.map((c) => c.type)).toEqual(["parallel"]);
    expect(ui.msg()).toMatch(/added parallel/i);
  });

  it("names the SAME constraint twice as already implied, and adds nothing", () => {
    select(doc, [lineA, lineB]);
    ui.click("Parallel");
    select(doc, [lineA, lineB]);
    ui.click("Parallel");

    expect(doc.constraints).toHaveLength(1); // still just the one
    expect(ui.msg()).toMatch(/already implied/i);
  });

  it("names a CONTRADICTING constraint as a conflict, and adds nothing", () => {
    select(doc, [lineA, lineB]);
    ui.click("Parallel");
    select(doc, [lineA, lineB]);
    ui.click("Perpendicular");

    // Two lines cannot be both. The refusal is what keeps the sketch solvable.
    expect(doc.constraints.map((c) => c.type)).toEqual(["parallel"]);
    expect(ui.msg()).toMatch(/conflicts or over-constrains/i);
  });

  it("keeps the button SHOWN for a refusal — the types were fine, the maths was not", () => {
    // The convention worth not losing: not shown means "wrong shape of
    // selection", not "would over-define", because whether a sketch is
    // over-defined cannot be read off the entity types.
    select(doc, [lineA, lineB]);
    ui.click("Parallel");
    select(doc, [lineA, lineB]);
    expect(ui.offered()).toContain("Perpendicular");
    expect(ui.offered()).toContain("Parallel");
  });
});

describe("the Align buttons", () => {
  it("show only with something to centre and something to centre it in", () => {
    document.body.innerHTML = "";
    const doc = new CADDocument({ width: 220, height: 160 });
    const plate = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 110, y: 90 })).id;
    const hole = doc.add(new CircleEntity({ x: 30, y: 30 }, 5)).id;
    const host = document.createElement("div");
    new AlignBar(host, doc, () => {});
    const shown = () => [...host.children].filter((c) => !(c as HTMLElement).hidden).length;

    expect(shown()).toBe(0);
    select(doc, [hole]);
    expect(shown()).toBe(0);
    select(doc, [plate, hole]);
    // The divider, the title and the three buttons.
    expect(shown()).toBe(5);
    // Compare hides and shows the strip itself, so that is not ours to touch.
    expect(host.hidden).toBe(false);
  });
});
