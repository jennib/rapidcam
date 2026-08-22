// @vitest-environment happy-dom
/**
 * Select Other — reaching the entity a click cannot get to.
 *
 * Two entities crossing at a point leave the lower one unselectable there: a
 * click always takes the topmost, and repeat clicks do not step past it. Most
 * of the time that costs nothing — click the circle somewhere else on its rim —
 * but where geometry genuinely coincides there was no way through, and nothing
 * on the canvas admitted it.
 *
 * Fusion's picker rather than AutoCAD's Shift+Space: a hidden chord nobody
 * finds is barely better than no cycling, and this is precisely the moment the
 * user is stuck and hunting for a way out.
 */
import { describe, expect, it, vi } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { showSelectOther } from "../src/ui/selectOther";

describe("hitTestAll", () => {
  /** A line crossing a circle's rim at (70,80) — the everyday overlap. */
  function crossing(): { doc: CADDocument; circle: CircleEntity; line: LineEntity } {
    const doc = new CADDocument({ width: 200, height: 160 });
    const circle = doc.add(new CircleEntity({ x: 110, y: 80 }, 40)) as CircleEntity;
    const line = doc.add(new LineEntity({ x: 40, y: 80 }, { x: 160, y: 80 })) as LineEntity;
    return { doc, circle, line };
  }

  it("returns everything under the point, topmost first", () => {
    const { doc, circle, line } = crossing();
    // (70,80) is the circle's left rim AND on the line.
    const hits = doc.hitTestAll({ x: 70, y: 80 }, 2);
    expect(hits.map((e) => e.id)).toEqual([line.id, circle.id]);
  });

  it("agrees with hitTest about which one is on top", () => {
    // hitTest is now the head of this list, so the two cannot disagree about
    // what a plain click selects.
    const { doc } = crossing();
    const p = { x: 70, y: 80 };
    expect(doc.hitTest(p, 2)?.id).toBe(doc.hitTestAll(p, 2)[0]?.id);
  });

  it("is topmost = most recently drawn, the rule a pickbox uses", () => {
    const { doc, circle } = crossing();
    // Redraw the circle last and it wins the same point.
    doc.entities.splice(doc.entities.indexOf(circle), 1);
    doc.entities.push(circle);
    expect(doc.hitTestAll({ x: 70, y: 80 }, 2)[0]?.id).toBe(circle.id);
  });

  it("finds one entity where only one is there — not a choice", () => {
    const { doc, line } = crossing();
    // x=150 is the circle's RIGHT RIM, so it is another overlap. x=156 is on
    // the line (which runs to 160) and 6mm clear of the rim.
    expect(doc.hitTestAll({ x: 156, y: 80 }, 2).map((e) => e.id)).toEqual([line.id]);
  });

  it("skips what cannot be picked, so a locked layer offers nothing", () => {
    const { doc } = crossing();
    doc.layers[0].locked = true;
    expect(doc.hitTestAll({ x: 70, y: 80 }, 2)).toEqual([]);
  });
});

describe("the picker", () => {
  const host = () => {
    const h = document.createElement("div");
    document.body.appendChild(h);
    return h;
  };
  const cands = [
    { id: "l1", label: "Line 120.00 mm" },
    { id: "c1", label: "Circle ⌀80.00 mm" },
  ];

  it("lists every candidate, and says how many", () => {
    const h = host();
    showSelectOther(h, { x: 50, y: 50 }, cands, { onHighlight() {}, onPick() {} });
    const rows = h.querySelectorAll(".select-other-row");
    expect([...rows].map((r) => r.textContent)).toEqual([
      "Line 120.00 mm",
      "Circle ⌀80.00 mm",
    ]);
    expect(h.querySelector(".select-other-title")?.textContent).toContain("2");
  });

  it("previews the row under the cursor — the labels alone don't say WHICH one", () => {
    const h = host();
    const onHighlight = vi.fn();
    showSelectOther(h, { x: 50, y: 50 }, cands, { onHighlight, onPick() {} });
    const rows = h.querySelectorAll<HTMLElement>(".select-other-row");
    rows[1].dispatchEvent(new Event("pointerenter"));
    expect(onHighlight).toHaveBeenCalledWith("c1");
  });

  it("picks the row that was clicked — including the one underneath", () => {
    const h = host();
    const onPick = vi.fn();
    showSelectOther(h, { x: 50, y: 50 }, cands, { onHighlight() {}, onPick });
    h.querySelectorAll<HTMLElement>(".select-other-row")[1].click();
    expect(onPick).toHaveBeenCalledWith("c1");
  });

  it("takes the preview back down when it closes", () => {
    // Otherwise the last row hovered stays highlighted after the list is gone,
    // which reads as a selection that never happened.
    const h = host();
    const onHighlight = vi.fn();
    const close = showSelectOther(h, { x: 50, y: 50 }, cands, { onHighlight, onPick() {} });
    close();
    expect(onHighlight).toHaveBeenLastCalledWith(null);
    expect(h.querySelector(".select-other")).toBe(null);
  });

  it("survives being closed twice", () => {
    const h = host();
    const close = showSelectOther(h, { x: 50, y: 50 }, cands, { onHighlight() {}, onPick() {} });
    close();
    expect(() => close()).not.toThrow();
  });
});
