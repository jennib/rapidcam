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

test("the overflow warning shows for a blank past the sheet, and only then", () => {
  // The screenshot case: a full-sheet blank shifted 50 mm.
  const bad = new CADDocument({ width: 1219.2, height: 1219.2 });
  bad.stockRect = { x: 50, y: 50, width: 1219.2, height: 1219.2 };
  const warn = render(bad).querySelector(".settings-stock-overflow") as HTMLElement;
  expect(warn.style.display).toBe("");

  const ok = new CADDocument({ width: 1219.2, height: 1219.2 });
  ok.stockRect = { x: 50, y: 50, width: 600, height: 400 };
  const host = render(ok);
  expect((host.querySelector(".settings-stock-overflow") as HTMLElement).style.display).toBe("none");
  // The note says what the offset is measured from.
  const note = host.querySelector(".settings-offset-note") as HTMLElement;
  expect(note.textContent).toMatch(/bottom-left/);
  expect(note.style.display).toBe("");
});

test("with Fills sheet on, neither the note nor the warning shows", () => {
  const doc = new CADDocument({ width: 500, height: 500 });
  doc.stockRect = null;
  const host = render(doc);
  expect((host.querySelector(".settings-offset-note") as HTMLElement).style.display).toBe("none");
  expect((host.querySelector(".settings-stock-overflow") as HTMLElement).style.display).toBe("none");
});
