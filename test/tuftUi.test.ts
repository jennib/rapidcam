// @vitest-environment happy-dom
/**
 * The tufting machine type in the running UI: the toolpath dialog a tufting
 * document opens, Machine Settings' gun section, and the canvas backplot.
 *
 * Each test asks what a user would see or what a click would write, because
 * the defect this codebase leaks is "the app says something untrue" — a mill
 * field shown on a tufting job, a setting saved that the generator can't use,
 * a preview drawn on the wrong side of the frame — and a green typecheck sees
 * none of them.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpBackplotResult } from "../src/cam/gcodeWorkerClient";
import { parseGcodePath } from "../src/cam/gcodePath";
import { sanitizeTuftMachine } from "../src/cam/tufting/tuftMachine";
import type { CAMOperation } from "../src/cam/types";
import { getTuftMachine } from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import { CADDocument } from "../src/model/document";
import { LineEntity, RectEntity } from "../src/model/entities";
import { CamBackplotManager } from "../src/ui/camBar/camBackplotManager";
import { closeAllModals } from "../src/ui/modal";
import { showMachineSettingsDialog } from "../src/ui/postSettingsDialog";
import { mountCamBar } from "./support/camBar";

/**
 * Rows a mill toolpath shows on open that mean nothing to a tufting gun. (The
 * spindle and plunge rows live in the tool section, which opens collapsed even
 * on a mill — so the section's own summary stands in for them below.)
 */
const MILL_ROWS = ["Depth", "Stepdown"];

function tuftDoc(): CADDocument {
  const doc = new CADDocument({ width: 400, height: 300 }, "mm");
  doc.machineKind = "tufting";
  return doc;
}

function openAddDialog(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const addBtn = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  ) as HTMLButtonElement | undefined;
  if (!addBtn) throw new Error("no '+ Add Toolpath' button");
  addBtn.click();
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

/** A field row by its label's start, and whether the user can see it. */
function row(root: HTMLElement, label: string): HTMLElement | undefined {
  return [...root.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  ) as HTMLElement | undefined;
}
const shown = (el: HTMLElement | undefined | null): boolean => {
  for (let e = el; e; e = e.parentElement) if (e.style.display === "none") return false;
  return !!el;
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

describe("the toolpath dialog on a tufting job", () => {
  it("offers only the two tufting types, fill first", () => {
    const dialog = openAddDialog(tuftDoc());
    const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]');
    expect([...(sel?.options ?? [])].map((o) => o.value)).toEqual(["tuft-fill", "tuft-line"]);
    expect(sel?.value).toBe("tuft-fill");
  });

  it("shows the tufting rows and none of a mill's", () => {
    const dialog = openAddDialog(tuftDoc());
    expect(shown(row(dialog, "Stitch speed"))).toBe(true);
    expect(shown(row(dialog, "Row spacing"))).toBe(true);
    expect(shown(row(dialog, "Rows run"))).toBe(true);
    for (const mill of MILL_ROWS)
      expect(shown(row(dialog, mill)), `${mill} on a tufting job`).toBe(false);
    expect(shown(dialog.querySelector(".tp-tool-summary")), "the tool section").toBe(false);
  });

  it("control: those mill rows exist and show on a mill, so their absence above means something", () => {
    const mill = new CADDocument({ width: 400, height: 300 }, "mm");
    const r = mill.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }, "R1"));
    r.selected = true;
    const dialog = openAddDialog(mill);
    for (const label of MILL_ROWS) expect(shown(row(dialog, label)), label).toBe(true);
    expect(shown(dialog.querySelector(".tp-tool-summary")), "the tool section").toBe(true);
    expect(shown(row(dialog, "Stitch speed"))).toBe(false);
  });

  it("shows no section but the geometry and its own — on open and after a type change", () => {
    // The drive that found the inlay fit's "Pocket depth" and "Glue gap" on a
    // tufting background: every other section decides its own visibility only
    // when its update runs, so asking about named rows missed a whole section.
    const titles = (dialog: HTMLElement): string[] =>
      [...dialog.querySelectorAll<HTMLElement>(".tp-dialog-section-title")]
        .filter((h) => shown(h))
        .map((h) => (h.textContent ?? "").trim().toLowerCase());
    const dialog = openAddDialog(tuftDoc());
    expect(titles(dialog)).toEqual(["geometry", "tufting"]);
    const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]');
    if (!sel) throw new Error("no type select");
    sel.value = "tuft-line";
    sel.dispatchEvent(new Event("change"));
    expect(titles(dialog)).toEqual(["geometry", "tufting"]);
  });

  it("a line hides the rows only a fill reads", () => {
    const dialog = openAddDialog(tuftDoc());
    const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]');
    if (!sel) throw new Error("no type select");
    sel.value = "tuft-line";
    sel.dispatchEvent(new Event("change"));
    expect(shown(row(dialog, "Stitch speed"))).toBe(true);
    expect(shown(row(dialog, "Row spacing"))).toBe(false);
    expect(shown(row(dialog, "Rows run"))).toBe(false);
    expect(shown(row(dialog, "Stop to change yarn"))).toBe(true);
  });

  it("Apply writes a fill with only the fields that do something", () => {
    const doc = tuftDoc();
    const r = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }, "R1"));
    r.selected = true;
    const dialog = openAddDialog(doc);
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();
    expect(doc.operations).toHaveLength(1);
    const op = doc.operations[0];
    expect(op).toMatchObject({
      type: "tuft-fill",
      name: "Tuft Fill 1",
      entityIds: ["R1"],
      tuftRowSpacing: 4,
      // Across: the default since rows across could be joined end to end.
      tuftFillAngle: 0,
    });
    // The two default-on switches are only ever written as false.
    expect("tuftOutline" in op && op.tuftOutline !== undefined).toBe(false);
    expect(op.tuftPause).toBeUndefined();
  });

  it("an open line picked on its own opens as a Tuft Line", () => {
    const doc = tuftDoc();
    const l = doc.add(new LineEntity({ x: 10, y: 10 }, { x: 90, y: 40 }, "L1"));
    l.selected = true;
    const dialog = openAddDialog(doc);
    expect(dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]')?.value).toBe(
      "tuft-line",
    );
  });
});

