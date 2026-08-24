// @vitest-environment happy-dom
/**
 * DOM-level pin for the tool palette's ordering contract.
 *
 * `ToolPalette` renders straight from `ToolManager.list()`, which is Map
 * insertion order — so the order tools are *registered* in is the order the
 * user sees down the left edge. Nothing said that out loud before this test,
 * and it is the fact most at risk when the registration list moves.
 *
 * happy-dom has no layout engine, so this pins DOM order and nothing about
 * geometry; `e2e/tool-palette-order.e2e.ts` reads the real rendered strip.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ToolManager, type Tool, type ToolContext } from "../src/tools/tool";
import { ToolPalette } from "../src/ui/toolPalette";

/** A tool that does nothing, so this tests the palette rather than any tool. */
function stub(id: string, label: string): Tool {
  return { id, label, icon: `<svg data-for="${id}"></svg>` };
}

const ctx = {
  requestRender() {},
} as unknown as ToolContext;

/** The palette strip in DOM order: a button's tooltip, or "|" for a divider. */
function strip(host: HTMLElement): string[] {
  return [...host.children].map((el) =>
    el.classList.contains("tool-sep") ? "|" : (el.getAttribute("data-tip") ?? "??"),
  );
}

describe("the tool palette renders in registration order", () => {
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("aside");
    document.body.appendChild(host);
  });

  it("draws one button per registered tool, in the manager's order", () => {
    // Deliberately not alphabetical and not the table's order: the palette must
    // follow the list it was handed, not re-sort it.
    const tools = [stub("select", "Select"), stub("zeta", "Zeta"), stub("alpha", "Alpha")];
    const manager = new ToolManager(ctx, tools, "select");
    new ToolPalette(host, manager);

    expect(strip(host)).toEqual(["Select (V)", "|", "Zeta", "Alpha"]);
  });

  it("marks the active tool, and follows the manager when it changes", () => {
    const manager = new ToolManager(
      ctx,
      [stub("select", "Select"), stub("line", "Line")],
      "select",
    );
    new ToolPalette(host, manager);

    const active = () =>
      [...host.querySelectorAll("button.active")].map((b) => b.getAttribute("data-tip"));
    expect(active()).toEqual(["Select (V)"]);

    manager.activate("line");
    expect(active()).toEqual(["Line (L)"]);
  });

  it("puts the design-tree toggle first, ahead of every tool", () => {
    const manager = new ToolManager(ctx, [stub("select", "Select")], "select");
    new ToolPalette(host, manager, () => {});

    expect(strip(host)[0]).toBe("Design Tree (^B)");
  });
});
