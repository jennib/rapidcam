// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * The coordinate rows show — and commit — WCS.
 *
 * Driven in the app first: a hole placed dead on the origin glyph read
 * "Cx 110.00 Cy 100.00" in the panel while the status bar, the posted program
 * and the glyph itself all called that point zero. The panel measured from the
 * sketch datum at world (0,0); everything else measures from `resolveOrigin`.
 *
 * Asserted at the SURFACE and at the MODEL, because the two failure modes look
 * nothing alike: a row can display the right number and commit the wrong one,
 * which is the 12.7x class this panel has already shipped once.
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

/** A project the way New Project makes one: stock at (50,50), origin centred,
 *  so the WCS zero is world (110,100) and nowhere near the datum. */
function centredDoc(): { doc: CADDocument; circle: CircleEntity } {
  const doc = new CADDocument({ width: 220, height: 200 });
  doc.stockRect = { x: 50, y: 50, width: 120, height: 100 };
  doc.stockThickness = 6;
  doc.origin = { x: "center", y: "center", z: "top" };
  // The NEMA bolt hole: world (86.43, 76.43) = WCS (-23.57, -23.57).
  const circle = doc.add(new CircleEntity({ x: 86.43, y: 76.43 }, 2.75)) as CircleEntity;
  circle.selected = true;
  return { doc, circle };
}

const rowInput = (host: HTMLElement, label: string): HTMLInputElement => {
  const row = [...host.querySelectorAll(".props-row")].find(
    (r) => r.querySelector("span")?.textContent?.trim() === label,
  );
  if (!row) throw new Error(`no "${label}" row`);
  return row.querySelector("input") as HTMLInputElement;
};

const type = (inp: HTMLInputElement, v: string): void => {
  inp.value = v;
  inp.dispatchEvent(new Event("change"));
};

beforeEach(() => {
  document.body.innerHTML = "";
});

test("Cx/Cy read the WCS coordinate, not the raw world one", () => {
  const { doc, circle } = centredDoc();
  const host = mount(doc);
  expect(rowInput(host, "Cx").value).toBe("-23.57");
  expect(rowInput(host, "Cy").value).toBe("-23.57");
  // The model is untouched — this is a frame, not a move.
  expect(circle.center).toEqual({ x: 86.43, y: 76.43 });
});

test("the origin glyph's own point reads zero", () => {
  const doc = new CADDocument({ width: 220, height: 200 });
  doc.stockRect = { x: 50, y: 50, width: 120, height: 100 };
  doc.origin = { x: "center", y: "center", z: "top" };
  const c = doc.add(new CircleEntity({ x: 110, y: 100 }, 5)) as CircleEntity;
  c.selected = true;
  const host = mount(doc);
  expect(rowInput(host, "Cx").value).toBe("0.00");
  expect(rowInput(host, "Cy").value).toBe("0.00");
});

test("typing a WCS coordinate commits the right world position", () => {
  const { doc, circle } = centredDoc();
  const host = mount(doc);
  type(rowInput(host, "Cx"), "0");
  expect(circle.center.x).toBeCloseTo(110, 6); // WCS 0 = world 110
  type(rowInput(host, "Cy"), "-50");
  expect(circle.center.y).toBeCloseTo(50, 6); // the stock's front edge
});

test("a negative coordinate is an ordinary position, not a rejected size", () => {
  // `allowNonPositive` already said so; the offset must not smuggle the size
  // rule back in by making the STORED value the thing that gets range-checked.
  const { doc, circle } = centredDoc();
  const host = mount(doc);
  type(rowInput(host, "Cx"), "-60");
  expect(circle.center.x).toBeCloseTo(50, 6);
});

test("a size row on the same entity is NOT shifted by the origin", () => {
  // The bug this guards: applying the frame to every length row instead of the
  // coordinate rows would read a 5.5mm diameter as -104.5.
  const { doc } = centredDoc();
  const host = mount(doc);
  expect(rowInput(host, "Diameter").value).toBe("5.50");
});

test("an origin at the front-left corner shifts by the stock's own position", () => {
  const { doc } = centredDoc();
  doc.origin = { x: "left", y: "front", z: "top" };
  const host = mount(doc);
  // world 86.43 - stock x 50 = 36.43
  expect(rowInput(host, "Cx").value).toBe("36.43");
});

test("BOUNDING BOX X/Y agree with the entity rows above them", () => {
  // The failure this guards is a panel that contradicts itself: Cx -23.57 for a
  // circle, with X 83.68 for the same circle's bounding box a few rows below.
  const { doc, circle } = centredDoc();
  const host = mount(doc);
  const bboxRow = [...host.querySelectorAll(".props-row")].find(
    (r) => [...r.querySelectorAll("span")].map((s) => s.textContent?.trim())[0] === "X",
  );
  if (!bboxRow) throw new Error("no BOUNDING BOX position row");
  const [bx, by] = [...bboxRow.querySelectorAll("input")] as HTMLInputElement[];
  // bbox min is the centre minus the radius: WCS -23.57 - 2.75 = -26.32.
  expect(bx.value).toBe("-26.32");
  expect(by.value).toBe("-26.32");

  // And it still MOVES by the right amount when typed into.
  bx.value = "0";
  bx.dispatchEvent(new Event("change"));
  // bbox min at WCS 0 = world 110, so the centre lands at 110 + 2.75.
  expect(circle.center.x).toBeCloseTo(112.75, 6);
});

test("BOUNDING BOX W/H are sizes and keep their frame", () => {
  const { doc } = centredDoc();
  const host = mount(doc);
  const sizeRow = [...host.querySelectorAll(".props-row")].find(
    (r) => [...r.querySelectorAll("span")].map((s) => s.textContent?.trim())[0] === "W",
  );
  const [w, h] = [...(sizeRow as Element).querySelectorAll("input")] as HTMLInputElement[];
  expect(w.value).toBe("5.50");
  expect(h.value).toBe("5.50");
});
