// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setBed } from "../src/core/prefs";
import { CADDocument } from "../src/model/document";
import { mountCamBar } from "./support/camBar";

/**
 * Choosing "The spoilboard" under Skim, with no bed size set, now says so in the dialog.
 *
 * Without it the dialog showed only the "take the workpiece off the machine" warning, and the
 * export that followed was an empty program (see spoilboardNoBed.test.ts for that half). The
 * bed size is an optional field in Machine Settings, so the person choosing has no reason to
 * know it is the one thing the spoilboard needs.
 */

function openFacingDialog(): HTMLElement {
  document.body.innerHTML = "";
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, new CADDocument({ width: 300, height: 200 }));
  const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  ) as HTMLButtonElement;
  add.click();
  const dlg = document.querySelector(".tp-dialog") as HTMLElement;
  const type = dlg.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement;
  type.value = "face";
  type.dispatchEvent(new Event("change", { bubbles: true }));
  return dlg;
}

const skimSelect = (dlg: HTMLElement) =>
  [...dlg.querySelectorAll<HTMLSelectElement>("select")].find((s) =>
    [...s.options].some((o) => o.value === "bed"),
  ) as HTMLSelectElement;

function skim(dlg: HTMLElement, target: "stock" | "bed") {
  const s = skimSelect(dlg);
  s.value = target;
  s.dispatchEvent(new Event("change", { bubbles: true }));
}

const hint = (dlg: HTMLElement) =>
  dlg.querySelector<HTMLElement>('[data-testid="spoilboard-no-bed"]') as HTMLElement;
const shown = (el: HTMLElement) => getComputedStyle(el).display !== "none";

describe("the spoilboard bed-size hint in the Facing dialog", () => {
  beforeEach(() => setBed(null));
  afterEach(() => setBed(null));

  it("shows when the spoilboard is chosen and no bed size is set", () => {
    const dlg = openFacingDialog();
    skim(dlg, "bed");
    expect(hint(dlg)).toBeTruthy();
    expect(shown(hint(dlg))).toBe(true);
    expect(hint(dlg).textContent).toContain("Machine Settings");
  });

  it("control: it stays out of the way when facing the blank", () => {
    const dlg = openFacingDialog();
    skim(dlg, "stock");
    expect(hint(dlg)).toBeTruthy();
    expect(shown(hint(dlg))).toBe(false);
  });

  it("control: it is gone once a bed size is set", () => {
    setBed({ width: 600, height: 400 });
    const dlg = openFacingDialog();
    skim(dlg, "bed");
    expect(shown(hint(dlg))).toBe(false);
  });

  it("comes and goes as the choice changes", () => {
    const dlg = openFacingDialog();
    skim(dlg, "bed");
    expect(shown(hint(dlg))).toBe(true);
    skim(dlg, "stock");
    expect(shown(hint(dlg))).toBe(false);
    skim(dlg, "bed");
    expect(shown(hint(dlg))).toBe(true);
  });
});
