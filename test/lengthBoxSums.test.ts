// @vitest-environment happy-dom
/**
 * In an inch drawing, every box that takes a length reads a sum in inches.
 *
 * Dimensions did first (test/inchFormula.test.ts holds the arithmetic). Left alone,
 * the rest were worse for it: `1/8 + 1/16` typed as a cut depth was 0.19 mm, and a
 * pattern's spacing read even a lone `2` as 2 mm. Each box is driven here through
 * its own input, and asked the same four things.
 */
import { beforeEach, describe, expect, test } from "vitest";
import type { Unit } from "../src/core/units";
import { GENERATORS } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity } from "../src/model/entities";
import { createLinearPattern, regenerateLinearPattern } from "../src/model/patternEngine";
import { evaluateAll, makeVariable } from "../src/model/variables";
import { paramRow } from "../src/ui/camBar/dialog/dialogDom";
import { parseDimAssignment } from "../src/ui/dimAssignment";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { closeAllModals } from "../src/ui/modal";
import { openHexPatternDialog, openLinearPatternDialog } from "../src/ui/patternDialogs";
import { PropertiesBar } from "../src/ui/propertiesBar";
import { VariablesBar } from "../src/ui/variablesBar";

const IN = 25.4;
const noop = () => {};

beforeEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

function newDoc(unit: Unit): CADDocument {
  const doc = new CADDocument({ width: 900, height: 900 }, unit);
  doc.addVariable(makeVariable("width", "254mm", unit));
  doc.addVariable(makeVariable("count3", "3", unit, "scalar"));
  return doc;
}

function host(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

/** One box on the screen: its input, a way to commit it, and what it made. */
interface Box {
  input: HTMLInputElement;
  commit(): void;
  /** Value in mm, and the formula stored for it. */
  result(): { mm: number; expr?: string };
}

const change = (el: HTMLElement) => el.dispatchEvent(new Event("change"));

function field(labelStarts: string): HTMLInputElement {
  const dialogs = [...document.querySelectorAll(".tp-dialog")];
  const row = [...dialogs[dialogs.length - 1].querySelectorAll(".tp-field")].find((r) =>
    r.querySelector("label")?.textContent?.startsWith(labelStarts),
  );
  if (!row) throw new Error(`no field labelled ${labelStarts}`);
  return row.querySelector("input") as HTMLInputElement;
}

const applyDialog = () => {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".tp-apply-btn");
  buttons[buttons.length - 1].click();
};

/** A property field, found by its label. */
function property(el: HTMLElement, label: string): HTMLInputElement {
  const row = [...el.querySelectorAll(".props-field")].find(
    (r) => r.querySelector("span")?.textContent === label,
  );
  if (!row) throw new Error(`no property ${label}`);
  return row.querySelector("input") as HTMLInputElement;
}

function toolpathBox(key: string, conv: "len" | "feed") {
  return (unit: Unit, stored?: string): Box => {
    const doc = newDoc(unit);
    let mm = 1;
    const state = { paramExprs: (stored ? { [key]: stored } : {}) as Record<string, string> };
    const row = paramRow(
      doc,
      state,
      key,
      key,
      () => mm,
      (v) => {
        mm = v;
      },
      conv,
    );
    return {
      input: row.inp,
      commit: () => change(row.inp),
      result: () => ({ mm, expr: state.paramExprs[key] }),
    };
  };
}

