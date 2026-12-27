// @vitest-environment happy-dom
/**
 * A job keeps its own copy of each library tool, so editing the Tool Library
 * changes no toolpath. These drive the two ways a job's copy may change, and
 * everything that must NOT change it:
 *
 *  - the notice in the Toolpaths panel, which says a copy differs from the
 *    library and brings it up to date on a click;
 *  - Load from Library in the toolpath dialog, which counts only on Apply.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { applyMaterial } from "../src/cam/applyMaterial";
import { generateGCode } from "../src/cam/gcode";
import { libraryToolChanges, updateJobTool } from "../src/cam/libraryChanges";
import { loadLibrary, saveLibrary } from "../src/cam/toolLibrary";
import { embedTool, linkOpToTool } from "../src/cam/toolPick";
import type { CAMOperation, ToolDef } from "../src/cam/types";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

const EM_18 = "builtin-em-3175"; // 1/8" end mill, T1
const EM_14 = "builtin-em-635"; // 1/4" end mill, T2
const VBIT_60 = "builtin-vbit-60"; // T3

beforeEach(() => {
  localStorage.clear();
  loadLibrary();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

/** Edit one library tool the way the Tool Library dialog does: change it and save. */
function editLibrary(id: string, change: Partial<ToolDef>): void {
  const tools = loadLibrary();
  const tool = tools.find((t) => t.id === id);
  if (!tool) throw new Error(`no ${id} in the library`);
  Object.assign(tool, change);
  saveLibrary(tools);
}

const libTool = (id: string): ToolDef => loadLibrary().find((t) => t.id === id)!;
const jobTool = (doc: CADDocument, id: string): ToolDef | undefined => doc.tools.find((t) => t.id === id);

/** A rectangle with `n` outside profiles on library tool `id`, made through the dialog's own Apply. */
function job(n: number, id = EM_14): { doc: CADDocument; host: HTMLElement; undo: () => void } {
  const doc = new CADDocument({ width: 300, height: 200 });
  const rect = new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 });
  doc.add(rect);
  const stack: ReturnType<CADDocument["snapshot"]>[] = [];
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc, () => stack.push(doc.snapshot()));
  for (let i = 0; i < n; i++) {
    rect.selected = true;
    const dialog = openNew(host);
    load(dialog, id);
    apply(dialog);
  }
  stack.length = 0;
  return { doc, host, undo: () => doc.restore(stack.pop()!) };
}

