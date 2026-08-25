// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RasterImageEntity } from "../src/model/entities";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { reliefRoughGougeWarning } from "../src/ui/camBar/opItemBuilder";
import { openCircArrayDialog } from "../src/ui/arrayDialogs";
import { openCircularPatternDialog } from "../src/ui/patternDialogs";

/**
 * The length fields the Transform-section units fix implied.
 *
 * That fix was to `propertiesBar`; this is the sweep it demands. The rule this
 * codebase keeps re-learning is that a length formatted in a NEW place
 * re-derives the unit rule and gets it wrong, so fixing one dialog means
 * grepping every other one. Three more were formatting a length with a raw
 * `toFixed` and no conversion:
 *
 *   - the relief roughing gouge WARNING, which printed `doc.displayUnit` next
 *     to a millimetre number — so an inch document read "Roughing clears to
 *     5.00 in" for a 5mm floor. It had `formatLength` imported already.
 *   - Circular Array's Centre X/Y, labelled "(mm)" and parsed as mm.
 *   - Circular Pattern's Centre X/Y, likewise.
 *
 * The last two were at least honest — the label said mm and the value was mm —
 * but they made an inch user convert by hand in the middle of a UI that is
 * inches everywhere else. The warning was not honest: it asserted a unit it did
 * not mean, by a factor of 25.4, in a message about gouging the part.
 */

function inchDoc(): CADDocument {
  return new CADDocument({ width: 200, height: 150 }, "in");
}

/** Labels and input values of the open dialog, in order. */
function dialogFields(): { labels: string[]; values: string[] } {
  const dlg = document.querySelector(".tp-dialog");
  if (!dlg) throw new Error("no dialog opened");
  return {
    labels: [...dlg.querySelectorAll("label")].map((l) => l.textContent?.trim() ?? ""),
    values: [...dlg.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value),
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("the relief roughing gouge warning", () => {
  function docWithReliefOps(unit: "mm" | "in", roughDepth: number, finishDepth: number) {
    const doc = new CADDocument({ width: 200, height: 150 }, unit);
    registerEmbeddedImage({
      id: "img-r",
      name: "relief",
      width: 2,
      height: 2,
      data: btoa(String.fromCharCode(0, 255, 255, 0)),
    });
    const img = doc.add(new RasterImageEntity("img-r", { x: 0, y: 0 }, 20, 10, 0));
    const rough: CAMOperation = {
      id: "op-r",
      name: "Rough",
      type: "relief-rough",
      entityIds: [img.id],
      depth: roughDepth,
      finishAllowance: 0,
    } as unknown as CAMOperation;
    const finish: CAMOperation = {
      id: "op-f",
      name: "Finish",
      type: "engrave",
      entityIds: [img.id],
      depth: finishDepth,
    } as unknown as CAMOperation;
    doc.operations = [rough, finish];
    return { doc, rough };
  }

  test("states the depth in the document's unit, not raw mm", () => {
    // 5mm rough floor against a 2mm finish. In inches that is 0.197 / 0.079.
    const { doc, rough } = docWithReliefOps("in", 5, 2);
    const msg = reliefRoughGougeWarning(rough, doc);

    expect(msg, "expected a gouge warning for a 5mm rough over a 2mm finish").toBeTruthy();
    // The regression: "clears to 5.00 in" for a 5mm floor.
    expect(msg).not.toContain("5.00 in");
    expect(msg).toContain("0.197 in");
  });

  test("a mm document is unchanged", () => {
    // Positive control: the conversion follows the document, it is not a
    // constant divide that happens to make the inch case pass.
    const { doc, rough } = docWithReliefOps("mm", 5, 2);
    const msg = reliefRoughGougeWarning(rough, doc);
    expect(msg).toContain("5.00 mm");
  });

  test("no warning when roughing stays above the finish depth", () => {
    // Guards against the two assertions above passing on a message that fires
    // unconditionally.
    const { doc, rough } = docWithReliefOps("in", 2, 5);
    expect(reliefRoughGougeWarning(rough, doc)).toBeNull();
  });
});

describe("centre-point dialogs", () => {
  test("Circular Array labels and shows its centre in the document's unit", () => {
    const doc = inchDoc();
    const c = doc.add(new CircleEntity({ x: 25.4, y: 50.8 }, 5));
    c.selected = true;
    openCircArrayDialog(doc, () => {});

    const { labels, values } = dialogFields();
    expect(labels.join(" ")).toContain("Centre X (in)");
    expect(labels.join(" ")).not.toContain("(mm)");
    // The circle's centre is 1in, 2in.
    expect(values.map(Number)).toEqual(expect.arrayContaining([1, 2]));
  });

  test("Circular Pattern does too", () => {
    const doc = inchDoc();
    const c = doc.add(new CircleEntity({ x: 25.4, y: 50.8 }, 5));
    c.selected = true;
    openCircularPatternDialog(doc, () => {});

    const { labels } = dialogFields();
    expect(labels.join(" ")).toContain("Centre X (in)");
    expect(labels.join(" ")).not.toContain("(mm)");
  });

  test("a mm document still says mm", () => {
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    const c = doc.add(new CircleEntity({ x: 25.4, y: 50.8 }, 5));
    c.selected = true;
    openCircArrayDialog(doc, () => {});
    expect(dialogFields().labels.join(" ")).toContain("Centre X (mm)");
  });
});

describe("paramRow unit string parsing", () => {
  test("typing explicit mm in an inch document converts to inches and sets model mm", async () => {
    const { paramRow } = await import("../src/ui/camBar/dialog/dialogDom");
    const doc = inchDoc();
    let depth = -5;
    const state = { paramExprs: {} as Record<string, string> };

    const row = paramRow(
      doc,
      state,
      "depth",
      "Cut depth (in)",
      () => depth,
      (v) => {
        depth = v;
      },
      "len",
    );

    // Type "-10 mm" into the input
    row.inp.value = "-10 mm";
    row.inp.dispatchEvent(new Event("change"));

    // Internal model mm is clamped to -10
    expect(depth).toBe(-10);
    // Formula expr was cleared because it is a literal length with units
    expect(state.paramExprs.depth).toBeUndefined();
    // Input view updates to the inch representation: 10mm = 0.394in
    expect(row.inp.value).toContain("-0.394");
    expect(row.badge.textContent).toBe("ƒx");
    expect(row.badge.style.color).toBe("var(--text-dim,#8b909c)");
  });

  test("typing positive length in depth field still clamps to negative cut depth", async () => {
    const { paramRow } = await import("../src/ui/camBar/dialog/dialogDom");
    const doc = new CADDocument({ width: 200, height: 150 }, "mm");
    let depth = -5;
    const state = { paramExprs: {} as Record<string, string> };

    const row = paramRow(
      doc,
      state,
      "depth",
      "Cut depth (mm)",
      () => depth,
      (v) => {
        depth = v;
      },
      "len",
    );

    // Typing positive "10" or "10mm" still results in depth = -10
    row.inp.value = "10";
    row.inp.dispatchEvent(new Event("change"));
    expect(depth).toBe(-10);

    row.inp.value = "15mm";
    row.inp.dispatchEvent(new Event("change"));
    expect(depth).toBe(-15);
  });
});

