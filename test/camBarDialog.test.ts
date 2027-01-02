// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CAM_TERMS, VCARVE_FLAT_DEPTH_LABEL } from "../src/cam/camTerms";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity, RectEntity } from "../src/model/entities";
import { applyOpParam, makeVariable } from "../src/model/variables";
import { mountCamBar } from "./support/camBar";
import { libraryWithoutEndMills } from "./support/library";

/**
 * DOM-level cover for the Add-Toolpath dialog, which until now was guarded only
 * by the Playwright specs — a lot of weight on browser tests for a 3600-line
 * file whose bugs have all been logic, not rendering.
 *
 * Two bug classes are targeted, both of which have actually shipped:
 *
 *  - **Per-type field visibility.** camBar sets the same row-visibility rules
 *    TWICE: once inside the type `change` listener and once as the initial state
 *    (camBar.ts ~1488 and ~1530, near-identical blocks). A v-carve bug shipped
 *    precisely because a `replace_all` updated one copy and not the other, so
 *    *switching* the dropdown left Stepdown visible and V-carve pitch hidden
 *    while opening fresh was correct. Tests here drive the dropdown, which
 *    exercises the listener copy, and also assert the freshly-opened state.
 *  - **Unit conversion in labels and values.** The dialog reads mm internally
 *    and must render the document's display unit; raw floats leaking into the
 *    inputs ("0.23622047244094488") was a real defect.
 *
 * The dialog opens by clicking the real button rather than calling the private
 * `openDialog`, so this drives the same path a user does.
 */

/** Build a CamBar for `doc`, click "+ Add Toolpath", return the dialog element. */
function openDialog(doc: CADDocument): HTMLElement {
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

/**
 * Open the EDIT dialog for the document's first toolpath.
 *
 * `openDialog` presses "+ Add Toolpath", which is a different path through
 * `openOpDialog` — `existing` is null, no state is loaded from an operation, and
 * anything that depends on the toolpath already having geometry is untestable
 * through it. The card's Edit button is the route a user takes.
 */
function openEditDialog(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);

  const edit = [...host.querySelectorAll<HTMLButtonElement>(".tp-op-item button")].find(
    (b) => b.title === "Edit",
  );
  if (!edit) throw new Error("no Edit button on the toolpath card");
  edit.click();

  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("edit dialog did not open");
  return dialog;
}

