// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { makeConstraint } from "../src/model/constraints";
import { CADDocument } from "../src/model/document";
import { LineEntity, PolylineEntity, RectEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * CHARACTERIZATION of the Transform sections that had no tests: ROTATE, FLIP
 * and ALIGN — 154 of the family's 412 lines.
 *
 * `propertiesBarTransformUnits` covers BOUNDING BOX, SCALE and ALIGN TO STOCK (formerly FIT TO CANVAS).
 * `propertiesAngleUnits` and `lineAngleDimension` sound like they cover rotation
 * and do not: they exercise the ANGLE FIELD in the LINE section, which is a
 * different control reached through `bindingRow`. A name that reads like
 * coverage is worse than no coverage, because it stops you looking.
 *
 * Taken from the behaviour as it stands, before these sections move to
 * `ui/propertiesBar/sections/`. Re-running them unchanged afterwards is the
 * proof the move was behaviour-preserving.
 *
 * Assertions go to the MODEL. A button that renders and commits nothing looks
 * identical from the DOM, and three of these sections commit through
 * `pushHistory -> mutate -> solve -> emitChange` chains that a move can drop
 * silently.
 */

function mount(doc: CADDocument): { host: HTMLElement; calls: string[] } {
  const calls: string[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    doc,
    () => {
      calls.push("pushHistory");
    },
    () => {
      calls.push("solve");
    },
    () => {},
    () => true,
  );
  doc.emitChange();
  // Expand TRANSFORM: happy-dom has no layout, so the rows exist either way,
  // but this matches how a user reaches them.
  for (const el of host.querySelectorAll(".props-section-title, .section-title")) {
    if (el.textContent?.trim().toUpperCase() === "TRANSFORM") (el as HTMLElement).click();
  }
  return { host, calls };
}

/** Buttons inside the named section, by their visible text. */
function button(host: HTMLElement, section: string, text: string): HTMLButtonElement {
  let current = "";
  const seen: string[] = [];
  for (const node of host.querySelectorAll(
    ".props-section-title, .section-title, .props-row, button",
  )) {
    if (
      node.classList.contains("props-section-title") ||
      node.classList.contains("section-title")
    ) {
      current = node.textContent?.trim().toUpperCase() ?? "";
      continue;
    }
    if (node instanceof HTMLButtonElement && current === section.toUpperCase()) {
      seen.push(node.textContent ?? "");
      if ((node.textContent ?? "").trim() === text) return node;
    }
  }
  throw new Error(`no "${text}" button in ${section} — saw: ${seen.join(" | ")}`);
}

function twoLines(doc: CADDocument): [LineEntity, LineEntity] {
  const a = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 })) as LineEntity;
  const b = doc.add(new LineEntity({ x: 50, y: 40 }, { x: 70, y: 40 })) as LineEntity;
  a.selected = true;
  b.selected = true;
  return [a, b];
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("fixed geometry", () => {
  test("a fixed line stays put and the free line flips about its own centre", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    doc.addConstraint(makeConstraint("fixed", { entities: [a.id] }));
    const { host } = mount(doc);
    button(host, "FLIP", "Flip H").click();
    expect([a.a.x, a.b.x, b.a.x, b.b.x]).toEqual([0, 20, 70, 50]);
  });

  test("alignment uses the full selection bounds but leaves a fixed line in place", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    doc.addConstraint(makeConstraint("fixed", { entities: [a.id] }));
    const { host } = mount(doc);
    button(host, "ALIGN", "↔").click();
    expect([a.a.x, b.a.x]).toEqual([0, 25]);
  });
});

describe("FLIP", () => {
  test("Flip H mirrors the selection about its own centre", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    const { host, calls } = mount(doc);

    // Selection spans x 0..70, so its centre is 35.
    button(host, "FLIP", "Flip H").click();

    expect(a.a.x).toBeCloseTo(70, 6); // 0 -> 70
    expect(a.b.x).toBeCloseTo(50, 6); // 20 -> 50
    expect(b.a.x).toBeCloseTo(20, 6); // 50 -> 20
    expect(a.a.y).toBeCloseTo(0, 6); // y untouched
    expect(calls).toContain("pushHistory");
    expect(calls).toContain("solve");
  });

  test("Flip V mirrors about the vertical centre, leaving x alone", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    const { host } = mount(doc);

    // Selection spans y 0..40, centre 20.
    button(host, "FLIP", "Flip V").click();

    expect(a.a.y).toBeCloseTo(40, 6);
    expect(b.a.y).toBeCloseTo(0, 6);
    expect(a.a.x).toBeCloseTo(0, 6);
  });

  test("flipping twice returns the selection to where it started", () => {
    // The invariant worth having: a mirror is its own inverse. Catches a centre
    // computed from the wrong bounds, which a single flip would hide.
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a] = twoLines(doc);
    const { host } = mount(doc);
    const before = { ...a.a };

    button(host, "FLIP", "Flip H").click();
    button(host, "FLIP", "Flip H").click();

    expect(a.a.x).toBeCloseTo(before.x, 6);
    expect(a.a.y).toBeCloseTo(before.y, 6);
  });
});

