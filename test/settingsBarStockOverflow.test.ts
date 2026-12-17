// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { SettingsBar, stockOverflowsSheet } from "../src/ui/settingsBar";
import { CADDocument } from "../src/model/document";

test("stockOverflowsSheet: inside, touching and past each edge", () => {
  const sheet = { width: 100, height: 80 };
  expect(stockOverflowsSheet({ x: 0, y: 0, width: 100, height: 80 }, sheet)).toBe(false);
  expect(stockOverflowsSheet({ x: 10, y: 10, width: 50, height: 50 }, sheet)).toBe(false);
  expect(stockOverflowsSheet({ x: 1, y: 0, width: 100, height: 80 }, sheet)).toBe(true);
  expect(stockOverflowsSheet({ x: 0, y: 1, width: 100, height: 80 }, sheet)).toBe(true);
  expect(stockOverflowsSheet({ x: -1, y: 0, width: 50, height: 50 }, sheet)).toBe(true);
  expect(stockOverflowsSheet({ x: 0, y: -1, width: 50, height: 50 }, sheet)).toBe(true);
});

function render(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  new SettingsBar(host, doc, () => {});
  return host;
}

function fieldInput(host: HTMLElement, label: string): HTMLInputElement {
  const group = [...host.querySelectorAll(".settings-field-group")].find(
    (g) => g.querySelector("label")?.textContent === label,
  );
  if (!group) throw new Error(`no field labelled "${label}"`);
  return group.querySelector("input.dim") as HTMLInputElement;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("change"));
}

test("the overflow warning shows for a blank past the sheet, and only then", () => {
  // The reported case: a full-sheet blank shifted 50 mm.
  const bad = new CADDocument({ width: 1219.2, height: 1219.2 });
  bad.stockRect = { x: 50, y: 50, width: 1219.2, height: 1219.2 };
  const warn = render(bad).querySelector(".settings-stock-overflow") as HTMLElement;
  expect(warn.style.display).toBe("");

  const ok = new CADDocument({ width: 1219.2, height: 1219.2 });
  ok.stockRect = { x: 50, y: 50, width: 600, height: 400 };
  const host = render(ok);
  expect((host.querySelector(".settings-stock-overflow") as HTMLElement).style.display).toBe("none");
  expect((host.querySelector(".settings-offset-note") as HTMLElement).textContent).toMatch(
    /bottom-left/,
  );
});

test("one Material group: width, height, thickness up front; sheet + offset folded", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  const host = render(doc);
  const titles = [...host.querySelectorAll(".settings-section-title")].map((e) => e.textContent);
  expect(titles).toContain("Material");
  expect(titles).not.toContain("Sheet");
  expect(titles).not.toContain("Stock");

  const fold = host.querySelector("details.settings-fold") as HTMLDetailsElement;
  expect(fold.open).toBe(false);
  // Material's own fields sit outside the fold; sheet and offsets inside it.
  for (const l of ["Width", "Height", "Thickness"])
    expect(fold.contains(fieldInput(host, l))).toBe(false);
  for (const l of ["Sheet width", "Sheet height", "Offset X", "Offset Y"])
    expect(fold.contains(fieldInput(host, l))).toBe(true);
  // Filling: Width/Height show the sheet's size.
  expect(fieldInput(host, "Width").value).toBe("300.00");
});

test("Width while the stock fills the sheet resizes the sheet, no blank created", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  const host = render(doc);
  type(fieldInput(host, "Width"), "400");
  expect(doc.stockRect).toBeNull();
  expect(doc.canvas).toEqual({ width: 400, height: 200 });
});

test("typing an offset positions the blank and grows the sheet to hold it", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  const host = render(doc);
  type(fieldInput(host, "Offset X"), "50");
  expect(doc.stockRect).toEqual({ x: 50, y: 0, width: 300, height: 200 });
  expect(stockOverflowsSheet(doc.stockRect!, doc.canvas)).toBe(false);
  // Width now resizes the blank, not the sheet.
  type(fieldInput(host, "Width"), "100");
  expect(doc.stockRect!.width).toBe(100);
});

test("a blank off the corner opens the fold, so its position is never hidden", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockRect = { x: 20, y: 0, width: 100, height: 100 };
  const fold = render(doc).querySelector("details.settings-fold") as HTMLDetailsElement;
  expect(fold.open).toBe(true);
});

test("New Project's own layout (blank at the margin, derived sheet) stays folded", () => {
  const doc = new CADDocument({ width: 300, height: 250 });
  doc.stockRect = { x: 50, y: 50, width: 200, height: 150 };
  const fold = render(doc).querySelector("details.settings-fold") as HTMLDetailsElement;
  expect(fold.open).toBe(false);
});