const BOXES: Record<string, (unit: Unit, stored?: string) => Box> = {
  "a toolpath length": toolpathBox("tabSpacing", "len"),
  // Inches a minute and millimetres a minute are 25.4 apart, as the lengths are.
  "a feed rate": toolpathBox("feedrate", "feed"),

  "a property with a number of its own (diameter)": (unit, stored) => {
    const doc = newDoc(unit);
    const circle = doc.add(new CircleEntity({ x: 400, y: 400 }, 20)) as CircleEntity;
    if (stored)
      doc.bindings.push({ id: "b1", entityId: circle.id, scalarKey: "r", expr: stored, scale: 0.5 });
    circle.selected = true;
    const el = host();
    new PropertiesBar(el, doc, noop, noop, noop, () => true);
    doc.emitChange();
    const input = property(el, "Diameter");
    return {
      input,
      commit: () => change(input),
      result: () => {
        const expr = doc.bindings[0]?.expr;
        if (!expr) return { mm: circle.radius * 2 };
        const probe = makeVariable("probe", expr, "mm");
        evaluateAll([...doc.variables, probe], [], "mm");
        return { mm: probe.value, expr };
      },
    };
  },

  "a property that is a distance (line length)": (unit, stored) => {
    const doc = newDoc(unit);
    const line = doc.add(new LineEntity({ x: 100, y: 100 }, { x: 140, y: 100 })) as LineEntity;
    line.selected = true;
    const el = host();
    new PropertiesBar(el, doc, noop, noop, noop, () => true);
    doc.emitChange();
    if (stored) {
      const first = property(el, "Length");
      first.value = "width";
      change(first);
      doc.dimensions[0].expr = stored;
      doc.emitChange();
    }
    const input = property(el, "Length");
    return {
      input,
      commit: () => change(input),
      result: () => {
        const expr = doc.dimensions[0]?.expr;
        if (!expr) return { mm: Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y) };
        const probe = makeVariable("probe", expr, "mm");
        evaluateAll([...doc.variables, probe], [], "mm");
        return { mm: probe.value, expr };
      },
    };
  },

  "a part generator": (unit, stored) => {
    const doc = newDoc(unit);
    const gen = GENERATORS["kumiko-asanoha"];
    const open = (editFeatureId?: string) =>
      openGeneratorDialog({ doc, pushHistory: noop, solve: noop, gen, editFeatureId });
    open();
    if (stored) {
      applyDialog();
      doc.features[0].paramExprs = { width: stored };
      open(doc.features[0].id);
    }
    return {
      input: field("Width"),
      commit: applyDialog,
      result: () => ({
        mm: doc.features[0].params.width,
        expr: doc.features[0].paramExprs?.width,
      }),
    };
  },

  "the spacing of a linear pattern": (unit, stored) => {
    const doc = newDoc(unit);
    const circle = doc.add(new CircleEntity({ x: 30, y: 30 }, 5));
    if (stored)
      createLinearPattern(doc, [circle.id], {
        countX: 3,
        countY: 1,
        spacingX: 50,
        spacingY: 0,
        spacingXExpr: stored,
      });
    circle.selected = true;
    openLinearPatternDialog(doc, noop);
    return {
      input: field(stored ? "Spacing X" : "Gap X"),
      commit: applyDialog,
      result: () => {
        const p = doc.patterns[0].params as { spacingX: number; spacingXExpr?: string };
        return { mm: p.spacingX, expr: p.spacingXExpr };
      },
    };
  },

  "the spacing of a honeycomb": (unit, stored) => {
    const doc = newDoc(unit);
    const circle = doc.add(new CircleEntity({ x: 30, y: 30 }, 5));
    circle.selected = true;
    openHexPatternDialog(doc, noop);
    if (stored) {
      applyDialog();
      (doc.patterns[0].params as { spacingExpr?: string }).spacingExpr = stored;
      for (const e of doc.entities) e.selected = e.id === circle.id;
      openHexPatternDialog(doc, noop);
    }
    return {
      input: field("Spacing"),
      commit: applyDialog,
      result: () => {
        const p = doc.patterns[0].params as { spacing: number; spacingExpr?: string };
        return { mm: p.spacing, expr: p.spacingExpr };
      },
    };
  },
};