describe("ROTATE", () => {
  /**
   * The quick buttons do NOT rotate — they NUDGE THE ANGLE FIELD, and
   * "Apply Rotation" commits it. Worth stating plainly, because the first
   * version of these tests assumed otherwise and one of them passed anyway:
   * clicking the two buttons and asserting the geometry came back to where it
   * started is satisfied perfectly by nothing happening at all.
   */
  function angleField(host: HTMLElement): HTMLInputElement {
    let current = "";
    for (const node of host.querySelectorAll(".props-section-title, .section-title, .props-row")) {
      if (!node.classList.contains("props-row")) {
        current = node.textContent?.trim().toUpperCase() ?? "";
        continue;
      }
      if (current === "ROTATE") {
        const inp = node.querySelector("input");
        if (inp) return inp as HTMLInputElement;
      }
    }
    throw new Error("no angle field in ROTATE");
  }

  test("the quick buttons only set the angle field, and accumulate", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 })) as LineEntity;
    line.selected = true;
    const { host, calls } = mount(doc);

    expect(angleField(host).value).toBe("0");
    button(host, "ROTATE", "↺ 90").click();
    expect(angleField(host).value).toBe("90");
    button(host, "ROTATE", "↺ 90").click();
    expect(angleField(host).value).toBe("180");
    button(host, "ROTATE", "↻ 90").click();
    expect(angleField(host).value).toBe("90");

    // And NOTHING has been committed: no history, no solve, no movement.
    expect(line.b.x - line.a.x).toBeCloseTo(20, 6);
    expect(calls).not.toContain("pushHistory");
  });

  test("Apply Rotation turns the selection by whatever the field holds", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 })) as LineEntity;
    line.selected = true;
    const { host, calls } = mount(doc);

    button(host, "ROTATE", "↺ 90").click();
    button(host, "ROTATE", "Apply Rotation").click();

    // A horizontal line becomes vertical. Assert the DIRECTION, since the pivot
    // is the selection's own centre.
    expect(Math.abs(line.b.x - line.a.x)).toBeCloseTo(0, 6);
    expect(Math.abs(line.b.y - line.a.y)).toBeCloseTo(20, 6);
    expect(calls).toContain("pushHistory");
    expect(calls).toContain("solve");
  });

  test("Apply with the field at zero does nothing at all", () => {
    // An early return, and the reason the quick buttons alone are inert: it
    // refuses a no-op rather than pushing an empty history entry.
    const doc = new CADDocument({ width: 200, height: 150 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 })) as LineEntity;
    line.selected = true;
    const { host, calls } = mount(doc);

    button(host, "ROTATE", "Apply Rotation").click();

    expect(line.b.x - line.a.x).toBeCloseTo(20, 6);
    expect(calls).not.toContain("pushHistory");
  });

  test("+90 then -90, both applied, returns the original direction", () => {
    // The round trip that the earlier version only appeared to test.
    const doc = new CADDocument({ width: 200, height: 150 });
    const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 20, y: 0 })) as LineEntity;
    line.selected = true;
    const { host } = mount(doc);
    const before = { x: line.b.x - line.a.x, y: line.b.y - line.a.y };

    button(host, "ROTATE", "↺ 90").click();
    button(host, "ROTATE", "Apply Rotation").click();
    // Positive control: it really moved before coming back.
    expect(Math.abs(line.b.x - line.a.x)).toBeCloseTo(0, 6);

    angleField(host).value = "-90";
    button(host, "ROTATE", "Apply Rotation").click();

    expect(line.b.x - line.a.x).toBeCloseTo(before.x, 6);
    expect(line.b.y - line.a.y).toBeCloseTo(before.y, 6);
  });

  /**
   * The behaviour a move is most likely to drop silently. `applyRotate` takes a
   * REPLACEMENT CALLBACK because a rectangle rotated off-axis cannot stay a
   * RectEntity — it becomes a PolylineEntity, and the caller must swap it into
   * the document. Lose the callback and the rotation appears to work while
   * leaving the original rectangle behind.
   *
   * It only fires for a NON-right-angle rotation, which the first version of
   * this test got wrong: `applyRotate` checks `angle % (PI/2)` and keeps a
   * rectangle axis-aligned through a quarter turn, swapping its corners instead.
   * Both halves are pinned, since the 90-degree case is a deliberate
   * optimisation and losing it would silently turn every quarter turn into a
   * polyline.
   */
  test("rotating a rectangle OFF-AXIS replaces it with a polyline", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
    rect.selected = true;
    const { host } = mount(doc);

    angleField(host).value = "45";
    button(host, "ROTATE", "Apply Rotation").click();

    const rects = doc.entities.filter((e) => e instanceof RectEntity);
    const polys = doc.entities.filter((e) => e instanceof PolylineEntity);
    expect(rects, "the rectangle should have been replaced, not left behind").toHaveLength(0);
    expect(polys, "an off-axis rotation should have produced a polyline").toHaveLength(1);
  });

  test("a quarter turn keeps it a rectangle", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
    rect.selected = true;
    const { host } = mount(doc);

    button(host, "ROTATE", "↺ 90").click();
    button(host, "ROTATE", "Apply Rotation").click();

    expect(doc.entities.filter((e) => e instanceof RectEntity)).toHaveLength(1);
    expect(doc.entities.filter((e) => e instanceof PolylineEntity)).toHaveLength(0);
    // And it really turned: a 50x30 rectangle becomes 30x50.
    const b = doc.entities.find((e) => e instanceof RectEntity)!.bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(30, 6);
    expect(b.max.y - b.min.y).toBeCloseTo(50, 6);
  });
});

