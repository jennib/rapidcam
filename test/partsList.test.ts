// @vitest-environment happy-dom
/**
 * The Parts folder of the Design Tree, and the cut list copied from it. What a
 * part is and what it is called are test/parts.test.ts's; this is the clicking.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { listParts } from "../src/cam/parts";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { copyCutList, cutListText, partRowName, partRows } from "../src/ui/cutList";
import { DesignTreePanel } from "../src/ui/designTree";
import { partNameText } from "../src/ui/generatorLabels";

const flush = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Two shelves with a hole each, and a door. */
function drawing(): CADDocument {
  const doc = new CADDocument({ width: 1000, height: 800 });
  doc.stockThickness = 18;
  for (const x of [0, 300]) {
    doc.add(new RectEntity({ x, y: 0 }, { x: x + 250, y: 100 })).name = "Shelf";
    doc.add(new CircleEntity({ x: x + 20, y: 20 }, 4));
  }
  doc.add(new RectEntity({ x: 0, y: 200 }, { x: 304.8, y: 600 }));
  doc.clearSelection();
  return doc;
}

function mount(doc: CADDocument) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const pushHistory = vi.fn();
  const hovered: (string | null)[] = [];
  const panel = new DesignTreePanel({
    container: host,
    doc,
    onHoverEntity: (id) => hovered.push(id),
    onHoverDimension: () => {},
    onHoverConstraint: () => {},
    pushHistory,
    onDeleteSelection: () => {},
  });
  panel.setOpen(true);
  const rows = () => [...host.querySelectorAll<HTMLElement>(".tree-part-row")];
  return { host, pushHistory, hovered, rows, texts: () => rows().map((r) => r.textContent) };
}

/** Stand in for the browser's clipboard; returns what was written. */
function clipboard(write: (s: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: write },
    configurable: true,
  });
}

const said = () => document.body.textContent ?? "";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the Parts folder", () => {
  test("comes first, with name, count and size", () => {
    const { host, texts } = mount(drawing());
    expect(host.querySelector(".tree-node .tree-label")?.textContent).toBe("Parts");
    expect(texts()).toEqual(["Shelf×2250 × 100", "Part 1400 × 304.8"]);
  });

  test("a click selects every one of that part, with its holes, and nothing else", async () => {
    const doc = drawing();
    const { rows } = mount(doc);
    rows()[0].querySelector<HTMLElement>(".tree-label-group")!.click();
    await flush();
    expect(doc.entities.filter((e) => e.selected)).toHaveLength(4);
    expect(rows().map((r) => r.classList.contains("selected"))).toEqual([true, false]);
    rows()[1].querySelector<HTMLElement>(".tree-label-group")!.click();
    expect(doc.entities.filter((e) => e.selected)).toHaveLength(1);
  });

  test("a double-click names them, as one undo step", async () => {
    const doc = drawing();
    const { rows, texts, pushHistory, host } = mount(doc);
    rows()[0].querySelector(".tree-label")!.dispatchEvent(new MouseEvent("dblclick"));
    const input = host.querySelector<HTMLInputElement>(".tree-rename-input")!;
    expect(input.value).toBe("Shelf");
    input.value = "Drawer front";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect(texts()[0]).toBe("Drawer front×2250 × 100");
    expect(doc.entities.filter((e) => e.name === "Drawer front")).toHaveLength(2);
  });

  test("hovering points at it on the drawing", () => {
    const doc = drawing();
    const { rows, hovered } = mount(doc);
    rows()[1].dispatchEvent(new MouseEvent("mouseenter"));
    expect(hovered).toEqual([listParts(doc)[1].parts[0].outlineIds[0]]);
  });

  test("is not there for a wrapped job, or with nothing drawn", () => {
    const wrapped = drawing();
    wrapped.machineKind = "mill-rotary";
    expect(wrapped.isRotary, "control").toBe(true);
    expect(mount(wrapped).rows()).toHaveLength(0);
    const { host } = mount(new CADDocument({ width: 300, height: 200 }));
    expect(host.querySelector(".tree-cut-list-btn")).toBeNull();
  });
});

describe("in another language", () => {
  afterEach(() => setLocaleSetting("en"));

  test("an old file's generated parts, and parts nobody named, are in it too", () => {
    const doc = new CADDocument({ width: 1200, height: 1200 });
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, partName: partNameText });
    expect(partRows(doc).map((r) => r.name), "control: English").toContain("Front wall");
    setLocaleSetting("es");
    for (const e of doc.entities) e.name = undefined;
    doc.add(new RectEntity({ x: 900, y: 900 }, { x: 1000, y: 1100 }));
    const names = partRows(doc).map(partRowName);
    expect(names).toContain("Pared frontal");
    expect(names).toContain("Pieza 1");
  });

  test("a new box is named in it", () => {
    setLocaleSetting("es");
    const doc = new CADDocument({ width: 1200, height: 1200 });
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, partName: partNameText });
    expect(doc.entities.map((e) => e.name)).toContain("Pared frontal");
  });
});

describe("the cut list", () => {
  test("is a table a spreadsheet can paste", () => {
    const doc = drawing();
    doc.material = "hardwood";
    expect(cutListText(doc, listParts(doc)).split("\n").map((l) => l.split("\t"))).toEqual([
      ["Part", "Qty", "Length (mm)", "Width (mm)", "Thickness (mm)", "Material"],
      ["Shelf", "2", "250.00", "100.00", "18.00", "Hardwood, hardwood plywood"],
      ["Part 1", "1", "400.00", "304.80", "18.00", "Hardwood, hardwood plywood"],
    ]);
  });

  test("is in the drawing's unit, and leaves out a material nobody set", () => {
    const doc = drawing();
    doc.displayUnit = "in";
    const [head, , door] = cutListText(doc, listParts(doc)).split("\n");
    expect(head).toBe("Part\tQty\tLength (in)\tWidth (in)\tThickness (in)");
    expect(door).toBe("Part 1\t1\t15.748\t12.000\t0.709");
  });

  test("a name cannot break the table or run as a formula", () => {
    const doc = drawing();
    doc.entities.find((e) => e.name === "Shelf")!.name = '=HYPERLINK("x")\tand\nmore';
    const lines = cutListText(doc, listParts(doc)).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[1].split("\t")).toHaveLength(5);
    expect(lines[1].split("\t")[0]).toBe('\'=HYPERLINK("x") and more');
  });

  test("the button copies it and says how many", async () => {
    const written: string[] = [];
    clipboard(async (s) => void written.push(s));
    const doc = drawing();
    const { host } = mount(doc);
    host.querySelector<HTMLElement>(".tree-cut-list-btn")!.click();
    await flush();
    expect(written).toEqual([cutListText(doc, listParts(doc))]);
    expect(said()).toContain("Cut list copied: 3 parts.");
  });

  test("a browser that refuses is not reported as a copy", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    await copyCutList(drawing());
    expect(said()).toContain("would not let RapidCAM copy");
    expect(said()).not.toContain("Cut list copied");
  });

  test("with nothing drawn it says there are no parts", async () => {
    const write = vi.fn(async () => {});
    clipboard(write);
    await copyCutList(new CADDocument({ width: 300, height: 200 }));
    expect(write).not.toHaveBeenCalled();
    expect(said()).toContain("No parts found");
  });
});
