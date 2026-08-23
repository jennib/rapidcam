// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { chooseImportScale } from "../src/ui/importScaleDialog";
import { CADDocument } from "../src/model/document";
import { showMachineSettingsDialog } from "../src/ui/postSettingsDialog";

/**
 * The last two surfaces from the units sweep.
 *
 * Machine settings had FOUR length fields hardcoded to mm — Bed travel X/Y, Arc
 * tolerance and Cylinder diameter — inside an app whose every other length
 * follows `displayUnit`. The import-size prompt hardcoded mm in the one sentence
 * whose entire job is "is this the right size?".
 *
 * Three of the four convert. **Arc tolerance deliberately does not**, and that
 * is the interesting decision here rather than an oversight: it is a chord-error
 * constant for G-code arc fitting, clamped to a 0.001mm floor, and 0.001mm
 * formats as "0.000" at the three decimals inches get. A converted field would
 * display zero and parse back as zero, destroying the setting on a round-trip —
 * the conversion would have been a REGRESSION. It is pinned below so nobody
 * "finishes the job" later.
 */

function labelsAndValues(): { labels: string[]; values: string[] } {
  const dlg = document.querySelector(".post-settings, .tp-dialog") ?? document.body;
  return {
    labels: [...dlg.querySelectorAll("label")].map((l) => l.textContent?.trim() ?? ""),
    values: [...dlg.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value),
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("machine settings", () => {
  test("bed travel and cylinder diameter are labelled in the document's unit", () => {
    const doc = new CADDocument({ width: 200, height: 150 }, "in");
    showMachineSettingsDialog({ doc, pushHistory: () => {} });

    const labels = labelsAndValues().labels.join(" | ");
    expect(labels).toContain("Bed travel X (in)");
    expect(labels).toContain("Bed travel Y (in)");
    expect(labels).toContain("Cylinder diameter (in)");
  });

  test("a mm document is unchanged", () => {
    // Positive control: the labels follow the document rather than always
    // saying whatever the inch case asserted.
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    showMachineSettingsDialog({ doc, pushHistory: () => {} });

    const labels = labelsAndValues().labels.join(" | ");
    expect(labels).toContain("Bed travel X (mm)");
    expect(labels).toContain("Cylinder diameter (mm)");
  });

  /**
   * DELIBERATE. 0.001mm — the clamped minimum — is "0.000" at three decimals,
   * so an inch-converted tolerance field would show and then store zero.
   * Converting this is a regression, not a completion.
   */
  test("arc tolerance stays in mm even in an inch document", () => {
    const doc = new CADDocument({ width: 200, height: 150 }, "in");
    showMachineSettingsDialog({ doc, pushHistory: () => {} });

    expect(labelsAndValues().labels.join(" | ")).toContain("Arc tolerance (mm)");
  });

  test("the round-trip that converting arc tolerance would have broken", () => {
    // Not a UI test — the arithmetic that made the decision, pinned so the
    // reasoning survives without anyone re-deriving it.
    const MIN_TOLERANCE_MM = 0.001;
    const asInches = (MIN_TOLERANCE_MM / 25.4).toFixed(3); // inches get 3 decimals
    expect(asInches).toBe("0.000");
    expect(Number(asInches)).toBe(0); // …and parses back as zero
  });
});

describe("the import size prompt", () => {
  /** Open the prompt and read its size line without answering it. */
  function sizeLine(displayUnit: "mm" | "in"): string {
    // 100 x 50 mm of geometry at 1mm per drawing unit.
    void chooseImportScale({
      title: "How big is this?",
      intro: "test",
      bounds: { min: { x: 0, y: 0 }, max: { x: 100, y: 50 } },
      options: [{ id: "mm", label: "Millimetres", mmPerUnit: 1 }],
      displayUnit,
    });
    const text = document.body.innerText || document.body.textContent || "";
    const line = text.split("\n").find((l) => l.includes("Imports at"));
    if (!line) throw new Error(`no size line — body was: ${text.slice(0, 300)}`);
    return line.trim();
  }

  test("shows the resulting size in the document's unit", () => {
    expect(sizeLine("in")).toContain("3.94 × 1.97 in");
  });

  test("a mm document still reads in mm", () => {
    document.body.innerHTML = "";
    expect(sizeLine("mm")).toContain("100 × 50 mm");
  });
});
