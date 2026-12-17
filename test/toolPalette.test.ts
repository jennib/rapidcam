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
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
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

    expect(strip(host)[0]).toBe("Design Tree (Ctrl+B)");
  });
});

describe("flyouts share one slot", () => {
  let host: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("aside");
    document.body.appendChild(host);
  });

  /** Line, Polyline and Pen are one flyout (lines); Select stands alone. */
  function build(): ToolManager {
    const manager = new ToolManager(
      ctx,
      [stub("select", "Select"), stub("line", "Line"), stub("polyline", "Polyline"), stub("pen", "Pen")],
      "select",
    );
    new ToolPalette(host, manager);
    return manager;
  }

  const slotFor = (id: string) =>
    host.querySelector<HTMLElement>(`button.tool-btn[data-tool="${id}"]`);

  it("the three lines are one button, showing the default", () => {
    build();
    expect(strip(host)).toEqual(["Select (V)", "|", "Line (L)"]);
  });

  it("the corner mark opens the members; choosing one activates it and shows it on the slot", () => {
    const manager = build();
    slotFor("line")!
      .querySelector<HTMLElement>(".flyout-mark")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));

    const offered = [...document.querySelectorAll<HTMLElement>(".tool-flyout .flyout-item")].map(
      (b) => b.dataset.flyoutTool,
    );
    expect(offered).toEqual(["line", "polyline", "pen"]);

    document.querySelector<HTMLElement>('.flyout-item[data-flyout-tool="pen"]')!.click();
    expect(manager.active.id).toBe("pen");
    expect(slotFor("pen")).not.toBeNull();
    expect(document.querySelector(".tool-flyout")).toBeNull();
  });

  it("a shortcut to another member moves the slot to it and marks it active", () => {
    const manager = build();
    manager.activate("polyline");

    expect(slotFor("polyline")!.classList.contains("active")).toBe(true);
    expect(host.querySelectorAll("button.active")).toHaveLength(1);
  });

  it("Escape closes the flyout and leaves the tool alone", () => {
    const manager = build();
    manager.activate("line");
    slotFor("line")!
      .querySelector<HTMLElement>(".flyout-mark")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.querySelector(".tool-flyout")).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".tool-flyout")).toBeNull();
    expect(manager.active.id).toBe("line");
  });

  it("a press elsewhere closes the flyout", () => {
    build();
    slotFor("line")!
      .querySelector<HTMLElement>(".flyout-mark")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));

    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelector(".tool-flyout")).toBeNull();
  });

  it("a flyout's button is marked as having no tooltip, and keeps its data-tip for the hooks", () => {
    build();
    const slot = slotFor("line")!;
    const mark = slot.querySelector<HTMLElement>(".flyout-mark")!;
    expect(slot.dataset.noTip).toBe("");
    expect(slot.dataset.tip).toBe("Line (L)");

    mark.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(slot.dataset.tip).toBe("Line (L)");

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(slot.dataset.noTip).toBe("");
  });

  it("a standalone tool keeps its tooltip", () => {
    build();
    expect(slotFor("select")!.dataset.noTip).toBeUndefined();
  });
});

describe("a flyout opens when the mouse rests on its button", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    host = document.createElement("aside");
    document.body.appendChild(host);
    const manager = new ToolManager(
      ctx,
      [
        stub("select", "Select"),
        stub("line", "Line"),
        stub("polyline", "Polyline"),
        stub("pen", "Pen"),
      ],
      "select",
    );
    new ToolPalette(host, manager);
  });
  afterEach(() => vi.useRealTimers());

  const slot = () => host.querySelector<HTMLElement>('button.tool-btn[data-tool="line"]')!;
  const flyout = () => document.querySelector<HTMLElement>(".tool-flyout");
  const offered = () =>
    [...document.querySelectorAll<HTMLElement>(".tool-flyout .flyout-item")].map(
      (b) => b.dataset.flyoutTool,
    );
  const enter = (el: Element) => el.dispatchEvent(new Event("pointerenter"));
  const leave = (el: Element) => el.dispatchEvent(new Event("pointerleave"));

  it("opens with every member after a short rest on the button", () => {
    enter(slot());
    expect(flyout()).toBeNull();
    vi.advanceTimersByTime(200);
    expect(offered()).toEqual(["line", "polyline", "pen"]);
  });

  it("opens none for a pointer that only passes over the button", () => {
    enter(slot());
    vi.advanceTimersByTime(50);
    leave(slot());
    vi.advanceTimersByTime(1000);
    expect(flyout()).toBeNull();
  });

  it("stays open across the gap onto the flyout, and closes once the pointer is off both", () => {
    enter(slot());
    vi.advanceTimersByTime(200);
    leave(slot());
    vi.advanceTimersByTime(60); // still crossing the gap
    expect(flyout()).not.toBeNull();

    enter(flyout()!);
    vi.advanceTimersByTime(1000);
    expect(flyout()).not.toBeNull();

    leave(flyout()!);
    vi.advanceTimersByTime(200);
    expect(flyout()).toBeNull();
  });

  it("a flyout opened by its corner mark stays open when the mouse leaves", () => {
    slot()
      .querySelector<HTMLElement>(".flyout-mark")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    enter(slot());
    vi.advanceTimersByTime(200);
    leave(slot());
    vi.advanceTimersByTime(1000);
    expect(flyout()).not.toBeNull();
  });

  it("a touch has no hover, so touching the button does not open the flyout", () => {
    const touch = new Event("pointerenter");
    Object.defineProperty(touch, "pointerType", { value: "touch" });
    slot().dispatchEvent(touch);
    vi.advanceTimersByTime(1000);
    expect(flyout()).toBeNull();
  });
});
