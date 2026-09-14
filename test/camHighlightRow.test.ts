// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { CamBar } from "../src/ui/camBar";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

/**
 * Clicking a toolpath row draws that toolpath's cutter path on the drawing —
 * and the panel has to say so, twice over.
 *
 * The 2-D backplot shipped with no way to find it. The row took no selected
 * state at all, so clicking one changed nothing visible in the panel; the only
 * way to discover the feature was to click a row for some other reason and
 * happen to notice the canvas had changed. Reported, verbatim: "I don't know
 * where to look for toolpath visualization if you did that."
 *
 * So: a tooltip that names the action, and a selected state in the operation's
 * OWN colour — the colour its swatch already uses and the colour its path is
 * drawn in — so the panel and the canvas are visibly one statement.
 */

function op(id: string, name: string): CAMOperation {
  return {
    id,
    name,
    type: "profile",
    entityIds: ["R1"],
    toolNumber: 1,
    toolType: "end-mill",
    diameter: 6,
    depth: -3,
    stepdown: 1,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 12000,
    safeZ: 5,
  } as CAMOperation;
}

function mount(): { host: HTMLElement; doc: CADDocument } {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }, "R1"));
  doc.operations.push(op("a", "Profile"), op("b", "Pocket"));
  const host = document.createElement("div");
  document.body.appendChild(host);
  new CamBar(host, doc);
  return { host, doc };
}

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".tp-op-item")];

describe("the highlighted toolpath row", () => {
  it("tells you what clicking it does", () => {
    const { host } = mount();
    expect(rows(host)[0].title).toMatch(/show this toolpath's path on the drawing/i);
  });

  it("marks itself while its path is on the drawing, and only itself", () => {
    const { host } = mount();
    expect(rows(host).some((r) => r.classList.contains("tp-op-highlighted"))).toBe(false);

    rows(host)[0].click();

    const after = rows(host);
    expect(after[0].classList.contains("tp-op-highlighted"), "the clicked row").toBe(true);
    expect(after[1].classList.contains("tp-op-highlighted"), "the other row").toBe(false);
    expect(after[0].title).toMatch(/click again to hide/i);
  });

  it("clears the mark when the same row is clicked again", () => {
    const { host } = mount();
    rows(host)[0].click();
    expect(rows(host)[0].classList.contains("tp-op-highlighted")).toBe(true);
    rows(host)[0].click();
    expect(rows(host)[0].classList.contains("tp-op-highlighted")).toBe(false);
    expect(rows(host)[0].title).toMatch(/click to show/i);
  });

  /**
   * The row is painted `--tp-color`, which the builder sets per operation from
   * the same palette the swatch and the canvas path use. Without the variable
   * the rule falls back to the generic accent and the row stops agreeing with
   * the path it is about.
   */
  it("carries the operation's own colour for the rule to use", () => {
    const { host } = mount();
    const first = rows(host)[0].style.getPropertyValue("--tp-color");
    const second = rows(host)[1].style.getPropertyValue("--tp-color");
    expect(first).toMatch(/^#[0-9a-f]{6}$/i);
    expect(second).toMatch(/^#[0-9a-f]{6}$/i);
    expect(first, "two operations must not share a colour").not.toBe(second);
  });
});