describe.each(Object.entries(BOXES))("%s", (_name, open) => {
  test.each([
    ["3", 3, undefined],
    ["2-5/16", 2.3125, undefined],
    ["2 5/8 + 1/2", 3.125, "2 5/8in + 1/2in"],
    ["2-5/8 + 1/2", 3.125, "2 5/8in + 1/2in"],
    ["width - 3", 7, "width - 3in"],
    ["count3 * 2 + 1/2", 6.5, "count3 * 2in + 1/2in"],
    ["width - 3mm", 10 - 3 / IN, "width - 3mm"],
  ])("in an inch drawing %s is %s inches", (typed, inches, expr) => {
    const box = open("in");
    box.input.value = typed;
    box.commit();
    const got = box.result();
    expect(got.mm).toBeCloseTo(inches * IN, 6);
    expect(got.expr).toBe(expr);
  });

  test("a drawing in millimetres reads a sum as it always did", () => {
    const box = open("mm");
    box.input.value = "width - 3";
    box.commit();
    expect(box.result()).toEqual({ mm: 251, expr: "width - 3" });
  });

  test("an older formula shows the millimetres it means, and editing it keeps them", () => {
    const box = open("in", "width - 3");
    expect(box.input.value).toBe("width - 3mm");
    box.input.value = "width - 4mm";
    box.commit();
    expect(box.result()).toEqual({ mm: 250, expr: "width - 4mm" });
  });

  test("taking the mm off an older formula makes it inches", () => {
    const box = open("in", "width - 3");
    box.input.value = "width - 3";
    box.commit();
    expect(box.result().expr).toBe("width - 3in");
    expect(box.result().mm).toBeCloseTo(7 * IN, 6);
  });

  test("an older formula in a millimetre drawing is shown as it is stored", () => {
    expect(open("mm", "width - 3").input.value).toBe("width - 3");
  });
});

describe("what is not a length stays a plain number", () => {
  test("a count in a toolpath", () => {
    const doc = newDoc("in");
    let count = 1;
    const state = { paramExprs: {} as Record<string, string> };
    const row = paramRow(
      doc,
      state,
      "tabCount",
      "Tabs",
      () => count,
      (v) => {
        count = v;
      },
    );
    row.inp.value = "2 + 1";
    change(row.inp);
    expect(count).toBe(3);
    expect(state.paramExprs.tabCount).toBe("2 + 1");
  });

  test("the count of a pattern, beside a spacing in inches", () => {
    const doc = newDoc("in");
    doc.add(new CircleEntity({ x: 30, y: 30 }, 5)).selected = true;
    openLinearPatternDialog(doc, noop);
    field("Count X").value = "2 + 1";
    field("Gap X").value = "1 + 1/2";
    applyDialog();
    const p = doc.patterns[0].params as { spacingX: number };
    expect(p).toMatchObject({ countX: 3, countXExpr: "2 + 1" });
    expect(p.spacingX).toBeCloseTo(1.5 * IN, 9);
  });

  test("an angle in Properties", () => {
    const doc = newDoc("in");
    const line = doc.add(new LineEntity({ x: 100, y: 100 }, { x: 140, y: 100 }));
    line.selected = true;
    const el = host();
    new PropertiesBar(el, doc, noop, noop, noop, () => true);
    doc.emitChange();
    const input = property(el, "Angle");
    input.value = "20 + 10";
    change(input);
    expect(doc.dimensions.map((d) => d.expr)).toEqual(["20 + 10"]);
  });
});

describe("Enter on a toolpath formula left alone", () => {
  test("keeps it as it was stored", () => {
    const doc = newDoc("in");
    const state = { paramExprs: { tabSpacing: "width - 3" } as Record<string, string> };
    const row = paramRow(doc, state, "tabSpacing", "Spacing", () => 251, noop, "len");
    row.inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(state.paramExprs.tabSpacing).toBe("width - 3");
  });

  test("a tool measured in millimetres keeps its own unit in an inch drawing", () => {
    const doc = newDoc("in");
    let mm = 1;
    const state = { paramExprs: {} as Record<string, string> };
    const row = paramRow(
      doc,
      state,
      "diameter",
      "Diameter",
      () => mm,
      (v) => {
        mm = v;
      },
      "len",
      { unit: "mm" },
    );
    row.inp.value = "3 + 1";
    change(row.inp);
    expect(mm).toBe(4);
  });
});

