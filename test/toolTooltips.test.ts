// @vitest-environment happy-dom
/**
 * The shared tooltip shows a tool's name and key, except on a flyout's button: the
 * flyout already names every member and its key, so the tooltip would repeat them.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ToolManager, type Tool, type ToolContext } from "../src/tools/tool";
import { ToolPalette } from "../src/ui/toolPalette";
import { initTooltips } from "../src/ui/tooltip";

function stub(id: string, label: string): Tool {
  return { id, label, icon: `<svg data-for="${id}"></svg>` };
}

const ctx = {
  requestRender() {},
} as unknown as ToolContext;

describe("tool tooltips", () => {
  let host: HTMLElement;
  let last: Element | null = null;

  const tip = () => document.querySelector<HTMLElement>(".ui-tooltip");
  const slot = (id: string) =>
    host.querySelector<HTMLElement>(`button.tool-btn[data-tool="${id}"]`)!;

  /** The pointer moves onto a button, and the tooltip's delay runs out. */
  function hover(el: Element): void {
    last = el;
    el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    vi.advanceTimersByTime(400);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("aside");
    document.body.appendChild(host);
    const manager = new ToolManager(
      ctx,
      [stub("select", "Select"), stub("line", "Line"), stub("polyline", "Polyline")],
      "select",
    );
    new ToolPalette(host, manager);
    initTooltips();
  });

  afterEach(() => {
    // Leave the shared tooltip hidden for the next test.
    last?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    last = null;
    vi.useRealTimers();
  });

  it("a standalone tool shows its name and key", () => {
    hover(slot("select"));
    expect(tip()?.style.display).toBe("block");
    expect(tip()?.textContent).toBe("Select (V)");
  });

  it("a flyout's button shows no tooltip, since its flyout names every member", () => {
    hover(slot("line"));
    expect(tip()?.style.display).not.toBe("block");
  });
});
