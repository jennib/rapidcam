// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, toggleConstruction } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * Marking SEVERAL shapes as construction.
 *
 * A single selection has carried a "Construction" checkbox inside its geometry
 * section for a long time; two or more had no control at all — not in the
 * "Selection · N entities" summary, not beside Layer, nowhere. The X hotkey
 * worked, and the panel never mentioned it, so the feature was reachable only if
 * you already knew it existed.
 *
 * The flip rule is shared with that hotkey (`toggleConstruction`), because "does
 * this press clear them or set them" is precisely the kind of constant this repo
 * keeps finding two disagreeing copies of.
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

function docWith(n: number): { doc: CADDocument; circles: CircleEntity[] } {
  const doc = new CADDocument({ width: 220, height: 200 });
  const circles: CircleEntity[] = [];
  for (let i = 0; i < n; i++) {
    circles.push(doc.add(new CircleEntity({ x: 20 + i * 30, y: 50 }, 5)) as CircleEntity);
  }
  return { doc, circles };
}

/** The Construction checkbox, wherever in the panel it currently lives. */
function constructionBox(host: HTMLElement): HTMLInputElement {
  const row = [...host.querySelectorAll(".props-row")].find(
    (r) => r.querySelector("span")?.textContent?.trim() === "Construction",
  );
  if (!row) throw new Error("no Construction row in the panel");
  return row.querySelector("input") as HTMLInputElement;
}

const marks = (es: Entity[]): boolean[] => es.map((e) => e.isConstruction);

test("a multi-selection gets a Construction checkbox at all", () => {
  const { doc, circles } = docWith(3);
  for (const c of circles) c.selected = true;
  const host = mount(doc);
  // The regression this guards: with 2+ selected the panel showed only the
  // selection summary, Layer and Transform, and no way in.
  expect(() => constructionBox(host)).not.toThrow();
});

test("ticking it marks every selected entity, and unticking clears them", () => {
  const { doc, circles } = docWith(3);
  for (const c of circles) c.selected = true;
  const host = mount(doc);

  constructionBox(host).dispatchEvent(new Event("change"));
  expect(marks(circles)).toEqual([true, true, true]);

  constructionBox(host).dispatchEvent(new Event("change"));
  expect(marks(circles)).toEqual([false, false, false]);
});

test("a mixed selection reads indeterminate, and the first press marks all", () => {
  const { doc, circles } = docWith(3);
  circles[1].isConstruction = true;
  for (const c of circles) c.selected = true;
  const host = mount(doc);

  const box = constructionBox(host);
  expect(box.indeterminate, "mixed must not read as a settled yes or no").toBe(true);
  expect(box.checked).toBe(false);
  expect(box.title).toContain("1 of 3");

  // Not a per-entity flip — that would turn a mixed selection into the
  // complementary mixed selection, which is never what one press means.
  box.dispatchEvent(new Event("change"));
  expect(marks(circles)).toEqual([true, true, true]);
});

test("a single selection still reads its own flag, and is never indeterminate", () => {
  const { doc, circles } = docWith(1);
  circles[0].selected = true;
  const host = mount(doc);

  const box = constructionBox(host);
  expect(box.checked).toBe(false);
  expect(box.indeterminate).toBe(false);
  box.dispatchEvent(new Event("change"));
  expect(circles[0].isConstruction).toBe(true);
});

test("the row leaves the draw MODE alone, for one entity and for many", () => {
  for (const n of [1, 3]) {
    const { doc, circles } = docWith(n);
    for (const c of circles) c.selected = true;
    const host = mount(doc);
    expect(doc.isConstructionMode).toBe(false);
    constructionBox(host).dispatchEvent(new Event("change"));
    expect(doc.isConstructionMode, `${n} selected: the row must not arm the mode`).toBe(false);
  }
});

test("the row joins the selection summary rather than opening a rival section", () => {
  const { doc, circles } = docWith(3);
  for (const c of circles) c.selected = true;
  const host = mount(doc);

  const titles = [...host.querySelectorAll(".props-section-title")].map((t) =>
    (t.textContent ?? "").trim().toLowerCase(),
  );
  // The first cut of this shipped a second fieldset legended "Selection" directly
  // under "Selection · 3 entities", which reads as two controls for one thing.
  expect(new Set(titles).size, `duplicate section titles: ${titles.join(", ")}`).toBe(
    titles.length,
  );
  const summary = [...host.querySelectorAll(".props-section")].find((s) =>
    /Selection · 3 entities/i.test(s.querySelector(".props-section-title")?.textContent ?? ""),
  );
  expect(summary, "no selection summary section").toBeTruthy();
  expect(
    (summary as Element).textContent,
    "the Construction row belongs in the summary section",
  ).toContain("Construction");
});

test("a grouped multi-selection still gets the row, in its own section", () => {
  const { doc, circles } = docWith(3);
  doc.groups.push({
    id: "grp1",
    name: "",
    entityIds: circles.map((c) => c.id),
    rigid: true,
    origin: { x: 50, y: 50 },
    angle: 0,
  });
  for (const c of circles) c.selected = true;
  const host = mount(doc);

  // The group section describes the GROUP, so the row that acts on the
  // SELECTION must not be hung off it — but it must still exist.
  const box = constructionBox(host);
  box.dispatchEvent(new Event("change"));
  expect(marks(circles)).toEqual([true, true, true]);
});

test("toggleConstruction is all-or-nothing", () => {
  const { circles } = docWith(3);
  // none -> all
  toggleConstruction(circles);
  expect(marks(circles)).toEqual([true, true, true]);
  // all -> none
  toggleConstruction(circles);
  expect(marks(circles)).toEqual([false, false, false]);
  // mixed -> all (NOT the complementary mixed set)
  circles[0].isConstruction = true;
  toggleConstruction(circles);
  expect(marks(circles)).toEqual([true, true, true]);
  // degenerate: an empty list is a no-op, not a crash
  expect(() => toggleConstruction([])).not.toThrow();
});