describe("a pattern's spacing in an inch drawing", () => {
  const pattern = (spacingX: number) => {
    const doc = newDoc("in");
    const circle = doc.add(new CircleEntity({ x: 30, y: 30 }, 5));
    createLinearPattern(doc, [circle.id], { countX: 3, countY: 1, spacingX, spacingY: 0 });
    circle.selected = true;
    openLinearPatternDialog(doc, noop);
    return doc;
  };

  test("is shown in inches, with the unit in its label", () => {
    pattern(2 * IN);
    expect(field("Spacing X").value).toBe("2");
    const label = field("Spacing X").parentElement?.querySelector("label")?.textContent;
    expect(label).toBe("Spacing X (in)");
  });

  test("left alone, it does not move by what the display rounds off", () => {
    const doc = pattern(50);
    applyDialog();
    expect((doc.patterns[0].params as { spacingX: number }).spacingX).toBe(50);
  });

  test("a stored one is still read in millimetres when the pattern is rebuilt", () => {
    const doc = pattern(50);
    const p = doc.patterns[0];
    if (p.kind !== "linear") throw new Error("not linear");
    regenerateLinearPattern(doc, p, { ...p.params, spacingXExpr: "40 + 2" });
    expect(p.params.spacingX).toBe(42);
  });
});

describe("the Variables panel", () => {
  function panel(unit: Unit, expr: string, kind?: "scalar") {
    const doc = newDoc(unit);
    doc.addVariable(makeVariable("v", expr, unit, kind));
    const el = host();
    new VariablesBar(el, doc, () => evaluateAll(doc.variables, [], unit), noop);
    const v = doc.variables[doc.variables.length - 1];
    const input = el.querySelector(`[data-vid="${v.id}"][data-field="val"]`) as HTMLInputElement;
    return {
      input,
      async type(text: string) {
        input.value = text;
        input.dispatchEvent(new Event("blur"));
        await new Promise((done) => setTimeout(done, 5));
        return { expr: v.expr, value: v.value };
      },
    };
  }

  test.each([
    ["3", "3", 3],
    ["23-5/16", "23 5/16", 23.3125],
    ["20 5/8 + 1/2", "20 5/8in + 1/2in", 21.125],
    ["width - 3", "width - 3in", 7],
  ])("in an inch drawing %s is stored %s", async (typed, expr, inches) => {
    const got = await panel("in", "1").type(typed);
    expect(got.expr).toBe(expr);
    expect(got.value).toBeCloseTo(inches * IN, 6);
  });

  test("a Number is left as it is typed", async () => {
    expect(await panel("in", "1", "scalar").type("2 + 1")).toEqual({ expr: "2 + 1", value: 3 });
  });

  test("a drawing in millimetres stores what was typed", async () => {
    expect(await panel("mm", "1").type("width - 3")).toEqual({ expr: "width - 3", value: 251 });
  });

  test("shows an older formula in its millimetres, and a plain number as it is", () => {
    expect(panel("in", "width - 3").input.value).toBe("width - 3mm");
    expect(panel("in", "3").input.value).toBe("3");
    expect(panel("in", "3", "scalar").input.value).toBe("3");
  });

  test("taking the mm off an older formula makes it inches", async () => {
    // What is typed is then letter for letter what is stored, and means something else.
    const got = await panel("in", "width - 3").type("width - 3");
    expect(got.expr).toBe("width - 3in");
    expect(got.value).toBeCloseTo(7 * IN, 9);
  });

  test("leaving an older formula alone does not rewrite it", async () => {
    const p = panel("in", "width - 3");
    expect(await p.type(p.input.value)).toMatchObject({ expr: "width - 3" });
  });
});

test("a variable named from an angle is a Number, in either drawing", () => {
  for (const unit of ["mm", "in"] as const) {
    const made = parseDimAssignment("lean = 30", unit, new Map(), "angle-x");
    expect(made).toMatchObject({ ok: true, expr: "30", kind: "scalar", value: 30 });
  }
});
