// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { type ENTITY_TYPES, LineEntity, PointEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * The properties panel for a point.
 *
 * `buildEntityPropertiesSection` was a chain of `instanceof` covering eight of
 * the nine entity types and simply falling off the end for the ninth. Selecting
 * a point produced no geometry section at all — no coordinates, not even the
 * Construction toggle every other entity gets — while the Layer and Transform
 * sections still rendered, so the panel looked like it was working.
 *
 * Driven in the browser before the fix, a selected point's panel read:
 *   "Properties | LAYER | Default | TRANSFORM"
 * against a line's:
 *   "Properties | LINE | Length | Angle | Ax | Ay | Bx | By | Construction | …"
 *
 * X and Y and nothing else is deliberate: it is what AutoCAD's Properties
 * palette offers for a POINT and what a Fusion sketch point exposes.
 *
 * Assertions go to the MODEL where they can — a row that renders but commits
 * nothing looks identical from the DOM.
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

function sectionTitles(host: HTMLElement): string[] {
  return [...host.querySelectorAll(".props-section-title, .section-title")].map(
    (e) => e.textContent?.trim() ?? "",
  );
}

function rowLabels(host: HTMLElement): string[] {
  return [...host.querySelectorAll(".props-row")].map(
    (r) => r.querySelector("span")?.textContent ?? "",
  );
}

function input(host: HTMLElement, label: string): HTMLInputElement {
  for (const r of host.querySelectorAll(".props-row")) {
    if (r.querySelector("span")?.textContent === label) {
      const inp = r.querySelector("input");
      if (inp) return inp as HTMLInputElement;
    }
  }
  throw new Error(`no input for "${label}" — have: ${rowLabels(host).join(", ")}`);
}

function selectOnly(doc: CADDocument, id: string): void {
  doc.clearSelection();
  const e = doc.entities.find((x) => x.id === id);
  if (!e) throw new Error(`no entity ${id}`);
  e.selected = true;
  doc.emitChange();
}

beforeEach(() => {
  document.body.innerHTML = "";
});

test("a selected point gets a POINT section with its coordinates", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  const pt = doc.add(new PointEntity({ x: 30, y: 40 }));
  const host = mount(doc);
  selectOnly(doc, pt.id);

  expect(sectionTitles(host)).toContain("POINT");
  expect(rowLabels(host)).toEqual(expect.arrayContaining(["X", "Y", "Construction"]));
});

test("the coordinate fields show the point's real position", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  const pt = doc.add(new PointEntity({ x: 30, y: 40 })) as PointEntity;
  const host = mount(doc);
  selectOnly(doc, pt.id);

  expect(Number(input(host, "X").value)).toBeCloseTo(30, 6);
  expect(Number(input(host, "Y").value)).toBeCloseTo(40, 6);
});

test("editing X moves the point in the document", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  const pt = doc.add(new PointEntity({ x: 30, y: 40 })) as PointEntity;
  const host = mount(doc);
  selectOnly(doc, pt.id);

  const x = input(host, "X");
  x.value = "55";
  x.dispatchEvent(new Event("change", { bubbles: true }));

  // The model, not the field: a row that renders but commits nothing looks the
  // same from the DOM.
  expect(pt.pos.x).toBeCloseTo(55, 6);
  expect(pt.pos.y).toBeCloseTo(40, 6); // and Y is left alone
});

test("the point panel does not leak into other entity types", () => {
  // Positive control for the tests above: a line still gets its own section and
  // NOT the point one, so "contains POINT" above means the dispatch picked the
  // right branch rather than always adding it.
  const doc = new CADDocument({ width: 200, height: 150 });
  const line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 10, y: 0 }));
  const host = mount(doc);
  selectOnly(doc, line.id);

  expect(sectionTitles(host)).toContain("LINE");
  expect(sectionTitles(host)).not.toContain("POINT");
});

/**
 * The panel's own copy of the entity-type list. The switch it dispatches on is
 * exhaustive at compile time, but nothing said the *sections* it produces are
 * distinct or that a type is not quietly sharing another's panel — so pin that
 * every type puts SOMETHING geometry-ish on screen.
 */
test("every entity type produces a geometry section", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  const host = mount(doc);

  // Only the types this test can construct trivially; the rest are covered by
  // their own spec files. The point of the list is that `point` is in it.
  const specimens: Partial<Record<keyof typeof ENTITY_TYPES, () => string>> = {
    point: () => doc.add(new PointEntity({ x: 5, y: 5 })).id,
    line: () => doc.add(new LineEntity({ x: 0, y: 0 }, { x: 9, y: 9 })).id,
  };

  for (const [type, make] of Object.entries(specimens)) {
    const id = (make as () => string)();
    selectOnly(doc, id);
    const titles = sectionTitles(host);
    expect(titles, `no geometry section for a ${type}`).toContain(type.toUpperCase());
  }
});