describe("toolpath cards on a tufting job", () => {
  it("say a yarn change only where the program stops for one, and give the rows a unit", () => {
    const doc = tuftDoc();
    doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }, "R1"));
    const op = (id: string, name: string): CAMOperation =>
      ({
        id,
        name,
        type: "tuft-fill",
        entityIds: ["R1"],
        side: "outside",
        toolType: "end-mill",
        toolNumber: 1,
        diameter: 6,
        feedrate: 1200,
        plungeRate: 300,
        spindleSpeed: 0,
        safeZ: 5,
        depth: -3,
        stepdown: 1,
        stepover: 0.4,
        tuftRowSpacing: 4,
      }) as CAMOperation;
    doc.operations.push(op("a", "First"), op("b", "Second"));
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const params = [...host.querySelectorAll(".tp-op-item")].map(
      (c) => c.querySelector(".tp-op-params")?.textContent ?? "",
    );
    expect(params).toHaveLength(2);
    expect(params[0]).not.toMatch(/yarn change/);
    expect(params[1]).toMatch(/yarn change/);
    expect(params[0]).toMatch(/rows 4(\.00)? mm, horizontal/);
  });
});

describe("Machine Settings: the tufting gun", () => {
  const open = (doc: CADDocument): HTMLElement => {
    showMachineSettingsDialog({ doc, pushHistory: () => {} });
    const dlg = document.querySelector(".post-settings-dialog") as HTMLElement | null;
    if (!dlg) throw new Error("Machine Settings did not open");
    return dlg;
  };
  const field = (dlg: HTMLElement, label: string): HTMLInputElement => {
    const lab = [...dlg.querySelectorAll("label")].find((l) =>
      l.textContent?.trim().startsWith(label),
    );
    const input = lab?.parentElement?.querySelector("input, select");
    if (!input) throw new Error(`no field "${label}"`);
    return input as HTMLInputElement;
  };
  const save = (dlg: HTMLElement): void => {
    const btn = [...dlg.querySelectorAll("button")].find((b) => b.textContent === "Save");
    if (!btn) throw new Error("no Save");
    btn.click();
  };

  it("shows the gun's settings and hides the mill's for a tufting machine", () => {
    const dlg = open(tuftDoc());
    expect(shown(dlg.querySelector(".post-settings-tufting"))).toBe(true);
    const pp = [...dlg.querySelectorAll("label")].find((l) => l.textContent === "Post-processor");
    expect(shown(pp ?? null)).toBe(false);
    const tc = [...dlg.querySelectorAll("span")].find((s) =>
      s.textContent?.startsWith("Automatic tool changer"),
    );
    expect(shown(tc ?? null)).toBe(false);
  });

  it("is hidden for a mill, which shows its post-processor and tool changer instead", () => {
    const dlg = open(new CADDocument({ width: 200, height: 150 }));
    expect(shown(dlg.querySelector(".post-settings-tufting"))).toBe(false);
    const pp = [...dlg.querySelectorAll("label")].find((l) => l.textContent === "Post-processor");
    expect(shown(pp ?? null)).toBe(true);
    const tc = [...dlg.querySelectorAll("span")].find((s) =>
      s.textContent?.startsWith("Automatic tool changer"),
    );
    expect(shown(tc ?? null)).toBe(true);
  });

  it("saves what was typed, to the machine profile and not the drawing", () => {
    const doc = tuftDoc();
    const dlg = open(doc);
    field(dlg, "Needle in at Z").value = "-3.5";
    field(dlg, "Gun angles").value = "0, 90, 180";
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ workZ: -3.5, stops: [0, 90, 180], turn: "stops" });
    expect(JSON.stringify(doc.snapshot())).not.toContain("workZ");
  });

  it("saves the wait after gun off", () => {
    const dlg = open(tuftDoc());
    expect(field(dlg, "Wait after gun off").value).toBe("0");
    field(dlg, "Wait after gun off").value = "0.6";
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ gunOffDelay: 0.6 });
  });

  it("saves how a yarn change is posted", () => {
    const dlg = open(tuftDoc());
    const sel = dlg.querySelector<HTMLSelectElement>('[data-testid="tuft-yarn-change"]');
    if (!sel) throw new Error("no yarn change select");
    expect(shown(sel)).toBe(true);
    expect(sel.value).toBe("pause");
    sel.value = "m6";
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ yarnChange: "m6" });
    expect(open(tuftDoc()).querySelector<HTMLSelectElement>('[data-testid="tuft-yarn-change"]')?.value).toBe("m6");
  });

  it("refuses to save a wait after gun off that isn't a number", () => {
    const dlg = open(tuftDoc());
    field(dlg, "Wait after gun off").value = "half a second";
    save(dlg);
    expect(localStorage.getItem(StorageKeys.machineTufting)).toBeNull();
    expect(document.querySelector(".post-settings-dialog")).not.toBeNull(); // still open
  });

  it("offers turning in place, ticked to start with, and saves it unticked", () => {
    const dlg = open(tuftDoc());
    const box = [...dlg.querySelectorAll<HTMLLabelElement>("label.post-settings-check")]
      .find((l) => l.textContent?.startsWith("Turn in place with the needle in"))
      ?.querySelector<HTMLInputElement>("input[type=checkbox]");
    if (!box) throw new Error("no Turn in place box");
    expect(shown(box)).toBe(true);
    expect(box.checked).toBe(true);
    box.checked = false;
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ pivotInCloth: false });
  });

  it("leaves settings saved before Turn in place existed lifting to turn, until it is ticked", () => {
    // Saved for a gun the program lifted to turn, under a stop mode labelled
    // "needle out": the default must not start turning that needle in the cloth.
    localStorage.setItem(StorageKeys.machineTufting, JSON.stringify({ workZ: -3, stops: [0, 90, 180] }));
    expect(getTuftMachine().pivotInCloth).toBe(false);
    const dlg = open(tuftDoc());
    const box = [...dlg.querySelectorAll<HTMLLabelElement>("label.post-settings-check")]
      .find((l) => l.textContent?.startsWith("Turn in place with the needle in"))
      ?.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(box?.checked).toBe(false);
    // Nothing stored at all is a new machine, which gets the default.
    localStorage.removeItem(StorageKeys.machineTufting);
    expect(sanitizeTuftMachine(getTuftMachine()).pivotInCloth).toBe(true);
  });

  const stopBox = (dlg: HTMLElement): HTMLInputElement => {
    const box = [...dlg.querySelectorAll<HTMLLabelElement>("label.post-settings-check")]
      .find((l) => l.textContent?.startsWith("Stop the gun to turn"))
      ?.querySelector<HTMLInputElement>("input[type=checkbox]");
    if (!box) throw new Error("no Stop the gun box");
    return box;
  };

  it("offers stopping the gun to turn, ticked to start with, and saves it unticked", () => {
    const dlg = open(tuftDoc());
    const box = stopBox(dlg);
    expect(shown(box)).toBe(true);
    expect(box.checked).toBe(true);
    box.checked = false;
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ stopGunToTurn: false });
  });

  it("leaves a machine saved before Stop the gun existed running through its turns", () => {
    localStorage.setItem(StorageKeys.machineTufting, JSON.stringify({ workZ: -3, pivotInCloth: true }));
    expect(getTuftMachine().stopGunToTurn).toBe(false);
    expect(getTuftMachine().pivotInCloth).toBe(true);
    expect(stopBox(open(tuftDoc())).checked).toBe(false);
    localStorage.removeItem(StorageKeys.machineTufting);
    expect(sanitizeTuftMachine(getTuftMachine()).stopGunToTurn).toBe(true);
  });

  it("greys out Stop the gun when the gun doesn't turn in place", () => {
    const dlg = open(tuftDoc());
    const pivot = [...dlg.querySelectorAll<HTMLLabelElement>("label.post-settings-check")]
      .find((l) => l.textContent?.startsWith("Turn in place with the needle in"))
      ?.querySelector<HTMLInputElement>("input[type=checkbox]");
    if (!pivot) throw new Error("no Turn in place box");
    expect(stopBox(dlg).disabled).toBe(false);
    pivot.checked = false;
    pivot.dispatchEvent(new Event("change"));
    expect(stopBox(dlg).disabled).toBe(true);
  });

  it("offers which way A0 points, right to start with, says what that means, and saves it", () => {
    const dlg = open(tuftDoc());
    const sel = [...dlg.querySelectorAll<HTMLElement>(".post-settings-row")]
      .find((r) => r.textContent?.startsWith("A0 points"))
      ?.querySelector("select");
    if (!sel) throw new Error("no A0 points control");
    expect(shown(sel)).toBe(true);
    expect(sel.value).toBe("right");
    const note = dlg.querySelector(".post-settings-tufting .post-settings-note");
    expect(note?.textContent).toContain("A0 means the gun travels right");
    sel.value = "left";
    sel.dispatchEvent(new Event("change"));
    expect(note?.textContent).toContain("A0 means the gun travels left");
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ aZeroLeft: true });
  });

  it("saves the gun's turn speed, and refuses one it can't use", () => {
    const dlg = open(tuftDoc());
    expect(field(dlg, "Gun turn speed").value).toBe("0");
    field(dlg, "Gun turn speed").value = "-5";
    save(dlg);
    expect(localStorage.getItem(StorageKeys.machineTufting)).toBeNull();
    field(dlg, "Gun turn speed").value = "fast";
    save(dlg);
    expect(localStorage.getItem(StorageKeys.machineTufting)).toBeNull();
    field(dlg, "Gun turn speed").value = "1800";
    save(dlg);
    const stored = JSON.parse(localStorage.getItem(StorageKeys.machineTufting) ?? "{}");
    expect(stored).toMatchObject({ turnFeed: 1800 });
  });

  it("refuses to save a gun with no angles, or with the needle in and out at one Z", () => {
    const dlg = open(tuftDoc());
    field(dlg, "Gun angles").value = "none";
    save(dlg);
    expect(localStorage.getItem(StorageKeys.machineTufting)).toBeNull();
    expect(document.querySelector(".post-settings-dialog")).not.toBeNull(); // still open
    field(dlg, "Gun angles").value = "0, 180";
    field(dlg, "Needle out at Z").value = field(dlg, "Needle in at Z").value;
    save(dlg);
    expect(localStorage.getItem(StorageKeys.machineTufting)).toBeNull();
  });
});

