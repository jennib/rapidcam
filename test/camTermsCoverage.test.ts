// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import { CAM_TERMS } from "../src/cam/camTerms";
import { setLocaleSetting } from "../src/i18n";
import { fr } from "../src/i18n/locales/fr";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { showMachineSettingsDialog } from "../src/ui/postSettingsDialog";
import { mountCamBar } from "./support/camBar";

/**
 * Which rows of the Add-Toolpath dialog carry a plain-language tooltip.
 *
 * The glossary's own drift guard (camTerms.test.ts) proves every term is referenced somewhere and no
 * reference is a typo. It cannot say that the RIGHT row shows it, or that a row nobody glossed stays
 * glossed. Measured by opening the dialog on a mill and a laser with every kind of shape present,
 * 41 + 14 distinct rows showed 22 + 3 tooltips: Lead-in, Lead-out, V-carve pitch, the whole laser
 * section (power, passes, kerf, overscan, line interval...), tool type, spindle speed, safe Z and the
 * tab rows had none. Those are the rows a newcomer meets first and the words they are least likely
 * to know, and the standing rule is to keep the conventional term and gloss it beside the control.
 *
 * Each case names the row by its visible label, so a relabel that drops the tooltip is caught too.
 */

function openDialog(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
    /Add Toolpath|Ajouter/.test(b.textContent ?? ""),
  ) as HTMLButtonElement | undefined;
  if (!add) throw new Error("no '+ Add Toolpath' button");
  add.click();
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

function row(scope: ParentNode, label: string): HTMLElement {
  const found = [...scope.querySelectorAll(".tp-field")].find((f) =>
    f.querySelector("label")?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`no field row labelled "${label}"`);
  return found as HTMLElement;
}

const doc = (kind: "mill" | "laser") => {
  const d = new CADDocument({ width: 300, height: 200 });
  d.stockThickness = 12;
  d.machineKind = kind;
  d.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 100 }));
  return d;
};

type Term = keyof typeof CAM_TERMS;

beforeEach(() => {
  document.body.innerHTML = "";
  setLocaleSetting("en");
});

describe("rows of the Add-Toolpath dialog that explain themselves", () => {
  const MILL: [label: string, term: Term][] = [
    ["Lead-in", "leadIn"],
    ["Lead-out", "leadOut"],
    ["Tool Type", "toolType"],
    ["Tool #", "toolNumber"],
    ["Spindle", "spindleSpeed"],
    ["Safe Z", "safeZ"],
    ["Tab count", "tabCount"],
    ["Tab spacing", "tabSpacing"],
    ["Tab height", "tabHeight"],
    ["Chamfer width", "chamferWidth"],
    ["Bevel side", "bevelSide"],
    ["Sharpen corners", "sharpenCorners"],
    ["V-carve pitch", "vcarvePitch"],
    ["Invert (carve the light areas)", "reliefInvert"],
    ["Roughing pass", "roughingPass"],
    ["Skim", "skim"],
    ["Rows", "faceRows"],
  ];

  test.each(MILL)("mill: %s", (label, term) => {
    const dialog = openDialog(doc("mill"));
    expect(row(dialog, label).title).toBe(CAM_TERMS[term]);
  });

  test("mill: the relief roughing rows reuse the terms their finishing twins have", () => {
    const dialog = openDialog(doc("mill"));
    const rough = dialog.querySelector('[data-stage="rough"]') as HTMLElement;
    expect(rough).toBeTruthy();
    expect(row(rough, "Stepdown").title).toBe(CAM_TERMS.stepdown);
    expect(row(rough, "Stepover (0–1)").title).toBe(CAM_TERMS.stepoverFraction);
    expect(row(rough, "Leave for finish").title).toBe(CAM_TERMS.finishAllowance);
    expect(row(rough, "Ramp angle").title).toBe(CAM_TERMS.rampAngle);
  });

  const LASER: [label: string, term: Term][] = [
    ["Feed", "laserFeed"],
    ["Power (%)", "laserPower"],
    ["Passes", "laserPasses"],
    ["Kerf width", "kerf"],
    ["Air assist", "airAssist"],
    ["Overscan", "overscan"],
    ["Line interval", "lineInterval"],
    ["Dot pitch", "dotPitch"],
    ["Min power", "minPower"],
    ["Invert (engrave light areas)", "ditherInvert"],
  ];

  test.each(LASER)("laser: %s", (label, term) => {
    const dialog = openDialog(doc("laser"));
    // The mill's tool section has a Feed row of its own (and its own help), so look inside the
    // laser section, found by a row only it has.
    const laser = row(dialog, "Power (%)").parentElement as HTMLElement;
    expect(row(laser, label).title).toBe(CAM_TERMS[term]);
  });

  test("a gloss follows the language: the French dialog shows the French sentence", () => {
    setLocaleSetting("fr");
    const dialog = openDialog(doc("mill"));
    const tip = row(dialog, "Entrée").title; // fr.toolpath.leadIn
    expect(tip).toBe(fr.camTerms.leadIn);
    expect(tip).not.toBe(CAM_TERMS.leadIn);
  });
});

describe("Machine Settings: the two things a router owner must set first", () => {
  // "Post-processor" and "Automatic tool changer (emit T/M6)" are the first choices a newcomer
  // makes, in words only a machinist knows, and neither had a tooltip while Rapid speed,
  // Acceleration and the clamp height all did.
  const open = (): HTMLElement => {
    showMachineSettingsDialog({
      doc: new CADDocument({ width: 200, height: 150 }),
      pushHistory: () => {},
    });
    return document.body;
  };
  const tipOf = (root: HTMLElement, label: string): string => {
    const lab = [...root.querySelectorAll("label")].find((l) =>
      l.textContent?.trim().startsWith(label),
    );
    if (!lab) throw new Error(`no label "${label}"`);
    return (lab.closest("[title]") as HTMLElement | null)?.title ?? "";
  };

  test("Post-processor says what it is, in plain words", () => {
    const tip = tipOf(open(), "Post-processor");
    expect(tip).toContain("dialect of G-code");
    expect(tip).toContain("GRBL");
  });

  test("the tool-changer box says what unticking it does, and only what the program really does", () => {
    const tip = tipOf(open(), "Automatic tool changer");
    expect(tip).toContain("hobby routers");
    expect(tip).toContain("marks each swap with a comment");
    // The program writes a COMMENT at a manual swap, not a pause (the M0 stays commented out, and
    // pre-flight warns about it). A tooltip promising it "will tell you when to change the tool"
    // would claim a stop the program does not make.
    expect(tip).not.toMatch(/will tell you|will pause|will stop/i);
  });

  test("both are translated, not showing a missing key", () => {
    for (const loc of ["es", "fr", "zh-CN"] as const) {
      document.body.innerHTML = "";
      setLocaleSetting(loc);
      const root = open();
      const labels = [...root.querySelectorAll("label")].map((l) => l.closest("[title]"));
      const tips = labels.map((el) => (el as HTMLElement | null)?.title ?? "");
      expect(
        tips.filter((x) => x.includes("machineSettings.")),
        loc,
      ).toEqual([]);
    }
    setLocaleSetting("en");
  });
});
