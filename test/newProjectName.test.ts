// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { CADDocument } from "../src/model/document";
import { LineEntity } from "../src/model/entities";
import { ProjectManager } from "../src/io/projectManager";

/**
 * A new project must not be named after the drawing it just discarded.
 *
 * `documentClear.test.ts` already guards this bug class — "New Project inherits
 * the old drawing's CAM state" — but only over `CADDocument.clear()`. The file
 * name is not a document field; it lives on ProjectManager, so it sat outside
 * that guard and kept being inherited.
 *
 * What makes it more than cosmetic in a CAM app: the exported program's name is
 * built from the project name. Start a new job from an open one, accept the
 * dialog, and the G-code lands on the machine as `OldPart_all_<date>.nc` — two
 * unrelated programs sharing a base name on the same SD card.
 *
 * Every comparable tool names a fresh document freshly: Fusion "Untitled",
 * AutoCAD "Drawing1", Word "Document1". The name is still an editable field in
 * the dialog, so carrying it is a one-keystroke choice rather than a default.
 */
describe("New Project naming", () => {
  let doc: CADDocument;
  let pm: ProjectManager;

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 400, height: 300 });
    pm = new ProjectManager(doc, {
      onDocumentChange: () => {},
      onDirtyChanged: () => {},
      onSolve: () => {},
      onFitView: () => {},
      onCloseEditors: () => {},
      onDiagnostics: () => {},
    });
  });

  const dialogName = () =>
    (document.querySelector("#npd-backdrop .tp-name-input") as HTMLInputElement | null)?.value;
  const create = () =>
    (document.querySelector("#npd-backdrop .tp-apply-btn") as HTMLButtonElement).click();

  it("offers Untitled, not the name of the drawing being replaced", () => {
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    pm.currentFileName = "Bracket v1";

    pm.fileNew();
    expect(dialogName()).toBe("Untitled");

    create();
    expect(pm.currentFileName).toBe("Untitled");
  });

  it("still honours a name the user types", () => {
    pm.currentFileName = "Bracket v1";
    pm.fileNew();
    (document.querySelector("#npd-backdrop .tp-name-input") as HTMLInputElement).value =
      "Bracket v2";
    create();
    expect(pm.currentFileName).toBe("Bracket v2");
  });

  /**
   * A default must be a round number in whatever unit it is shown in.
   *
   * The stock defaults were 200 x 150 x 10 mm converted on demand, so an inch
   * user's very first screen offered a blank of 7.874 x 5.906 x 0.394 in —
   * numbers that read as a measurement of some specific part rather than a
   * starting point. Same lesson as the Fit-to-canvas margin, which showed a flat
   * 10mm as "0.394" and now picks a round number per unit.
   *
   * Switching units is the path that matters: the dialog opens in mm, so an inch
   * user reaches inches by changing the selector, and converting what is in the
   * boxes is exactly what put the awkward numbers there.
   */
  const stockField = (label: string): HTMLInputElement => {
    const rows = [...document.querySelectorAll("#npd-backdrop label")];
    const lab = rows.find((l) => l.textContent?.trim() === label);
    if (!lab) throw new Error(`no "${label}" row in the dialog`);
    let n: HTMLElement | null = lab.parentElement;
    for (let i = 0; i < 3 && n; i++) {
      const inp = n.querySelector("input[type=text]") as HTMLInputElement | null;
      if (inp) return inp;
      n = n.parentElement;
    }
    throw new Error(`no input beside "${label}"`);
  };
  const setUnit = (u: string): void => {
    const sel = document.querySelector("#npd-backdrop select") as HTMLSelectElement;
    sel.value = u;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const stock = () => ({
    w: stockField("Width").value,
    h: stockField("Height").value,
    t: stockField("Thickness").value,
  });

  it("offers a round blank in millimetres", () => {
    // The control for the inch case below: both readings come from the same
    // defaults, so neither can be a hardcoded string.
    pm.fileNew();
    expect(stock()).toEqual({ w: "200.00", h: "150.00", t: "10.00" });
  });

  it("offers a round blank in inches, not the millimetre one converted", () => {
    pm.fileNew();
    setUnit("in");
    // 8 x 6 x 1/2, the nearest round blank to 200 x 150 x 10.
    expect(stock()).toEqual({ w: "8.000", h: "6.000", t: "0.500" });
    // What it used to say, and the whole point of the change.
    expect(stockField("Width").value).not.toBe("7.874");
  });

  it("keeps a size the user actually typed, converting it honestly", () => {
    // The other half: defaults belong to the unit, but a number the user chose
    // is theirs. Snapping a typed 123.4mm to 8in would be a silent 65% edit.
    pm.fileNew();
    const w = stockField("Width");
    w.value = "123.4";
    w.dispatchEvent(new Event("input", { bubbles: true }));
    setUnit("in");
    expect(w.value).toBe("4.858");
    // ...while the fields beside it, untouched, still take the inch default.
    expect(stockField("Height").value).toBe("6.000");
  });

  it("does not drift when the unit is switched back and forth", () => {
    pm.fileNew();
    setUnit("in");
    setUnit("mm");
    expect(stock()).toEqual({ w: "200.00", h: "150.00", t: "10.00" });
  });
});