describe("the canvas backplot of a tufting job", () => {
  /** A program the generator might post for a stitch at machine X390 (design X10, mirrored). */
  const PROGRAM = "G21\nG90\nG0 Z15\nG0 X390 Y10 A90\nG1 Z-2 F500\nG1 X390 Y60 F1000\nG0 Z15\n";

  const backplot = (doc: CADDocument, mirror: boolean): Promise<{ x: number; y: number }[]> => {
    const op = {
      id: "t1",
      name: "Line",
      type: "tuft-line",
      entityIds: ["L1"],
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 0,
      safeZ: 5,
      depth: -3,
      stepdown: 1,
      stepover: 0.4,
    } as CAMOperation;
    doc.add(new LineEntity({ x: 10, y: 10 }, { x: 10, y: 60 }, "L1"));
    doc.operations.push(op);
    const fn = async (_d: CADDocument, ops: CAMOperation[]): Promise<OpBackplotResult[]> =>
      ops.map((o) => ({ id: o.id, segments: parseGcodePath(PROGRAM).segments }));
    new CamBackplotManager(doc, () => ({ tufting: { mirror } }), fn).refresh();
    return new Promise((resolve) => {
      const t = setInterval(() => {
        const layer = doc.toolpathBackplots[0];
        if (!layer) return;
        clearInterval(t);
        resolve(layer.segments.filter((s) => !s.rapid).flatMap((s) => s.pts));
      }, 20);
    });
  };

  it("maps a mirrored program back onto the drawing", async () => {
    const pts = await backplot(tuftDoc(), true);
    expect(pts.length).toBeGreaterThan(0);
    for (const p of pts) expect(p.x).toBeCloseTo(10);
  });

  it("and leaves an unmirrored one where it is", async () => {
    const pts = await backplot(tuftDoc(), false);
    for (const p of pts) expect(p.x).toBeCloseTo(390);
  });

  it("draws a row as wide as the row spacing, not a cutter", async () => {
    const doc = tuftDoc();
    await backplot(doc, true);
    expect(doc.toolpathBackplots[0].diameter).toBe(4);
  });
});
