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
 * straight: a button is DISABLED when the selection is the wrong shape for it
 * (two circles cannot be perpendicular), and ENABLED-then-refused when the
 * geometry is right but the maths says no. Fusion draws the same line, because
 * whether a constraint over-defines a sketch is not knowable from the types of
 * the things selected.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { ConstraintBar } from "../src/ui/constraintBar";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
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
    /** Labels of every button currently enabled. */
    offered: () =>
      [...host.querySelectorAll<HTMLButtonElement>(".cbtn")]
        .filter((b) => !b.disabled)
        .map((b) => b.getAttribute("aria-label")),
    // Built without an id unless the page already has one (index.html does).
    msg: () => host.querySelector(".cb-msg")?.textContent ?? "",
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
    // No standing "select something first" hint either: a disabled button says
    // it more quietly and in the right place.
    expect(ui.offered()).toEqual([]);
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

  it("keeps the button ENABLED for a refusal — the types were fine, the maths was not", () => {
    // The convention worth not losing: disabled means "wrong shape of
    // selection", not "would over-define". Fusion draws the same line, because
    // whether a sketch is over-defined cannot be read off the entity types.
    select(doc, [lineA, lineB]);
    ui.click("Parallel");
    select(doc, [lineA, lineB]);
    expect(ui.button("Perpendicular")?.disabled).toBe(false);
    expect(ui.offered()).toContain("Parallel");
  });
});
