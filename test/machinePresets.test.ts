// @vitest-environment happy-dom
/**
 * Picking a listed machine in Machine Settings fills in its bed travel.
 *
 * The travel is still the owner's to tell us (core/prefs.ts `getBed`): the pick
 * only fills the two fields, they stay editable, and Save stores what they hold.
 * What must stay true, and is driven below:
 *
 *  - the numbers land in the document's unit and round-trip to the listed mm;
 *  - a hand edit away from the pick drops the pick, so the dialog never names a
 *    machine whose travel is not the one saved;
 *  - X stays X: the fit check compares a job's X span with it.
 */
import { beforeEach, describe, expect, test } from "vitest";
import {
  MACHINE_PRESET_CATEGORIES,
  MACHINE_PRESETS,
  machinePreset,
} from "../src/cam/machinePresets";
import { getBed, getMachinePresetId, setBed, setMachinePresetId } from "../src/core/prefs";
import { StorageKeys } from "../src/core/storageKeys";
import { CADDocument } from "../src/model/document";
import { showMachineSettingsDialog } from "../src/ui/postSettingsDialog";

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("the list", () => {
  test("ids are unique and every machine has a usable, non-swapped size", () => {
    expect(new Set(MACHINE_PRESETS.map((p) => p.id)).size).toBe(MACHINE_PRESETS.length);
    for (const p of MACHINE_PRESETS) {
      expect(p.xMM, p.id).toBeGreaterThan(100);
      expect(p.yMM, p.id).toBeGreaterThan(100);
      expect(p.xMM, p.id).toBeLessThan(5000);
      expect(p.yMM, p.id).toBeLessThan(5000);
      expect(MACHINE_PRESET_CATEGORIES).toContain(p.category);
    }
  });

  test("every group has machines in it", () => {
    for (const c of MACHINE_PRESET_CATEGORIES)
      expect(MACHINE_PRESETS.some((p) => p.category === c), c).toBe(true);
  });

  test("the Onefinity Foreman carries Onefinity's figures, not the larger listed ones", () => {
    // The list said 49 × 49⅛ in; Onefinity publishes 48⅛ × 48½ in. A preset larger
    // than the machine lets a job that will not fit pass the fit check.
    const p = machinePreset("onefinity-gen-2-elite-foreman");
    expect(p?.xMM).toBe(1222);
    expect(p?.yMM).toBe(1232);
  });

  test("axes are kept in the maker's order: long-Y and long-X machines both appear", () => {
    expect(machinePreset("tigertec-tr408-4x8")).toMatchObject({ xMM: 1300, yMM: 2500 });
    expect(machinePreset("shopbot-prs5-alpha-96-48-4x8")).toMatchObject({ xMM: 2616, yMM: 1245 });
  });
});

describe("the stored pick", () => {
  test("an unknown or stale id reads as no pick", () => {
    localStorage.setItem(StorageKeys.machinePreset, "a-machine-removed-from-the-list");
    expect(getMachinePresetId()).toBeNull();
    setMachinePresetId("nope");
    expect(localStorage.getItem(StorageKeys.machinePreset)).toBeNull();
  });
});

function dialog() {
  // The one select that holds the listed machines.
  const select = [...document.querySelectorAll("select")].find((s) =>
    [...s.options].some((o) => o.value === "sienci-labs-altmill-4x8"),
  );
  const labelled = (text: string) =>
    [...document.querySelectorAll(".post-settings-row")]
      .find((r) => r.querySelector("label")?.textContent?.startsWith(text))
      ?.querySelector("input") as HTMLInputElement;
  const save = [...document.querySelectorAll("button")].find((b) => b.textContent === "Save");
  if (!select || !save) throw new Error("Machine Settings did not open with a machine picker");
  return { select, x: labelled("Bed travel X"), y: labelled("Bed travel Y"), save };
}

function pick(select: HTMLSelectElement, id: string): void {
  select.value = id;
  select.dispatchEvent(new Event("change"));
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

describe("Machine Settings", () => {
  test("starts on 'not listed' with nothing set", () => {
    showMachineSettingsDialog({ doc: new CADDocument({ width: 200, height: 150 }), pushHistory: () => {} });
    const d = dialog();
    expect(d.select.value).toBe("");
    expect(d.x.value).toBe("");
  });

  test("picking a machine fills X and Y, and Save stores them and the pick", () => {
    showMachineSettingsDialog({ doc: new CADDocument({ width: 200, height: 150 }), pushHistory: () => {} });
    const d = dialog();
    pick(d.select, "shopbot-prs5-alpha-96-48-4x8");
    expect(d.x.value).toBe("2616");
    expect(d.y.value).toBe("1245");
    d.save.click();
    expect(getBed()).toEqual({ width: 2616, height: 1245 });
    expect(getMachinePresetId()).toBe("shopbot-prs5-alpha-96-48-4x8");
  });

  test("in an inch document the fields show inches and still store the listed mm", () => {
    showMachineSettingsDialog({ doc: new CADDocument({ width: 200, height: 150 }, "in"), pushHistory: () => {} });
    const d = dialog();
    pick(d.select, "carbide-3d-shapeoko-5-1-pro-4x4");
    expect(Number(d.x.value)).toBeCloseTo(1237 / 25.4, 2);
    d.save.click();
    const bed = getBed();
    expect(bed?.width).toBeCloseTo(1237, 1);
    expect(getMachinePresetId()).toBe("carbide-3d-shapeoko-5-1-pro-4x4");
  });

  test("reopening shows the machine again", () => {
    setBed({ width: 1265, height: 2640 });
    setMachinePresetId("sienci-labs-altmill-4x8");
    showMachineSettingsDialog({ doc: new CADDocument({ width: 200, height: 150 }), pushHistory: () => {} });
    expect(dialog().select.value).toBe("sienci-labs-altmill-4x8");
  });

  test("…but not when the saved travel is no longer that machine's", () => {
    setBed({ width: 1000, height: 2640 });
    setMachinePresetId("sienci-labs-altmill-4x8");
    showMachineSettingsDialog({ doc: new CADDocument({ width: 200, height: 150 }), pushHistory: () => {} });
    expect(dialog().select.value).toBe("");
  });

  test("editing a number away from the pick turns the picker back to 'not listed'", () => {
    showMachineSettingsDialog({ doc: new CADDocument({ width: 200, height: 150 }), pushHistory: () => {} });
    const d = dialog();
    pick(d.select, "sienci-labs-altmill-4x8");
    type(d.x, "1200");
    expect(d.select.value).toBe("");
    d.save.click();
    expect(getBed()).toEqual({ width: 1200, height: 2640 });
    expect(getMachinePresetId()).toBeNull();
  });

  test("the picker is a mill's: hidden for a laser", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.machineKind = "laser";
    showMachineSettingsDialog({ doc, pushHistory: () => {} });
    const row = dialog().select.closest(".post-settings-row") as HTMLElement;
    expect(row.style.display).toBe("none");
    // Control: the bed rows themselves stay, a laser has a bed.
    expect((dialog().x.closest(".post-settings-row") as HTMLElement).style.display).toBe("");
  });
});