describe("ALIGN", () => {
  test("align-left moves every entity to the selection's left edge", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    const { host, calls } = mount(doc);

    button(host, "ALIGN", "⇤").click();

    expect(a.a.x).toBeCloseTo(0, 6); // already leftmost, unmoved
    expect(b.a.x).toBeCloseTo(0, 6); // 50 -> 0
    expect(b.a.y).toBeCloseTo(40, 6); // y untouched by a horizontal align
    expect(calls).toContain("pushHistory");
  });

  test("align-bottom moves in y only", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    const { host } = mount(doc);

    button(host, "ALIGN", "⇩").click();

    expect(b.a.y).toBeCloseTo(0, 6);
    expect(b.a.x).toBeCloseTo(50, 6); // x untouched
    expect(a.a.y).toBeCloseTo(0, 6);
  });

  test("centre-horizontal puts every entity on the selection's mid-x", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const [a, b] = twoLines(doc);
    const { host } = mount(doc);

    button(host, "ALIGN", "↔").click();

    // Selection spans 0..70, mid 35; each 20-long line centres on it.
    expect((a.a.x + a.b.x) / 2).toBeCloseTo(35, 6);
    expect((b.a.x + b.b.x) / 2).toBeCloseTo(35, 6);
  });

  /**
   * "Center inner in outer" is CONDITIONAL — it is built only when exactly two
   * fully-selected groups exist. That condition is easy to lose in a move, and
   * losing it would either hide a working control or show a broken one.
   */
  test("Center inner in outer appears only with exactly two full groups", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    twoLines(doc);
    const { host } = mount(doc);
    expect(() => button(host, "ALIGN", "⊙ Center inner in outer")).toThrow();
  });

  test("with two groups it centres the smaller inside the larger", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const outer = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    const inner = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    outer.selected = true;
    inner.selected = true;
    doc.groups.push({ id: "g-outer", name: "", entityIds: [outer.id] });
    doc.groups.push({ id: "g-inner", name: "", entityIds: [inner.id] });

    const { host } = mount(doc);
    button(host, "ALIGN", "⊙ Center inner in outer").click();

    // The SMALLER group moves; the larger stays put.
    const ib = inner.bounds();
    expect((ib.min.x + ib.max.x) / 2).toBeCloseTo(50, 6);
    expect((ib.min.y + ib.max.y) / 2).toBeCloseTo(50, 6);
    const ob = outer.bounds();
    expect(ob.min.x).toBeCloseTo(0, 6);
    expect(ob.min.y).toBeCloseTo(0, 6);
  });
});
