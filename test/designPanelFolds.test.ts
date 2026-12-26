// @vitest-environment happy-dom
/**
 * The Design tab as one list: layers are set up in the Design Tree, folders start folded
 * where the tree shares a column with other panels, and a group folded in Properties stays
 * folded. What only a browser can show (rows inside the panel, fields in line, the tree
 * moving to the left) is in e2e/design-panel.e2e.ts.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import { CADDocument, DEFAULT_LAYER_ID, type LayerDef } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import { PropertiesBar } from "../src/ui/propertiesBar";
import { mountTree } from "./support/designTree";

let doc: CADDocument;
let host: HTMLElement;

const engrave = (): LayerDef => ({
  id: "eng",
  name: "Engrave",
  color: "#3b82f6",
  visible: true,
  locked: false,
});

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.appendChild(host);
  doc = new CADDocument({ width: 200, height: 200 }, "mm");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const row = (id: string) => host.querySelector<HTMLElement>(`.layer-row[data-layer="${id}"]`)!;
const objects = () => host.querySelectorAll(".tree-item").length;

/** Open a layer's menu with its button and choose an entry. */
function choose(id: string, label: string): void {
  row(id).querySelector<HTMLButtonElement>(".layer-more")!.click();
  const item = [...document.querySelectorAll<HTMLElement>(".ctxmenu .fmenu-item")].find((el) =>
    el.textContent?.includes(label),
  );
  if (!item) throw new Error(`no menu entry "${label}"`);
  item.click();
}

describe("folders", () => {
  beforeEach(() => {
    doc.layers.push(engrave());
    doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
    doc.add(new CircleEntity({ x: 100, y: 100 }, 10)).layerId = "eng";
  });

  test("start folded in the column and open anywhere else", () => {
    let inColumn = true;
    const tree = mountTree(host, doc, { inColumn: () => inColumn });
    expect(host.querySelectorAll(".layer-row")).toHaveLength(2);
    expect(objects()).toBe(0);

    inColumn = false;
    tree.refresh();
    expect(objects()).toBe(2);
  });

  test("one the user opened stays open through a change of the drawing", () => {
    mountTree(host, doc, { inColumn: () => true });
    row("eng").querySelector<HTMLButtonElement>(".tree-arrow")!.click();
    expect(objects()).toBe(1);

    doc.add(new CircleEntity({ x: 50, y: 50 }, 5)).layerId = "eng";
    doc.emitChange();
    expect(objects()).toBe(2);
    expect(row(DEFAULT_LAYER_ID).querySelector(".tree-arrow")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
  });
});

describe("a layer's row", () => {
  test("has nothing to choose with one layer, and a choice with two", () => {
    mountTree(host, doc);
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(0);

    doc.layers.push(engrave());
    doc.emitChange();
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    radios[1].click();
    expect(doc.activeLayerId).toBe("eng");
  });

  test("is renamed from its menu", async () => {
    doc.layers.push(engrave());
    const pushHistory = vi.fn();
    mountTree(host, doc, { pushHistory });
    choose("eng", "Rename");
    await Promise.resolve();
    const input = row("eng").querySelector<HTMLInputElement>(".tree-rename-input")!;
    expect(input.value).toBe("Engrave");
    input.value = "Lettering";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(doc.layers[1].name).toBe("Lettering");
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });

  test("becomes workholding from its menu, with a height read in the project's unit", () => {
    doc.layers.push(engrave());
    doc.displayUnit = "in";
    mountTree(host, doc);
    expect(host.querySelector(".layer-clamp-row")).toBeNull();

    choose("eng", "Workholding");
    expect(doc.layers[1].fixture).toBe(true);
    const height = host.querySelector<HTMLInputElement>(".layer-clamp-row input")!;
    height.value = "0.5";
    height.dispatchEvent(new Event("change"));
    expect(doc.layers[1].fixtureHeight).toBeCloseTo(12.7, 6);

    row("eng").querySelector<HTMLButtonElement>(".layer-fixture-toggle")!.click();
    expect(doc.layers[1].fixture).toBe(false);
    expect(doc.layers[1].fixtureHeight).toBeUndefined();
  });
});

test("the list is not redrawn while a button is held on it", async () => {
  doc.layers.push(engrave());
  mountTree(host, doc);
  const eye = row("eng").querySelector<HTMLButtonElement>(".tree-action-btn")!;
  eye.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  // What a field typed in just before does as it loses the focus.
  doc.layers[0].name = "Outline";
  doc.emitChange();
  expect(eye.isConnected).toBe(true);

  window.dispatchEvent(new Event("pointerup"));
  await new Promise((r) => setTimeout(r, 5));
  expect(eye.isConnected).toBe(false);
  expect(row(DEFAULT_LAYER_ID).textContent).toContain("Outline");
});

describe("groups in Properties", () => {
  const mountProps = () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    new PropertiesBar(
      el,
      doc,
      () => {},
      () => {},
      () => {},
      () => true,
    );
    return el;
  };
  const title = (el: HTMLElement, name: string) =>
    [...el.querySelectorAll<HTMLButtonElement>("button.props-section-title")].find((b) =>
      b.textContent?.toLowerCase().includes(name),
    )!;
  const open = (el: HTMLElement, name: string) => title(el, name).getAttribute("aria-expanded");

  beforeEach(() => {
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 40, y: 20 })).selected = true;
  });

  // First: a fold is also kept in memory, for the rest of the file.
  test("only Transform starts folded", () => {
    const el = mountProps();
    expect(open(el, "rectangle")).toBe("true");
    expect(open(el, "transform")).toBe("false");
  });

  test("a fold lasts through changes and other selections, and is saved", () => {
    const el = mountProps();
    title(el, "transform").click();
    title(el, "rectangle").click();
    doc.emitChange();
    expect(open(el, "transform")).toBe("true");
    expect(open(el, "rectangle")).toBe("false");
    // Folded is hidden by the style sheet, on this class.
    expect(title(el, "rectangle").parentElement?.classList.contains("folded")).toBe(true);
    expect(JSON.parse(localStorage.getItem(StorageKeys.propertiesFolds)!)).toEqual({
      transform: false,
      rectangle: true,
    });

    for (const e of doc.entities) e.selected = false;
    doc.add(new CircleEntity({ x: 100, y: 100 }, 10)).selected = true;
    doc.emitChange();
    expect(open(el, "circle")).toBe("true");
    expect(open(el, "transform")).toBe("true");
  });

  test("the shape's layer is a field with the others, and moves it", () => {
    doc.layers.push(engrave());
    const el = mountProps();
    const field = [...el.querySelectorAll(".props-field")].find(
      (r) => r.querySelector("span")?.textContent === "Layer",
    )!;
    expect(field.closest(".props-section")).toBe(title(el, "rectangle").parentElement);
    const select = field.querySelector("select")!;
    select.value = "eng";
    select.dispatchEvent(new Event("change"));
    expect(doc.selected[0].layerId).toBe("eng");
  });
});
