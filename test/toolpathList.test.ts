// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity, RectEntity } from "../src/model/entities";
import { OpEstimateManager } from "../src/ui/camBar/opEstimateManager";
import { depthText } from "../src/ui/camBar/opItemBuilder";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * The toolpath list: two lines a toolpath, a depth that says it is one, and Generate
 * outside the part that scrolls. What needs a layout is in e2e/toolpath-list.e2e.ts.
 */

let doc: CADDocument;
let host: HTMLElement;

const op = (over: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    id: `op${doc.operations.length}`,
    name: "Pocket",
    type: "pocket",
    entityIds: ["r"],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 800,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -5,
    stepdown: 1,
    stepover: 0.4,
    ...over,
  }) as CAMOperation;

function mount(...ops: Partial<CAMOperation>[]): void {
  for (const o of ops) doc.operations.push(op(o));
  mountCamBar(host, doc);
}

const row = (i = 0) => host.querySelectorAll<HTMLElement>(".tp-op-item")[i];
/** What a row reads, line by line, without the time and the buttons. */
const lines = (el: HTMLElement) =>
  [...el.children].map((l) =>
    [...l.querySelectorAll(".tp-op-name,.tp-op-params,.tp-op-depth")]
      .map((e) => e.textContent)
      .join(" · ") || l.textContent,
  );

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  doc = new CADDocument({ width: 200, height: 100 }, "mm");
  const r = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 40 }));
  (r as { id: string }).id = "r";
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  closeAllModals();
  vi.restoreAllMocks();
});

describe("a row", () => {
  test("is two lines: the name, then the tool and how deep", () => {
    mount({ name: "Hinge cups", depth: -11 });
    expect(lines(row())).toEqual(["Hinge cups", "T1 ⌀6 End Mill · 11 mm deep"]);
  });

  test("has a third only for a warning", () => {
    mount({ entityIds: [] });
    expect(lines(row())).toHaveLength(3);
    expect(lines(row())[2]).toMatch(/cuts nothing/);
  });

  test("keeps what it cuts in its tooltip", () => {
    mount({ name: "Hinge cups" });
    expect(row().title).toMatch(/^Hinge cups\n/);
    expect(row().title).toContain("cuts 1 shape");
  });

  test("a laser's says power and speed, and no depth", () => {
    doc.machineKind = "laser";
    mount({ type: "profile", side: "outside", laserPower: 80, laserPasses: 2 });
    expect(row().querySelector(".tp-op-params")?.textContent).toMatch(/^80% · 2×/);
    expect(row().querySelector(".tp-op-depth")).toBeNull();
  });

  test("shows its eye while its path is switched off, and not otherwise", () => {
    mount({}, {});
    doc.hiddenBackplotOpIds.add("op1");
    doc.emitViewChange();
    expect(row(0).querySelector(".tp-path-off")).toBeNull();
    expect(row(1).querySelector(".tp-path-off")).not.toBeNull();
  });
});

describe("how deep", () => {
  test.each([
    ["a plain cut", {}, "5 mm deep"],
    ["not a round number", { depth: -3.175 }, "3.17 mm deep"],
    ["starting below the surface", { depth: -6, startDepth: -3 }, "6 mm deep (from 3)"],
    ["a V-carve with a floor", { type: "vcarve", depth: -2 }, "max 2 mm deep"],
    ["a V-carve without one", { type: "vcarve", depth: 0 }, "to a point"],
  ] as [string, Partial<CAMOperation>, string][])("%s", (_name, over, expected) => {
    expect(depthText(op(over), doc)).toBe(expected);
  });

  test("a carved picture is only that deep where it is darkest", () => {
    const img = doc.add(new RasterImageEntity("img", { x: 0, y: 0 }, 50, 50, 0));
    expect(depthText(op({ type: "engrave", entityIds: [img.id], depth: -4 }), doc)).toBe(
      "max 4 mm deep",
    );
    // Control: the same engrave on a line is that deep all along.
    expect(depthText(op({ type: "engrave", depth: -4 }), doc)).toBe("4 mm deep");
  });

  test("in the project's unit", () => {
    doc.displayUnit = "in";
    expect(depthText(op({ depth: -12.7 }), doc)).toBe("0.5 in deep");
  });
});