function openNew(host: HTMLElement): HTMLElement {
  [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")]
    .find((b) => b.textContent?.includes("Add Toolpath"))!
    .click();
  return document.querySelector(".tp-dialog") as HTMLElement;
}
const button = (root: ParentNode, label: string): HTMLButtonElement => {
  const b = [...root.querySelectorAll("button")].find((x) => x.textContent === label);
  if (!b) throw new Error(`no "${label}" button`);
  return b;
};
function load(dialog: HTMLElement, id: string): void {
  button(dialog, "Load from Library").click();
  const name = libTool(id).name;
  [...dialog.querySelectorAll<HTMLElement>(".tp-lib-row")].find((r) => r.textContent?.includes(name))!.click();
}
const apply = (dialog: HTMLElement): void => dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
const notice = (host: HTMLElement): HTMLElement => host.querySelector('[data-testid="library-changes"]') as HTMLElement;

describe("Load from Library in the toolpath dialog counts only on Apply", () => {
  test("Cancel puts the job's copy back", () => {
    const { doc, host } = job(2);
    editLibrary(EM_14, { feedrate: 2000 });
    const dialog = openNew(host);
    load(dialog, EM_14);
    button(dialog, "Cancel").click();
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
  });

  test("Undo after Apply puts the job's copy back", () => {
    const { doc, host, undo } = job(2);
    editLibrary(EM_14, { feedrate: 2000 });
    const dialog = openNew(host);
    load(dialog, EM_14);
    apply(dialog);
    // Control: it did change, for every toolpath on the tool.
    expect(jobTool(doc, EM_14)?.feedrate).toBe(2000);
    undo();
    expect(doc.operations).toHaveLength(2);
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
  });

  test("a tool tried and not kept does not change the toolpaths already on it", () => {
    const { doc, host } = job(2);
    editLibrary(EM_14, { feedrate: 2000 });
    const dialog = openNew(host);
    load(dialog, EM_14);
    load(dialog, EM_18);
    apply(dialog);
    expect(doc.operations).toHaveLength(3);
    expect(doc.operations.filter((o) => o.toolId === EM_18)).toHaveLength(1);
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
  });

  test("the dialog says how many other toolpaths change, and only when some do", () => {
    const { host } = job(2);
    const note = (d: HTMLElement) => d.querySelector('[data-testid="toolpath-reload-note"]') as HTMLElement;
    let dialog = openNew(host);
    load(dialog, EM_14);
    expect(note(dialog).hidden).toBe(true); // same numbers: nothing to say
    button(dialog, "Cancel").click();
    editLibrary(EM_14, { feedrate: 2000 });
    dialog = openNew(host);
    load(dialog, EM_14);
    expect(note(dialog).hidden).toBe(false);
    expect(note(dialog).textContent).toContain("2 other toolpaths");
    load(dialog, EM_18);
    expect(note(dialog).hidden).toBe(true);
  });

  test("opening another toolpath over the dialog is a Cancel too", () => {
    const { doc, host } = job(2);
    editLibrary(EM_14, { feedrate: 2000 });
    load(openNew(host), EM_14);
    // The panel stays clickable while the dialog is up, so this is one click away.
    const second = openNew(host);
    expect(document.querySelectorAll(".tp-dialog")).toHaveLength(1);
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
    button(second, "Cancel").click();
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
  });

  test("editing one toolpath: it is not one of the others", () => {
    const { host } = job(2);
    editLibrary(EM_14, { feedrate: 2000 });
    host.querySelector<HTMLButtonElement>('button[title="Edit"]')!.click();
    const dialog = document.querySelector(".tp-dialog") as HTMLElement;
    load(dialog, EM_14);
    const note = dialog.querySelector('[data-testid="toolpath-reload-note"]') as HTMLElement;
    expect(note.textContent).toContain("1 other toolpath on");
    // Typing a feed takes this toolpath off the tool, so the others keep theirs.
    const feed = [...dialog.querySelectorAll(".tp-field")]
      .find((f) => f.querySelector("label")?.textContent?.startsWith("Feed"))!
      .querySelector("input") as HTMLInputElement;
    feed.value = "70";
    feed.dispatchEvent(new Event("change"));
    expect(note.hidden).toBe(true);
  });
});

describe("the panel says when a tool in the job differs from the library", () => {
  const program = (doc: CADDocument): string => generateGCode(doc.operations, doc);
  const rows = (host: HTMLElement) => [...notice(host).querySelectorAll<HTMLElement>(".cam-library-change")];

  test("control: nothing edited, nothing said", () => {
    const { host } = job(2);
    expect(notice(host).hidden).toBe(true);
  });

  test("a library edit shows at once, names what differs, and changes no toolpath", () => {
    const { doc, host } = job(2);
    const before = program(doc);
    editLibrary(EM_14, { feedrate: 2032, spindleSpeed: 16000 });
    expect(notice(host).hidden).toBe(false);
    const text = rows(host).map((r) => r.textContent).join("\n");
    expect(text).toContain('1/4" End Mill');
    // The tool's own unit: 1524 and 2032 mm/min are 60 and 80 in/min.
    expect(text).toContain("Feed (in/min): 60.0 → 80.0");
    expect(text).toContain("Spindle (rpm): 18000 → 16000");
    expect(text).toContain("Used by 2 toolpaths");
    expect(program(doc)).toBe(before);
  });

  test("Update changes the program of every toolpath on the tool; Undo puts it back", () => {
    const { doc, host, undo } = job(2);
    const before = program(doc);
    editLibrary(EM_14, { feedrate: 2032 });
    button(notice(host), "Update").click();
    expect(notice(host).hidden).toBe(true);
    expect(program(doc)).toContain("F2032");
    expect(program(doc)).not.toContain("F1524");
    expect(doc.operations.map((o) => o.feedrate)).toEqual([2032, 2032]);
    undo();
    expect(program(doc)).toBe(before);
  });

  test("a new diameter moves the path", () => {
    const { doc, host } = job(1);
    const before = program(doc);
    editLibrary(EM_14, { diameter: 6 });
    button(notice(host), "Update").click();
    expect(jobTool(doc, EM_14)?.diameter).toBe(6);
    // Outside a 0..100 square, the tool centre runs half a diameter out.
    expect(before).toContain("X103.175 ");
    expect(program(doc)).toContain("X103 ");
    expect(program(doc)).not.toContain("X103.175 ");
  });

  test("a new tool number is not a difference, and an update leaves the job's numbers alone", () => {
    const { doc, host } = job(1);
    const n = doc.operations[0].toolNumber;
    editLibrary(EM_14, { number: 42, name: "Renamed" });
    expect(notice(host).hidden).toBe(true);
    editLibrary(EM_14, { feedrate: 2032 });
    button(notice(host), "Update").click();
    expect(doc.operations[0].toolNumber).toBe(n);
  });

  test("a stepdown follows the library only where it is still the tool's own", () => {
    editLibrary(EM_14, { stepdown: 2 });
    const { doc, host } = job(3);
    doc.operations[1].stepdown = 0.5; // typed
    doc.operations[2].paramExprs = { stepdown: "stock / 9" }; // a formula
    editLibrary(EM_14, { stepdown: 3 });
    expect(notice(host).textContent).toContain("Used by 1 toolpath");
    button(notice(host), "Update").click();
    expect(doc.operations.map((o) => o.stepdown)).toEqual([3, 0.5, 2]);
  });

  test("a stepdown nobody is still on is not worth a notice", () => {
    editLibrary(EM_14, { stepdown: 2 });
    const { doc, host } = job(1);
    doc.operations[0].stepdown = 0.5;
    editLibrary(EM_14, { stepdown: 3 });
    expect(notice(host).hidden).toBe(true);
  });

  test("a toolpath whose feed was typed has left the tool: not counted, not changed", () => {
    const { doc, host } = job(2);
    Object.assign(doc.operations[1], { toolId: undefined, feedrate: 700 });
    editLibrary(EM_14, { feedrate: 2032 });
    expect(notice(host).textContent).toContain("Used by 1 toolpath");
    button(notice(host), "Update").click();
    expect(doc.operations[1].feedrate).toBe(700);
  });

  test("Keep hides it until the library changes again", () => {
    const { doc, host } = job(1);
    editLibrary(EM_14, { feedrate: 2032 });
    button(notice(host), "Keep").click();
    doc.emitChange();
    expect(notice(host).hidden).toBe(true);
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
    editLibrary(EM_14, { feedrate: 2540 });
    expect(notice(host).hidden).toBe(false);
  });

  test("two tools: updating one leaves the other listed", () => {
    const { doc, host } = job(1);
    const vbit = embedTool(doc.tools, libTool(VBIT_60), undefined);
    const op: CAMOperation = { ...doc.operations[0], id: "second", paramExprs: undefined };
    linkOpToTool(op, vbit);
    doc.operations.push(op);
    editLibrary(EM_14, { feedrate: 2032 });
    editLibrary(VBIT_60, { vAngle: 45 });
    expect(rows(host).map((r) => r.dataset.toolId)).toEqual([EM_14, VBIT_60]);
    button(rows(host)[1], "Update").click();
    expect(rows(host).map((r) => r.dataset.toolId)).toEqual([EM_14]);
    expect(jobTool(doc, VBIT_60)?.vAngle).toBe(45);
    expect(jobTool(doc, EM_14)?.feedrate).toBe(1524);
  });

  test("a library entry turned into another type of cutter is not offered", () => {
    const { host } = job(1);
    editLibrary(EM_14, { toolType: "v-bit", vAngle: 60, feedrate: 500 });
    expect(notice(host).hidden).toBe(true);
  });

  test("a tool deleted from the library is not offered", () => {
    const { host } = job(1);
    saveLibrary(loadLibrary().filter((t) => t.id !== EM_14));
    expect(notice(host).hidden).toBe(true);
  });

  test("a laser job never shows it", () => {
    const { doc, host } = job(1);
    editLibrary(EM_14, { feedrate: 2032 });
    expect(notice(host).hidden).toBe(false);
    doc.machineKind = "laser";
    doc.emitChange();
    expect(notice(host).hidden).toBe(true);
  });

  test("with a material set, its published feeds stand, so a library feed is no difference", () => {
    const { doc, host } = job(1);
    applyMaterial(doc, "hardwood");
    doc.emitChange();
    const feed = jobTool(doc, EM_14)!.feedrate;
    editLibrary(EM_14, { feedrate: 2032 });
    expect(notice(host).hidden).toBe(true);
    // Control: what the material does not set still counts, and keeps the published feed.
    editLibrary(EM_14, { safeZ: 12 });
    expect(notice(host).hidden).toBe(false);
    button(notice(host), "Update").click();
    expect(jobTool(doc, EM_14)).toMatchObject({ safeZ: 12, feedrate: feed });
  });

  test("a job saved and opened again compares the same, rounding included", () => {
    const { doc } = job(1);
    const again = new CADDocument({ width: 10, height: 10 });
    applyFile(again, parseRcam(JSON.stringify(serializeDoc(doc, "job"))));
    expect(again.operations).toHaveLength(1);
    expect(libraryToolChanges(again, loadLibrary())).toEqual([]);
  });

  test("updating a tool the job does not have does nothing", () => {
    const { doc } = job(1);
    updateJobTool(doc, libTool(VBIT_60));
    expect(jobTool(doc, VBIT_60)).toBeUndefined();
  });
});

describe("the examples open without a notice on a fresh library", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");
  const files = readdirSync(dir).filter((f) => f.endsWith(".rcam"));

  test("control: there are examples to check", () => expect(files.length).toBeGreaterThan(5));

  test.each(files)("%s", (file) => {
    const doc = new CADDocument({ width: 10, height: 10 });
    applyFile(doc, parseRcam(readFileSync(join(dir, file), "utf8")));
    expect(libraryToolChanges(doc, loadLibrary()).map((c) => [c.tool.name, c.changes])).toEqual([]);
  });
});
