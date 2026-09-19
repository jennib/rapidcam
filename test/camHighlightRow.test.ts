// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";
import { mountCamBar } from "./support/camBar";

/**
 * Clicking a toolpath row brings that toolpath's cutter path forward on the
 * drawing, and the panel has to say so.
 *
 * The 2-D backplot shipped with no way to find it — reported verbatim: "I don't
 * know where to look for toolpath visualization if you did that." The fix for
 * that is elsewhere: every operation's path is now drawn all the time, so there
 * is nothing to discover. What is left for the row to explain is the smaller
 * thing the click still does, which is change which path is in front.
 *
 * The first fix written for this was wrong about why. It added a selected state
 * to the row, on the belief that the row had none. It did: `tp-op-active` has
 * marked the highlighted card in the operation's own colour since the chrome
 * colour-language change, and the duplicate has been removed. What was actually
 * missing is anywhere SAYING what the click does — a highlight that already
 * meant "this row is selected" does not announce a second meaning by staying
 * the same.
 *
 * What is genuinely new here: the tooltip, and the same selected state one
 * level down on a relief's individual passes, which `tp-op-active` cannot reach
 * because it marks the group card as a whole.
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
  mountCamBar(host, doc);
  return { host, doc };
}

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".tp-op-item")];

describe("the highlighted toolpath row", () => {
  it("tells you what clicking it does", () => {
    const { host } = mount();
    expect(rows(host)[0].title).toMatch(/bring this toolpath's cutter path forward/i);
  });

  it("marks itself while its path is in front, and only itself", () => {
    const { host } = mount();
    expect(rows(host).some((r) => r.classList.contains("tp-op-active"))).toBe(false);

    rows(host)[0].click();

    const after = rows(host);
    expect(after[0].classList.contains("tp-op-active"), "the clicked row").toBe(true);
    expect(after[1].classList.contains("tp-op-active"), "the other row").toBe(false);
    expect(after[0].title).toMatch(/click again/i);
  });

  it("clears the mark when the same row is clicked again", () => {
    const { host } = mount();
    rows(host)[0].click();
    expect(rows(host)[0].classList.contains("tp-op-active")).toBe(true);
    rows(host)[0].click();
    expect(rows(host)[0].classList.contains("tp-op-active")).toBe(false);
    expect(rows(host)[0].title).toMatch(/click to bring/i);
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