describe("under the list", () => {
  test("Generate, Send and what is ticked are outside the part that scrolls, and so is Add", () => {
    mount({});
    const content = host.querySelector(".cam-content") as HTMLElement;
    const labels = [...host.querySelectorAll("button")]
      .filter((b) => !content.contains(b))
      .map((b) => b.textContent);
    for (const l of ["+ Add Toolpath", "Generate G-code", "Send to machine"])
      expect(labels).toContain(l);
    expect(content.contains(row())).toBe(true); // control: the list does scroll

    const tick = row().querySelector<HTMLInputElement>(".tp-select") as HTMLInputElement;
    tick.click();
    const chosen = host.querySelector<HTMLElement>(".cam-export-sel-btn") as HTMLElement;
    expect(chosen.style.display).toBe("");
    expect(content.contains(chosen)).toBe(false);
  });

  const summary = () => host.querySelector<HTMLElement>(".cam-job-summary") as HTMLElement;

  test("counts toolpaths and the tools to have ready", () => {
    mount({ toolNumber: 1 }, { toolNumber: 2 }, { toolNumber: 2 });
    expect(summary().textContent).toBe("3 toolpaths · 2 tools");
  });

  test("an empty job has nothing to count", () => {
    mount();
    expect(summary().hidden).toBe(true);
  });

  test("the time waits for every toolpath, then adds them up", () => {
    const cached = vi.spyOn(OpEstimateManager.prototype, "getCached");
    cached.mockImplementation((o) => (o.id === "op0" ? 60 : undefined));
    mount({}, {});
    expect(summary().textContent).toBe("2 toolpaths · 1 tool"); // not "1 min"
    cached.mockImplementation((o) => (o.id === "op0" ? 60 : 180));
    doc.emitChange();
    expect(summary().textContent).toBe("2 toolpaths · 1 tool · ~4 min");
  });

  test("a time that arrives later reaches it without the list being redrawn", async () => {
    doc.operations.push(op({}));
    const est = new OpEstimateManager(
      doc,
      () => ({}) as never,
      async (_d, ops) => ops.map((o) => ({ id: o.id, seconds: 30 })) as never,
    );
    est.registerElement("op0", document.createElement("span"));
    expect(est.totalSeconds()).toBeNull();
    const heard = new Promise<void>((done) => {
      est.onTimes = done;
    });
    est.scheduleOpEstimates();
    await heard;
    expect(est.totalSeconds()).toBe(30);
    est.dispose();
  });
});

describe("clicking", () => {
  const click = (el: HTMLElement, detail: number) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));

  test("a list that would be redrawn between press and release waits for the click", async () => {
    mount({ name: "Hinge cups" });
    const pressed = row();
    pressed.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    doc.operations[0].name = "Renamed";
    doc.emitChange(); // a time or a path that arrives now
    expect(row()).toBe(pressed);
    pressed.dispatchEvent(new Event("pointerup", { bubbles: true }));
    click(pressed, 1);
    await new Promise((r) => setTimeout(r, 5));
    expect(row()).not.toBe(pressed);
    expect(row().querySelector(".tp-op-name")?.textContent).toBe("Renamed");
    expect(row().classList.contains("tp-op-active")).toBe(true);
  });

  test("a row that is dragged away lets go of the list too", async () => {
    mount({ name: "Hinge cups" });
    const pressed = row();
    pressed.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    doc.emitChange();
    pressed.dispatchEvent(new Event("dragend", { bubbles: true })); // with no pointer event
    await new Promise((r) => setTimeout(r, 5));
    expect(row()).not.toBe(pressed);
  });

  test("nor is it redrawn under the second press of a quick double-click", async () => {
    mount({ name: "Hinge cups" });
    const pressed = row();
    const pointer = (type: string) => pressed.dispatchEvent(new Event(type, { bubbles: true }));
    pointer("pointerdown");
    pointer("pointerup");
    click(pressed, 1);
    pointer("pointerdown");
    await new Promise((r) => setTimeout(r, 5));
    expect(row()).toBe(pressed);
    pointer("pointerup");
    click(pressed, 2);
    expect(document.querySelector(".tp-dialog")).not.toBeNull();
  });

  test("once brings its path forward, the second of a double-click opens it", () => {
    mount({ name: "Hinge cups" });
    click(row(), 1);
    expect(row().classList.contains("tp-op-active")).toBe(true);
    expect(document.querySelector(".tp-dialog")).toBeNull();
    // The list was rebuilt in between, so this is another element.
    click(row(), 2);
    expect(document.querySelector(".tp-dialog")).not.toBeNull();
  });
});
