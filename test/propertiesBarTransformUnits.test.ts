// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * The Transform sections read the document's display unit.
 *
 * They did not. BOUNDING BOX, SCALE and FIT TO CANVAS (now ALIGN TO STOCK) each hand-rolled their
 * `<input>` with `value.toFixed(2)` and read it back with `parseFloat` — raw
 * MILLIMETRES — while every entity row a few centimetres above went through
 * `formatLength`/`parseLength`. Driven in the browser on an inch document, one
 * circle at (25.4, 50.8) with r=12.7 read:
 *
 *   CIRCLE:       Radius [0.500] in   Cx [1.000] in   Cy [2.000] in
 *   BOUNDING BOX: W [25.40] H [25.40]   X [12.70] Y [38.10]
 *   SCALE:        W [25.40] H [25.40]
 *   FIT TO CANVAS: Margin [10] mm
 *
 * with no unit label on the Transform rows at all. X/Y and Scale W/H are
 * editable, so typing `2` meant 2mm to the app and 2in to the user — a silent
 * 12.7x error on the field, not a display nicety.
 *
 * This is the defect class the CAM dialogs already hit once: when a length is
 * formatted in a new place, that place re-derives the unit rule and gets it
 * wrong. Assertions here go to the MODEL for the editable fields — a row that
 * displays correctly but commits millimetres looks identical from the DOM.
 */

function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  new PropertiesBar(
    host,
    doc,
    () => {},
    () => {},
    () => {},
    () => true,
  );
  doc.emitChange();
  return host;
}

/** A 1in x 1in circle at (1in, 2in), expressed in the mm the model stores. */
function inchDoc(): { doc: CADDocument; circle: CircleEntity } {
  const doc = new CADDocument({ width: 200, height: 150 }, "in");
  const circle = doc.add(new CircleEntity({ x: 25.4, y: 50.8 }, 12.7)) as CircleEntity;
  circle.selected = true;
  return { doc, circle };
}

/** Every section title → the input values on its rows. */
function sections(host: HTMLElement): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current = "";
  for (const node of host.querySelectorAll(".props-section-title, .section-title, .props-row")) {
    if (!node.classList.contains("props-row")) {
      current = node.textContent?.trim().toUpperCase() ?? "";
      if (!out.has(current)) out.set(current, []);
      continue;
    }
    const vals = [...node.querySelectorAll("input")].map((i) => (i as HTMLInputElement).value);
    out.get(current)?.push(...vals);
  }
  return out;
}

function inputsOf(host: HTMLElement, section: string): HTMLInputElement[] {
  let current = "";
  const found: HTMLInputElement[] = [];
  for (const node of host.querySelectorAll(".props-section-title, .section-title, .props-row")) {
    if (!node.classList.contains("props-row")) {
      current = node.textContent?.trim().toUpperCase() ?? "";
      continue;
    }
    if (current === section) {
      found.push(...([...node.querySelectorAll("input")] as HTMLInputElement[]));
    }
  }
  if (found.length === 0) throw new Error(`no inputs in section ${section}`);
  return found;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

test("BOUNDING BOX shows inches in an inch document, not raw mm", () => {
  const { doc } = inchDoc();
  const host = mount(doc);
  const bbox = sections(host).get("BOUNDING BOX") ?? [];

  // W, H, X, Y — a 1in circle whose left/bottom sit at 0.5in / 1.5in.
  expect(bbox.map(Number)).toEqual([1, 1, 0.5, 1.5]);
  // The regression this replaces: 25.40 / 25.40 / 12.70 / 38.10.
  expect(bbox.map(Number)).not.toContain(25.4);
});

test("SCALE shows inches too", () => {
  const { doc } = inchDoc();
  const host = mount(doc);
  expect((sections(host).get("SCALE") ?? []).map(Number)).toEqual([1, 1]);
});

test("a mm document is unchanged", () => {
  // Positive control: the conversion is the document's unit, not a constant
  // divide that happens to make the inch case pass.
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  const circle = doc.add(new CircleEntity({ x: 25.4, y: 50.8 }, 12.7));
  circle.selected = true;
  const host = mount(doc);
  expect((sections(host).get("BOUNDING BOX") ?? []).map(Number)).toEqual([25.4, 25.4, 12.7, 38.1]);
});

test("typing a position in inches moves the object by inches", () => {
  const { doc, circle } = inchDoc();
  const host = mount(doc);
  // BOUNDING BOX inputs: [W(disabled), H(disabled), X, Y]
  const [, , x] = inputsOf(host, "BOUNDING BOX");

  x.value = "2"; // two INCHES, i.e. the left edge to 50.8mm
  x.dispatchEvent(new Event("change", { bubbles: true }));

  // The model, in mm. Before the fix this moved the circle to x=2mm.
  expect(circle.center.x).toBeCloseTo(50.8 + 12.7, 6);
});

test("an unreadable position is put back rather than silently ignored", () => {
  const { doc, circle } = inchDoc();
  const host = mount(doc);
  const [, , x] = inputsOf(host, "BOUNDING BOX");
  const before = circle.center.x;

  x.value = "not a number";
  x.dispatchEvent(new Event("change", { bubbles: true }));

  expect(circle.center.x).toBeCloseTo(before, 6); // nothing moved
  expect(Number(x.value)).toBeCloseTo(0.5, 6); // and the field shows the truth again
});

test("Scale still accepts a percentage, which is unit-free", () => {
  const { doc } = inchDoc();
  const host = mount(doc);
  const [w, h] = inputsOf(host, "SCALE");

  w.value = "50%";
  w.dispatchEvent(new Event("input", { bubbles: true }));

  // Aspect lock mirrors the RESULTING length, in the display unit — not the
  // literal "50%", which would be a percentage of the other dimension.
  expect(Number(h.value)).toBeCloseTo(0.5, 6);
});

test("the Fit margin default is round in whichever unit is in use", () => {
  // 10mm converted flat gave an inch document "0.394", which reads as a
  // measurement rather than a default. Half an inch is the inch-document
  // equivalent, the same way the arrow-key nudge picks 0.05in over 1mm.
  const inches = mount(inchDoc().doc);
  expect(Number(inputsOf(inches, "ALIGN TO STOCK")[0].value)).toBeCloseTo(0.5, 3);

  document.body.innerHTML = "";
  const mm = new CADDocument({ width: 200, height: 150 }, "mm");
  mm.add(new CircleEntity({ x: 25.4, y: 50.8 }, 12.7)).selected = true;
  expect(Number(inputsOf(mount(mm), "ALIGN TO STOCK")[0].value)).toBeCloseTo(10, 3);
});