/** The `.tp-field` row whose label starts with `label` (labels carry units). */
function row(dialog: HTMLElement, label: string): HTMLElement {
  const found = [...dialog.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no field row labelled "${label}"`);
  return found as HTMLElement;
}

/**
 * The Depth row, located by the "⊥ stock" button that only it carries —
 * `row()` matches on the label, which is precisely what this row changes.
 */
function depthRowOf(dialog: HTMLElement): HTMLElement {
  const btn = [...dialog.querySelectorAll("button.cbtn")].find((b) =>
    b.textContent?.includes("⊥ stock"),
  );
  const field = btn?.closest(".tp-field");
  if (!field) throw new Error("no Depth row (the '⊥ stock' button is gone)");
  return field as HTMLElement;
}

const depthLabelText = (dialog: HTMLElement): string =>
  depthRowOf(dialog).querySelector("label")?.textContent ?? "";

/** happy-dom has no layout, so visibility is the inline display the code sets. */
const shown = (el: HTMLElement) => el.style.display !== "none";

/** Pick an op type the way a user does — the `change` listener is the code under test. */
function selectType(dialog: HTMLElement, combo: string): void {
  const sel = dialog.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
  sel.value = combo;
  sel.dispatchEvent(new Event("change"));
}

function millDoc(unit: "mm" | "in" = "mm"): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 }, unit);
  doc.stockThickness = 19.05;
  doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
  return doc;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Add-Toolpath dialog: per-type field visibility", () => {
  test("switching to V-Carve hides Stepdown and reveals the V-carve rows", () => {
    const dialog = openDialog(millDoc());
    // Default is a profile op: stepdown applies, v-carve pitch does not.
    expect(shown(row(dialog, "Stepdown"))).toBe(true);
    expect(shown(row(dialog, "V-carve pitch"))).toBe(false);

    selectType(dialog, "vcarve");

    // The exact regression that shipped once: the change handler must mirror
    // the initial-state block, or switching type leaves the wrong rows up.
    expect(shown(row(dialog, "Stepdown"))).toBe(false);
    expect(shown(row(dialog, "V-carve pitch"))).toBe(true);
    expect(shown(row(dialog, "V-carve hop clearance"))).toBe(true);
  });

  /**
   * The one field whose MEANING changes with the op type, and the one place the
   * dialog said nothing about it.
   *
   * `vcarveParamsForOp` reads |depth| as the peel's `maxDepth` — a floor the
   * carve bottoms out on (Vectric's "Flat Depth"), with 0 meaning no floor at
   * all. Everywhere else the field is the depth actually cut. Worse, the default
   * is not neutral: `DEFAULTS.depth` is -3mm, so a v-carve arrives ALREADY
   * floored and the number that turns the clamp off appeared nowhere in the UI,
   * the help, or the tooltip. A user comparing against Vectric found no control
   * because the control was the box in front of them, mislabelled.
   */
  test("V-Carve relabels Depth as the carve's floor, and says how to remove it", () => {
    const dialog = openDialog(millDoc());
    // A profile cuts TO its depth, so the plain label is right there.
    expect(depthLabelText(dialog)).toMatch(/^Depth \(mm\)/);

    selectType(dialog, "vcarve");

    const text = depthLabelText(dialog);
    expect(text).toContain(VCARVE_FLAT_DEPTH_LABEL);
    expect(text).toContain("(mm");
    // The escape hatch, in the label itself — a tooltip alone is not findable.
    expect(text).toContain("0 = carve to the point");
    // And the row explains what a floor IS, on hover.
    expect(depthRowOf(dialog).title).toBe(CAM_TERMS.vcarveFlatDepth);

    // Switching away puts it back, tooltip included: a stale v-carve explanation
    // on a profile's depth would be its own lie — it reverts to the PLAIN depth
    // glossary entry, not to no explanation at all.
    selectType(dialog, "profile-outside");
    expect(depthLabelText(dialog)).toMatch(/^Depth \(mm\)/);
    expect(depthRowOf(dialog).title).toBe(CAM_TERMS.depth);
  });

  test('switching to Inlay reveals the "What to cut" (area vs outline) picker', () => {
    const dialog = openDialog(millDoc());
    // A profile op has no flood-fill region concept.
    expect(shown(row(dialog, "What to cut"))).toBe(false);

    selectType(dialog, "inlay");

    expect(shown(row(dialog, "What to cut"))).toBe(true);
  });

  test("switching to 3-D Relief turns roughing on with its fields already populated", () => {
    const dialog = openDialog(millDoc()); // defaults to a profile op

    // The rough stage's rows are built for every type, so switching the dropdown
    // to relief reveals them instead of an empty "Roughing" section.
    expect(row(dialog, "Leave for finish").querySelector("input")).toBeTruthy();

    selectType(dialog, "relief");

    const cb = row(dialog, "Roughing pass").querySelector("input") as HTMLInputElement;
    expect(cb.checked).toBe(true); // a relief job includes roughing by default
  });

  test("switching to Pocket reveals Stepover and Clearing, and drops the V-carve rows", () => {
    const dialog = openDialog(millDoc());
    selectType(dialog, "vcarve");
    selectType(dialog, "pocket");

    expect(shown(row(dialog, "Stepover"))).toBe(true);
    expect(shown(row(dialog, "Clearing"))).toBe(true);
    expect(shown(row(dialog, "Stepdown"))).toBe(true);
    expect(shown(row(dialog, "V-carve pitch"))).toBe(false);
  });

  test("switching to Drill swaps Stepdown for Peck depth", () => {
    const dialog = openDialog(millDoc());
    expect(shown(row(dialog, "Peck depth"))).toBe(false);

    selectType(dialog, "drill");

    expect(shown(row(dialog, "Peck depth"))).toBe(true);
    expect(shown(row(dialog, "Stepdown"))).toBe(false);
    expect(shown(row(dialog, "Stepover"))).toBe(false);
  });

  test("Cut direction is offered for profiles only", () => {
    const dialog = openDialog(millDoc());
    expect(shown(row(dialog, "Cut direction"))).toBe(true); // default profile-outside
    selectType(dialog, "pocket");
    expect(shown(row(dialog, "Cut direction"))).toBe(false);
    selectType(dialog, "profile-inside");
    expect(shown(row(dialog, "Cut direction"))).toBe(true);
  });

  /**
   * The four relief rows that could never be hidden, found by opening the app:
   * every other relief control kept a reference (`reliefGammaRow.el`) so
   * `updateReliefVisibility` could reach it, while these were appended straight
   * into the section — `cutSec.appendChild(dField(...))` — with nothing left
   * holding them. A row nothing holds cannot be hidden, so a plain Profile op
   * offered a photo's Background threshold and a v-carve boundary.
   *
   * They are inert there (a profile op serialises none of those fields), which
   * is exactly why nothing caught it: the toolpath was right and only the dialog
   * lied. helpContent describes all four as relief controls, so the app was also
   * disagreeing with its own help.
   *
   * The positive control matters more than usual here — "hidden on a profile"
   * passes just as well if they are hidden EVERYWHERE, which would delete the
   * feature rather than fix it.
   */
  describe("relief-only rows", () => {
    /** The "Carve boundary (optional)" caption and the loop checkboxes under it. */
    const carveBoundaryRows = (dialog: HTMLElement): HTMLElement[] => {
      const label = [...dialog.querySelectorAll(".props-row")].find((e) =>
        e.textContent?.startsWith("Carve boundary"),
      ) as HTMLElement | undefined;
      if (!label) throw new Error('no "Carve boundary" caption');
      const box = label.nextElementSibling as HTMLElement | null;
      if (!box) throw new Error("no carve-boundary checkbox row after the caption");
      return [label, box];
    };

    /** A mill doc whose only entity is a selected greyscale image. */
    function reliefImageDoc(): CADDocument {
      registerEmbeddedImage({
        id: "relief-vis-dlg",
        name: "relief-vis-dlg",
        width: 2,
        height: 2,
        data: btoa(String.fromCharCode(0, 128, 200, 255)),
      });
      const doc = new CADDocument({ width: 300, height: 200 });
      doc.stockThickness = 19.05;
      const img = new RasterImageEntity("relief-vis-dlg", { x: 10, y: 10 }, 40, 40, 0);
      doc.add(img);
      img.selected = true;
      return doc;
    }

    test("are hidden on a profile op, freshly opened and after switching type", () => {
      const dialog = openDialog(millDoc());

      // Freshly opened on the default profile-outside.
      expect(shown(row(dialog, "Background threshold"))).toBe(false);
      expect(shown(row(dialog, "Boundary offset"))).toBe(false);
      for (const el of carveBoundaryRows(dialog)) expect(shown(el)).toBe(false);

      // And after driving the dropdown, which is the other copy of these rules.
      selectType(dialog, "pocket");
      expect(shown(row(dialog, "Background threshold"))).toBe(false);
      expect(shown(row(dialog, "Boundary offset"))).toBe(false);
      for (const el of carveBoundaryRows(dialog)) expect(shown(el)).toBe(false);
    });

    test("are offered for an image relief, which is what they configure", () => {
      const dialog = openDialog(reliefImageDoc());
      selectType(dialog, "relief");

      expect(shown(row(dialog, "Background threshold"))).toBe(true);
      expect(shown(row(dialog, "Boundary offset"))).toBe(true);
      for (const el of carveBoundaryRows(dialog)) expect(shown(el)).toBe(true);
    });
  });
});

describe("Add-Toolpath dialog: display units", () => {
  test("an inch document labels its length and feed rows in inches", () => {
    const dialog = openDialog(millDoc("in"));
    expect(row(dialog, "Depth").querySelector("label")?.textContent).toContain("(in)");
    expect(row(dialog, "Stepdown").querySelector("label")?.textContent).toContain("(in)");
    expect(row(dialog, "Feed").querySelector("label")?.textContent).toContain("(in/min)");
  });

  test("inch values arrive rounded, never as raw floats", () => {
    // The original point of this test, and still the point: a value that
    // reaches the box as 0.7500000000000001 is the bug the whole units effort
    // was about. The SHAPE of the string is what pins that.
    const dialog = openDialog(millDoc("in"));
    expect((row(dialog, "Diameter").querySelector("input") as HTMLInputElement).value).toMatch(
      /^\d+\.\d{1,4}$/,
    );
    expect((row(dialog, "Depth").querySelector("input") as HTMLInputElement).value).toMatch(
      /^-?\d+\.\d{1,4}$/,
    );
  });

  test("an inch project is seeded with inch-shop numbers, not converted metric ones", () => {
    localStorage.clear();
    // This test used to assert the diameter was 6/25.4 = 0.2362in, pinning the
    // conversion. That was the defect rather than the contract: no shop stocks a
    // 0.236in end mill, and every row read as a measurement of something rather
    // than a choice anyone made. DEFAULTS stays metric — it is also the fallback
    // for a field a saved file omits — and only the dialog's seeding varies.
    const dialog = openDialog(millDoc("in"));
    const value = (label: string) =>
      Number((row(dialog, label).querySelector("input") as HTMLInputElement).value);

    // The tool is the library's first end mill, T1 (toolsFromLibrary.test.ts),
    // whose feeds and clearance are round in inches as well.
    expect(value("Diameter"), "your 1/8in end mill").toBeCloseTo(0.125, 4);
    expect(value("Depth"), "1/8in").toBeCloseTo(-0.125, 4);
    // 0.050in rather than 1/16in: inches display to three decimals, so 0.0625
    // would render "0.063" and stop being a round number at the only place the
    // user sees it.
    expect(value("Stepdown"), "0.050in").toBeCloseTo(0.05, 4);
    expect(value("Safe Z"), "0.2in clearance").toBeCloseTo(0.2, 4);
    expect(value("Feed"), "40 in/min").toBeCloseTo(40, 2);
    expect(value("Plunge"), "12 in/min").toBeCloseTo(12, 2);

    // The control: none of them is the metric default converted.
    expect(value("Diameter")).not.toBeCloseTo(6 / 25.4, 3);
    expect(value("Depth")).not.toBeCloseTo(-3 / 25.4, 3);
  });

  test("a millimetre document keeps mm labels and unconverted values", () => {
    // The control on the inch case above: the metric seeding is untouched, so
    // the two columns cannot both be coming from one converted source. The
    // cut's own rows follow the project; the tool's rows read in the TOOL's unit,
    // and a millimetre job starts on the library's metric end mill, the 3 mm.
    localStorage.clear();
    const dialog = openDialog(millDoc("mm"));
    expect(row(dialog, "Depth").querySelector("label")?.textContent).toContain("(mm)");
    const value = (label: string) =>
      Number((row(dialog, label).querySelector("input") as HTMLInputElement).value);
    expect(value("Depth")).toBeCloseTo(-3, 6);
    expect(value("Stepdown")).toBeCloseTo(1.5, 6);
    expect(row(dialog, "Diameter").querySelector("label")?.textContent).toContain("(mm)");
    expect(value("Diameter"), "the 3 mm end mill, not the 1/8in").toBeCloseTo(3, 6);
    expect(value("Feed")).toBeCloseTo(1000, 6);
  });

  test("with no end mill in the library, a millimetre document starts on the metric default", () => {
    libraryWithoutEndMills();
    const dialog = openDialog(millDoc("mm"));
    const value = (label: string) =>
      Number((row(dialog, label).querySelector("input") as HTMLInputElement).value);
    expect(row(dialog, "Diameter").querySelector("label")?.textContent).toContain("(mm)");
    expect(value("Diameter")).toBeCloseTo(6, 6);
    expect(value("Depth")).toBeCloseTo(-3, 6);
    expect(value("Stepdown")).toBeCloseTo(1.5, 6);
    expect(value("Feed")).toBeCloseTo(1000, 6);
  });
});

describe("Add-Toolpath dialog: laser material presets", () => {
  function laserDoc(): CADDocument {
    const doc = millDoc();
    doc.machineKind = "laser";
    return doc;
  }
  const picker = (d: HTMLElement) => d.querySelector(".tp-preset-picker") as HTMLElement;
  const loadBtn = (d: HTMLElement) => d.querySelector(".tp-preset-load") as HTMLButtonElement;
  const saveBtn = (d: HTMLElement) => d.querySelector(".tp-preset-save") as HTMLButtonElement;

  /**
   * Answer the name prompt the Save button opens. It used to be native
   * `prompt()`, stubbed with `vi.stubGlobal`; it is now `promptDialog`, a real
   * dialog in the DOM — so drive it like one. `promptDialog` appends its
   * backdrop synchronously, so it is already present when this runs; the
   * trailing await lets the handler's `await` resume before we assert.
   */
  async function answerNamePrompt(value: string | null): Promise<void> {
    const backdrops = document.querySelectorAll<HTMLElement>(".tp-backdrop");
    const dlg = backdrops[backdrops.length - 1];
    if (!dlg?.querySelector(".tp-apply-btn")) throw new Error("no name prompt opened");
    if (value === null) {
      dlg.querySelectorAll<HTMLButtonElement>(".tp-dialog-footer .btn")[0].click(); // Cancel
    } else {
      (dlg.querySelector("input") as HTMLInputElement).value = value;
      dlg.querySelector<HTMLButtonElement>(".tp-apply-btn")?.click();
    }
    await Promise.resolve();
  }

  beforeEach(() => {
    localStorage.clear();
  });

  test("the preset row rides in the laser section, hidden on a mill document", () => {
    const laserDialog = openDialog(laserDoc());
    expect(laserDialog.querySelector(".tp-preset-row")).toBeTruthy();

    document.body.innerHTML = "";
    const millDialog = openDialog(millDoc());
    // The row exists but its whole section is display:none for a spindle job.
    const section = millDialog.querySelector(".tp-preset-row")?.closest(".tp-dialog-section");
    expect((section as HTMLElement).style.display).toBe("none");
  });

  test("an empty library says how to make one instead of offering numbers", () => {
    const dialog = openDialog(laserDoc());
    loadBtn(dialog).click();

    const empty = picker(dialog).querySelector(".tp-preset-empty");
    expect(empty).toBeTruthy();
    // No fabricated starter recipe: power/speed are machine-specific.
    expect(empty?.textContent).toMatch(/Material Test/);
    expect(picker(dialog).querySelectorAll(".tp-preset-item")).toHaveLength(0);
  });

  test("saving a preset then loading it fills the fields back in", async () => {
    const dialog = openDialog(laserDoc());

    // Dial in values the way a user would, then save them.
    const power = row(dialog, "Power").querySelector("input") as HTMLInputElement;
    const passes = row(dialog, "Passes").querySelector("input") as HTMLInputElement;
    power.value = "42";
    power.dispatchEvent(new Event("change"));
    passes.value = "3";
    passes.dispatchEvent(new Event("change"));

    saveBtn(dialog).click();
    await answerNamePrompt("3mm ply");

    // A fresh dialog starts back at the defaults...
    document.body.innerHTML = "";
    const fresh = openDialog(laserDoc());
    const freshPower = row(fresh, "Power").querySelector("input") as HTMLInputElement;
    expect(freshPower.value).not.toBe("42");

    // ...until the saved recipe is applied, which must repopulate the inputs and
    // not merely mutate state behind them.
    loadBtn(fresh).click();
    const item = picker(fresh).querySelector(".tp-preset-item") as HTMLElement;
    expect(item.textContent).toContain("3mm ply");
    item.click();

    expect((row(fresh, "Power").querySelector("input") as HTMLInputElement).value).toBe("42");
    expect((row(fresh, "Passes").querySelector("input") as HTMLInputElement).value).toBe("3");
  });

  test("a cut recipe is never offered on an engrave op", async () => {
    const dialog = openDialog(laserDoc());
    saveBtn(dialog).click(); // default combo is profile-outside -> kind "cut"
    await answerNamePrompt("ply CUT 100%");

    // Positive control: it IS offered on the cut op that saved it.
    loadBtn(dialog).click();
    expect(picker(dialog).querySelectorAll(".tp-preset-item")).toHaveLength(1);

    // Switching type with the picker still OPEN must re-filter it in place. A
    // stale cut recipe left on screen is clickable, and applying one to an
    // engrave op sets roughly five times the power that job wants.
    selectType(dialog, "engrave");
    expect(picker(dialog).querySelectorAll(".tp-preset-item")).toHaveLength(0);
    expect(picker(dialog).querySelector(".tp-preset-empty")?.textContent).toMatch(/engrave/);
  });

  test("cancelling the name prompt saves nothing", async () => {
    const dialog = openDialog(laserDoc());
    saveBtn(dialog).click();
    // Positive control first: the prompt really opened, so the "nothing was
    // saved" assertion below is about Cancel and not about a prompt that never
    // appeared. (Exactly that made this test pass vacuously mid-conversion.)
    expect(document.querySelector(".tp-apply-btn"), "no name prompt opened").toBeTruthy();
    await answerNamePrompt(null);

    loadBtn(dialog).click();
    expect(picker(dialog).querySelectorAll(".tp-preset-item")).toHaveLength(0);
  });
});

describe("Add-Toolpath dialog: laser documents", () => {
  test("the type list narrows to beam operations", () => {
    const doc = millDoc();
    doc.machineKind = "laser";
    const dialog = openDialog(doc);

    const values = [...dialog.querySelectorAll('[data-testid="op-type-select"] option')].map(
      (o) => (o as HTMLOptionElement).value,
    );

    expect(values).toContain("score"); // laser-only
    // Volumetric ops mean nothing to a beam and must not be offerable.
    expect(values).not.toContain("pocket");
    expect(values).not.toContain("drill");
    expect(values).not.toContain("vcarve");
  });

  test("a mill document offers the volumetric ops a laser cannot do", () => {
    // Positive control for the negative assertions above: proves the option
    // list is really being read, and that those values exist to be excluded.
    const dialog = openDialog(millDoc());
    const values = [...dialog.querySelectorAll('[data-testid="op-type-select"] option')].map(
      (o) => (o as HTMLOptionElement).value,
    );

    expect(values).toEqual(
      expect.arrayContaining(["pocket", "drill", "vcarve", "inlay", "chamfer", "relief"]),
    );
    expect(values).not.toContain("score");
  });
});

describe("Add-Toolpath dialog: shared clamping", () => {
  /**
   * A field's bounds live in ONE table (`OP_PARAMS` in model/variables.ts). The
   * row clamps through it on commit and `applyOpParam` clamps through it on
   * every solve. Before they were unified, a row and its expression could
   * settle on different numbers for the same field — e.g. the relief stepover
   * floored at 0.01 in the dialog and 0.001 on solve.
   */
  test("a typed value is clamped to the field's bounds", () => {
    const dialog = openDialog(millDoc());
    selectType(dialog, "pocket");
    const stepover = row(dialog, "Stepover").querySelector("input") as HTMLInputElement;

    stepover.value = "5"; // above the 0..1 range
    stepover.dispatchEvent(new Event("change"));
    expect(stepover.value).toBe("1");

    stepover.value = "-3";
    stepover.dispatchEvent(new Event("change"));
    expect(stepover.value).toBe("0.01");
  });

  test("a formula and a typed number land on the same clamped value", () => {
    const doc = millDoc();
    doc.addVariable(makeVariable("wide", "5", "mm")); // resolves above the max
    const dialog = openDialog(doc);
    selectType(dialog, "pocket");
    const stepover = row(dialog, "Stepover").querySelector("input") as HTMLInputElement;

    // Drive it with an expression: the row shows the formula...
    stepover.value = "wide";
    stepover.dispatchEvent(new Event("change"));
    expect(stepover.value).toBe("wide");

    // ...and the operation it builds carries the SAME clamped number a typed
    // "5" produced above, not the raw 5.
    const op = { stepover: 0 } as unknown as CAMOperation;
    expect(applyOpParam(op, "stepover", 5)).toBe(true);
    expect(op.stepover).toBe(1);
  });

  test("depth always resolves below the surface, typed or driven", () => {
    const dialog = openDialog(millDoc());
    const depth = row(dialog, "Depth").querySelector("input") as HTMLInputElement;

    depth.value = "8"; // a user typing a positive depth means "8 deep"
    depth.dispatchEvent(new Event("change"));
    // A length field renders through lenView, so compare the number, not the text.
    expect(parseFloat(depth.value)).toBe(-8);

    const op = { depth: 0 } as unknown as CAMOperation;
    applyOpParam(op, "depth", 8);
    expect(op.depth).toBe(-8);
  });
});

// These three open the full Add-Toolpath dialog against an image doc and toggle
// the tool/halftone fields, re-rendering the dialog each time; on a loaded CI
// runner that has blown the suite-wide 30s budget. Give it headroom rather than
// treating a slowdown as a hang.
describe("Add-Toolpath dialog: V-carve halftone", { timeout: 60_000 }, () => {
  /** A mill doc whose only entity is a selected greyscale image. */
  function imageDoc(): CADDocument {
    registerEmbeddedImage({
      id: "ht-dlg",
      name: "ht-dlg",
      width: 2,
      height: 2,
      data: btoa(String.fromCharCode(0, 128, 200, 255)),
    });
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.stockThickness = 19.05;
    const img = new RasterImageEntity("ht-dlg", { x: 10, y: 10 }, 40, 40, 0);
    doc.add(img);
    img.selected = true;
    return doc;
  }

  const toolSelect = (dialog: HTMLElement) =>
    row(dialog, "Tool Type").querySelector("select") as HTMLSelectElement;

  const setTool = (dialog: HTMLElement, t: string): void => {
    const sel = toolSelect(dialog);
    sel.value = t;
    sel.dispatchEvent(new Event("change"));
  };

  test("the halftone row appears when a V-bit is loaded, not before", () => {
    // The bug this guards: the tool lives in a different section, and nothing
    // told the cut section a tool had been PICKED (only the reverse — a section
    // forcing a tool). So the option stayed hidden however the user set the bit,
    // and the only way to reach it was not to need it. Found by opening the app.
    const dialog = openDialog(imageDoc());
    selectType(dialog, "engrave");
    // An image engrave forces a depth-shaping bit; a ball-nose has no groove to
    // widen, so the option is correctly absent here.
    expect(toolSelect(dialog).value).toBe("ball-nose");
    expect(shown(row(dialog, "V-carve halftone"))).toBe(false);

    setTool(dialog, "v-bit");
    expect(shown(row(dialog, "V-carve halftone"))).toBe(true);
  });

  test("ticking halftone hides the stepover it derives, and reveals the land", () => {
    const dialog = openDialog(imageDoc());
    selectType(dialog, "engrave");
    setTool(dialog, "v-bit");
    expect(shown(row(dialog, "Relief stepover"))).toBe(true);
    expect(shown(row(dialog, "Groove land"))).toBe(false);

    const chk = row(dialog, "V-carve halftone").querySelector(
      "input[type=checkbox]",
    ) as HTMLInputElement;
    chk.click();

    // A halftone's row pitch IS the bit's groove width — leaving the stepover
    // field on screen while it is ignored is the same lie as a dead control.
    expect(shown(row(dialog, "Relief stepover"))).toBe(false);
    expect(shown(row(dialog, "Groove land"))).toBe(true);
  });

  test("switching back off a V-bit takes the halftone rows with it", () => {
    const dialog = openDialog(imageDoc());
    selectType(dialog, "engrave");
    setTool(dialog, "v-bit");
    (
      row(dialog, "V-carve halftone").querySelector("input[type=checkbox]") as HTMLInputElement
    ).click();
    expect(shown(row(dialog, "Groove land"))).toBe(true);

    setTool(dialog, "ball-nose");
    expect(shown(row(dialog, "V-carve halftone"))).toBe(false);
    expect(shown(row(dialog, "Groove land"))).toBe(false);
    expect(shown(row(dialog, "Relief stepover"))).toBe(true);
  });
});

describe("Add-Toolpath dialog: the type caption", () => {
  const caption = (dialog: HTMLElement) => dialog.querySelector(".tp-type-hint") as HTMLElement;
  const pairs = (dialog: HTMLElement) => dialog.querySelector(".tp-type-pairs") as HTMLElement;

  test("describes the type the dialog opened on", () => {
    const dialog = openDialog(millDoc());
    expect(caption(dialog).textContent).toMatch(/outside of the line/);
  });

  test("follows the dropdown", () => {
    const dialog = openDialog(millDoc());
    selectType(dialog, "drill");
    expect(caption(dialog).textContent).toMatch(/circle/i);
    selectType(dialog, "pocket");
    expect(caption(dialog).textContent).toMatch(/inside a closed shape/i);
    // Control: it changed rather than accumulating both.
    expect(caption(dialog).textContent).not.toMatch(/circle/i);
  });

  test("draws a diagram, and redraws it when the type changes", () => {
    const dialog = openDialog(millDoc());
    const svg = () => dialog.querySelector(".tp-type-art svg");
    // Not just "an svg exists" — an empty one would render as a blank box.
    expect(svg()?.childElementCount ?? 0).toBeGreaterThan(0);
    const before = svg()!.innerHTML;

    selectType(dialog, "drill");
    expect(svg()?.childElementCount ?? 0).toBeGreaterThan(0);
    expect(svg()!.innerHTML).not.toBe(before);
  });

  test("no op needs a pairing line anymore — a relief owns both passes", () => {
    // The gap that prompted this was that nothing said relief roughing left a
    // staircase needing a second op. The merged 3-D Relief now writes both, so
    // no type carries a "pairs with …" strip.
    const dialog = openDialog(millDoc());
    expect(shown(pairs(dialog))).toBe(false);

    for (const combo of ["engrave", "relief", "pocket"]) {
      selectType(dialog, combo);
      expect(shown(pairs(dialog))).toBe(false);
    }
  });
});

// Like the halftone suite above, these re-open the dialog and re-derive the cusp
// on every field change — the heaviest dialog renders in the file.
describe("Add-Toolpath dialog: the cusp calculator", { timeout: 60_000 }, () => {
  /** A mill doc whose only entity is a selected greyscale image. */
  function imageDoc(): CADDocument {
    registerEmbeddedImage({
      id: "cusp-dlg",
      name: "cusp-dlg",
      width: 2,
      height: 2,
      data: btoa(String.fromCharCode(0, 128, 200, 255)),
    });
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.stockThickness = 19.05;
    const img = new RasterImageEntity("cusp-dlg", { x: 10, y: 10 }, 40, 40, 0);
    doc.add(img);
    img.selected = true;
    return doc;
  }

  const input = (dialog: HTMLElement, label: string) =>
    row(dialog, label).querySelector("input") as HTMLInputElement;

  /** Open on a relief finish with a known bit, which is what the calculator reads. */
  function reliefDialog(diameter: number): HTMLElement {
    const dialog = openDialog(imageDoc());
    selectType(dialog, "engrave");
    const dia = input(dialog, "Diameter");
    dia.value = String(diameter);
    dia.dispatchEvent(new Event("change"));
    return dialog;
  }

  test("the cusp row reports what the current stepover leaves", () => {
    const dialog = reliefDialog(6);
    // The stepover seeds at 10% of the bit, and a ⌀6 ball at 0.6mm leaves 15µm.
    expect(parseFloat(input(dialog, "Relief stepover").value)).toBeCloseTo(0.6, 6);
    expect(parseFloat(input(dialog, "Cusp height").value)).toBeCloseTo(0.015, 3);
    // That figure is for flat ground, so the line under it says what a slope gets.
    expect(dialog.textContent).toContain("On a 45° slope the ridge is up to 0.030 mm.");
  });

  /**
   * A tapered ball-nose's BALL TIP is the radius the cusp is computed from, so
   * the tip field is bit geometry exactly like the diameter beside it. It was
   * the one such field that notified nobody when it changed — the cross-section
   * signal was named `onUpdateVBitHint` back when the V-bit hint was its only
   * subscriber, and a name that reads as "refresh that one hint" does not invite
   * you to fire it from the tip row. The cusp (and the halftone pitch and the
   * cut-time estimate, which ride the same signal) went on quoting the previous
   * bit until something else happened to refresh them.
   */
  test("editing the ball tip refreshes the cusp — the tip is bit geometry too", () => {
    const dialog = reliefDialog(6);
    const toolType = row(dialog, "Tool Type").querySelector("select") as HTMLSelectElement;
    toolType.value = "tapered-ball-nose";
    toolType.dispatchEvent(new Event("change"));

    const tip = input(dialog, "Ball Tip");
    tip.value = "3";
    tip.dispatchEvent(new Event("change"));
    const wide = parseFloat(input(dialog, "Cusp height").value);

    tip.value = "0.5";
    tip.dispatchEvent(new Event("change"));
    const narrow = parseFloat(input(dialog, "Cusp height").value);

    // A smaller ball leaves a TALLER ridge at the same stepover. If the tip row
    // notified nobody, both reads would be the same stale number.
    expect(narrow).toBeGreaterThan(wide);
  });

  test("typing a cusp drives the stepover, and it follows the bit", () => {
    const dialog = reliefDialog(6);
    const cusp = input(dialog, "Cusp height");
    cusp.value = "0.01";
    cusp.dispatchEvent(new Event("change"));
    // 2·sqrt(R² − (R−h)²) for R=3, h=0.01 → 0.4899mm.
    expect(parseFloat(input(dialog, "Relief stepover").value)).toBeCloseTo(0.49, 2);

    // The point of holding the cusp rather than a percentage: the SAME finish on
    // a smaller bit is a smaller stepover, and the user does not do that sum.
    const small = reliefDialog(1);
    const c2 = input(small, "Cusp height");
    c2.value = "0.01";
    c2.dispatchEvent(new Event("change"));
    expect(parseFloat(input(small, "Relief stepover").value)).toBeCloseTo(0.196, 2);
  });

  test("changing the bit re-reads the cusp instead of leaving the old number up", () => {
    const dialog = reliefDialog(6);
    expect(parseFloat(input(dialog, "Cusp height").value)).toBeCloseTo(0.015, 3);
    const dia = input(dialog, "Diameter");
    dia.value = "1";
    dia.dispatchEvent(new Event("change"));
    // Stepover unchanged at 0.6, but on a ⌀1 that is past the equator: the
    // passes still overlap (0.6 < 1), and the ridge is far taller.
    expect(parseFloat(input(dialog, "Cusp height").value)).toBeCloseTo(0.1, 2);
  });

  test("a stepover wider than the bit reports no cusp at all", () => {
    const dialog = reliefDialog(1);
    const step = input(dialog, "Relief stepover");
    step.value = "2";
    step.dispatchEvent(new Event("change"));
    const cusp = input(dialog, "Cusp height");
    expect(cusp.value).toBe("");
    expect(cusp.placeholder).toBe("passes don't overlap");
  });

  test("the cusp row hides with the stepover it mirrors", () => {
    const dialog = reliefDialog(6);
    expect(shown(row(dialog, "Cusp height"))).toBe(true);
    const sel = row(dialog, "Tool Type").querySelector("select") as HTMLSelectElement;
    sel.value = "v-bit";
    sel.dispatchEvent(new Event("change"));
    (
      row(dialog, "V-carve halftone").querySelector("input[type=checkbox]") as HTMLInputElement
    ).click();
    // A halftone derives its row pitch, so neither end of the calculator applies.
    expect(shown(row(dialog, "Relief stepover"))).toBe(false);
    expect(shown(row(dialog, "Cusp height"))).toBe(false);
  });
});

/**
 * The tab-width readout. Tab width is the span the toolpath rides over and the
 * cutter takes its own diameter out of it, so the number typed in the field is
 * not the tab you get — with the ⌀6mm default tool and the 4mm width this app
 * used to default to, the answer is nothing at all. Every other surface (op
 * summary, emitted bridge moves, the 3-D preview) reports tabs regardless, so
 * this readout is what makes the mistake visible while it can still be fixed.
 */
describe("Add-Toolpath dialog: what the tab width actually leaves", () => {
  // Worked out against the ⌀6 mm default cutter, which is what these numbers mean.
  beforeEach(libraryWithoutEndMills);
  const hint = (dialog: HTMLElement): HTMLElement =>
    dialog.querySelector('[data-testid="tab-width-hint"]') as HTMLElement;

  /** Open a profile dialog with tabs switched on, as a user would. */
  function openWithTabs(doc: CADDocument): HTMLElement {
    const dialog = openDialog(doc); // defaults to a profile op
    const cb = [...dialog.querySelectorAll("input[type=checkbox]")].find((c) =>
      c.parentElement?.textContent?.includes("Enable tabs"),
    ) as HTMLInputElement;
    cb.click();
    return dialog;
  }

  test("the default width is derived from the tool and the hint says what it leaves", () => {
    const dialog = openWithTabs(millDoc());
    // ⌀6mm default end mill → 10mm default width → a real 4mm tab.
    expect((row(dialog, "Tab width").querySelector("input") as HTMLInputElement).value).toBe(
      "10.00",
    );
    expect(shown(hint(dialog))).toBe(true);
    expect(hint(dialog).textContent).toContain("leaves a 4.00mm tab");
  });

  test("typing a width no wider than the cutter flips the hint to a refusal", () => {
    const dialog = openWithTabs(millDoc());
    const inp = row(dialog, "Tab width").querySelector("input") as HTMLInputElement;
    inp.value = "4"; // the old fixed default, against the ⌀6mm default tool
    inp.dispatchEvent(new Event("change"));

    expect(hint(dialog).textContent).toContain("no tab remains");
    expect(hint(dialog).textContent).toContain("10.00mm"); // names the width that works
    // Positive control: the hint is live, not stuck on the refusal.
    inp.value = "12";
    inp.dispatchEvent(new Event("change"));
    expect(hint(dialog).textContent).toContain("leaves a 6.00mm tab");
  });

  test("the hint follows the TOOL, not just the width — swapping the cutter updates it", () => {
    const dialog = openWithTabs(millDoc());
    expect(hint(dialog).textContent).toContain("leaves a 4.00mm tab");

    // A wider cutter eats more of the same span. Without the tool-change
    // subscription this readout would still be describing the ⌀6mm bit.
    const dia = row(dialog, "Diameter").querySelector("input") as HTMLInputElement;
    dia.value = "12";
    dia.dispatchEvent(new Event("change"));

    expect(hint(dialog).textContent).toContain("no tab remains");
  });

  test("the hint is hidden while tabs are off", () => {
    const dialog = openDialog(millDoc());
    expect(shown(hint(dialog))).toBe(false);
  });
});

describe("Laser toolpath edit dialog: type preservation", () => {
  test("editing a laser engrave toolpath on an image opens dialog with Engrave selected", () => {
    const doc = new CADDocument({ width: 200, height: 200 });
    doc.machineKind = "laser";
    const imgEnt = doc.add(new RasterImageEntity("img-laser-1", { x: 0, y: 0 }, 50, 50, 0));
    const engOp: CAMOperation = {
      id: "op-laser-engrave",
      name: "Engrave 1",
      type: "engrave",
      entityIds: [imgEnt.id],
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 0,
      feedrate: 3000,
      plungeRate: 300,
      spindleSpeed: 0,
      safeZ: 0,
      depth: 0,
      stepdown: 1,
      stepover: 0.1,
      laserPower: 80,
      laserPasses: 1,
    };
    doc.operations = [engOp];

    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);

    const editBtn = host.querySelector("button[title='Edit']") as HTMLButtonElement | null;
    expect(editBtn).not.toBeNull();
    editBtn!.click();

    const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
    expect(dialog).not.toBeNull();

    const sel = dialog!.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
    expect(sel.value).toBe("engrave");
    const selectedOption = sel.options[sel.selectedIndex];
    expect(selectedOption.textContent).toContain("Engrave");
  });
});

describe("the type caption a beam machine shows", () => {
  /**
   * The caption under the Type dropdown is the one field in the dialog you
   * cannot sanity-check by reading it back, so it has to be true of the machine
   * you actually have. On a laser it said "Cuts around a shape with THE TOOL on
   * the outside of the line", under a heading reading "Cut (outside)", in a
   * dialog whose only fields are Power, Passes, Kerf and Air assist.
   *
   * Driven through the real dialog, not through `blurbFor`: the table can be
   * right while the two places that read it (the caption and the dropdown
   * option's tooltip) go on showing the mill string.
   */
  const laserDoc = (): CADDocument => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.machineKind = "laser";
    doc.stockThickness = 3;
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
    return doc;
  };

  const caption = (dialog: HTMLElement) =>
    (dialog.querySelector(".tp-type-hint") as HTMLElement | null)?.textContent ?? "";

  test("the caption names the beam, not a tool", () => {
    const dialog = openDialog(laserDoc());
    selectType(dialog, "profile-outside");
    expect(caption(dialog)).toMatch(/beam/i);
    expect(caption(dialog)).not.toMatch(/the tool/i);

    selectType(dialog, "profile-inside");
    expect(caption(dialog)).not.toMatch(/the tool/i);
  });

  test("the dropdown option's tooltip agrees with the caption", () => {
    const dialog = openDialog(laserDoc());
    const opt = [...dialog.querySelectorAll("option")].find(
      (o) => (o as HTMLOptionElement).value === "profile-outside",
    ) as HTMLOptionElement;
    expect(opt.title).not.toMatch(/the tool/i);
  });

  test("a mill still reads the mill wording", () => {
    const dialog = openDialog(millDoc());
    selectType(dialog, "profile-outside");
    expect(caption(dialog)).toMatch(/the tool/i);
  });
});

/**
 * A toolpath type that REQUIRES a V-bit forces one (a v-carve's slope comes from
 * the bit's angle, and `gcode.ts` refuses to post one without it). Nothing put
 * the old bit back, so merely passing THROUGH V-carve on the way to a pocket
 * left the pocket cutting with a V-bit — and that is the dangerous direction,
 * because the emitter guards only "this op needs a V-bit", never "this op cannot
 * use one". A pocket posts perfectly valid G-code that clears with the V's
 * nominal diameter as if it were a flat cutter, so the first sign of it is the
 * part.
 *
 * Measured before the fix: load the ⌀6.35 end mill, visit V-carve, return to
 * Pocket, and Apply wrote `{ type: "pocket", toolType: "v-bit", diameter: 6.35 }`.
 */
describe("a tool forced by one op type does not follow you to the next", () => {
  const toolTypeOf = (dialog: HTMLElement): string =>
    (dialog.querySelector('[data-testid="tool-type-select"]') as HTMLSelectElement).value;

  test("returning from V-carve to a pocket restores the bit you had", () => {
    const dialog = openDialog(millDoc());
    expect(toolTypeOf(dialog)).toBe("end-mill");

    selectType(dialog, "vcarve");
    // The forcing itself is correct and must not regress.
    expect(toolTypeOf(dialog)).toBe("v-bit");

    selectType(dialog, "pocket");
    expect(toolTypeOf(dialog)).toBe("end-mill");
  });

  test("a V-bit the USER chose is left alone", () => {
    // The mirror, and the reason this cannot simply reset on every type change:
    // a deliberate choice is not ours to undo. Without this, the test above
    // passes just as well for code that stamps "end-mill" over everything.
    const dialog = openDialog(millDoc());
    const sel = dialog.querySelector('[data-testid="tool-type-select"]') as HTMLSelectElement;
    sel.value = "v-bit";
    sel.dispatchEvent(new Event("change"));

    selectType(dialog, "pocket");
    expect(toolTypeOf(dialog)).toBe("v-bit");
  });
});

/**
 * Pick mode arms itself when the toolpath has nothing to cut, so the canvas is
 * live the moment a dialog opens needing geometry. It must NOT arm when the
 * toolpath already cuts something: a pocket used to arm unconditionally, so
 * opening an existing one to change its depth left the canvas armed and a stray
 * click added a shape to a finished operation.
 */
describe("pick mode arms only when there is nothing to cut", () => {
  const pickBtn = (dialog: HTMLElement): HTMLButtonElement =>
    [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent === "Pick",
    ) as HTMLButtonElement;

  test("a new pocket with nothing selected arms the canvas", () => {
    const dialog = openDialog(millDoc());
    selectType(dialog, "pocket");
    expect(pickBtn(dialog).classList.contains("active")).toBe(true);
  });

  test("editing a pocket that already cuts something does not", () => {
    const doc = millDoc();
    const rect = doc.entities.find((e) => e.type === "rectangle");
    if (!rect) throw new Error("fixture lost its rectangle");
    doc.operations = [
      {
        ...DEFAULTS,
        id: "op1",
        name: "Pocket 1",
        type: "pocket",
        entityIds: [rect.id],
        diameter: 6,
        depth: -4,
      } as CAMOperation,
    ];
    const dialog = openEditDialog(doc);
    expect(pickBtn(dialog).classList.contains("active")).toBe(false);
  });
});
