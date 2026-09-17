// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CADDocument, DEFAULT_LAYER_ID, ORIGIN_ENTITY_ID, type LayerDef } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import { DesignTreePanel, setTreeDragPayload, getTreeDragPayload } from "../src/ui/designTree";
import { LayersBar } from "../src/ui/layersBar";

const flush = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

describe("CADDocument.moveEntitiesToLayer", () => {
  let doc: CADDocument;
  let line: LineEntity;
  let circle: CircleEntity;
  const layer2: LayerDef = {
    id: "layer-2",
    name: "Cuts",
    color: "#ff0000",
    visible: true,
    locked: false,
  };

  beforeEach(() => {
    doc = new CADDocument({ width: 200, height: 200 });
    doc.layers.push(layer2);
    line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 50, y: 0 }));
    circle = doc.add(new CircleEntity({ x: 20, y: 20 }, 15));
  });

  test("moves an entity to another layer and updates its layerId", () => {
    expect(line.layerId).toBe(DEFAULT_LAYER_ID);
    const moved = doc.moveEntitiesToLayer([line], "layer-2");
    expect(moved).toBe(1);
    expect(line.layerId).toBe("layer-2");
  });

  test("moves multiple entities to target layer", () => {
    const moved = doc.moveEntitiesToLayer([line, circle], "layer-2");
    expect(moved).toBe(2);
    expect(line.layerId).toBe("layer-2");
    expect(circle.layerId).toBe("layer-2");
  });

  test("accepts entity IDs as strings", () => {
    const moved = doc.moveEntitiesToLayer([line.id], "layer-2");
    expect(moved).toBe(1);
    expect(line.layerId).toBe("layer-2");
  });

  test("never moves the hidden origin entity", () => {
    const origin = doc.entities.find((e) => e.id === ORIGIN_ENTITY_ID)!;
    expect(origin).toBeDefined();
    const moved = doc.moveEntitiesToLayer([ORIGIN_ENTITY_ID, line.id], "layer-2");
    expect(moved).toBe(1);
    expect(origin.layerId).toBe(DEFAULT_LAYER_ID);
    expect(line.layerId).toBe("layer-2");
  });

  test("rejects non-existent layer ID and returns 0", () => {
    const moved = doc.moveEntitiesToLayer([line], "non-existent-layer");
    expect(moved).toBe(0);
    expect(line.layerId).toBe(DEFAULT_LAYER_ID);
  });

  test("emits change event when entities move", () => {
    let emitted = false;
    doc.onChange(() => {
      emitted = true;
    });
    doc.moveEntitiesToLayer([line], "layer-2");
    expect(emitted).toBe(true);
  });

  test("does not emit change event if entities are already on target layer", () => {
    line.layerId = "layer-2";
    let emitted = false;
    doc.onChange(() => {
      emitted = true;
    });
    const moved = doc.moveEntitiesToLayer([line], "layer-2");
    expect(moved).toBe(0);
    expect(emitted).toBe(false);
  });
});

describe("DesignTree Move to Layer", () => {
  let doc: CADDocument;
  let line: LineEntity;
  let circle: CircleEntity;
  let host: HTMLElement;
  let pushHistory: ReturnType<typeof vi.fn>;
  let panel: DesignTreePanel;

  const layer2: LayerDef = {
    id: "layer-2",
    name: "Engrave",
    color: "#3b82f6",
    visible: true,
    locked: false,
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 200, height: 200 }, "mm");
    line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
    circle = doc.add(new CircleEntity({ x: 100, y: 100 }, 10));
    host = document.createElement("div");
    document.body.appendChild(host);
    pushHistory = vi.fn();
    panel = new DesignTreePanel({
      container: host,
      doc,
      onHoverEntity: () => {},
      onHoverDimension: () => {},
      onHoverConstraint: () => {},
      pushHistory,
      onDeleteSelection: () => {},
      onGroup: () => {},
    });
    panel.setOpen(true);
  });

  function menuItems(): { label: string; disabled: boolean; click: () => void }[] {
    const menu = [...document.querySelectorAll<HTMLElement>(".ctxmenu")].find(
      (m) => m.style.display === "block",
    );
    if (!menu) throw new Error("no open context menu");
    return [...menu.querySelectorAll<HTMLElement>(".fmenu-item")].map((el) => ({
      label: (el.querySelector("span:not(.fmenu-arrow):not(.fmenu-kbd)")?.textContent ?? "").trim(),
      disabled: el.className.includes("disabled"),
      click: () => el.click(),
    }));
  }

  function rightClick(el: HTMLElement): void {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
  }

  function row(text: string): HTMLElement {
    const found = [...host.querySelectorAll<HTMLElement>(".tree-row")].find((r) =>
      r.querySelector(".tree-label")?.textContent?.includes(text),
    );
    if (!found) throw new Error(`no row matching "${text}"`);
    return found;
  }

  test("omits Move to Layer submenu when only 1 layer exists", () => {
    rightClick(row("Line 40.00 mm"));
    const items = menuItems();
    expect(items.some((i) => i.label === "Move to Layer")).toBe(false);
  });

  test("offers Move to Layer submenu when multiple layers exist", async () => {
    doc.layers.push(layer2);
    doc.emitChange();
    await flush();

    rightClick(row("Line 40.00 mm"));
    const items = menuItems();
    expect(items.some((i) => i.label === "Move to Layer")).toBe(true);
  });

  test("drag-and-drop entity onto layer folder moves entity to that layer", async () => {
    doc.layers.push(layer2);
    doc.emitChange();
    await flush();

    const lineRow = row("Line 40.00 mm");
    const engraveFolder = row("Engrave");

    // Start drag
    lineRow.dispatchEvent(new Event("dragstart"));
    expect(getTreeDragPayload()).toEqual({ type: "entity", id: line.id });

    // Dragover & drop on Engrave folder
    engraveFolder.dispatchEvent(new Event("dragover"));
    engraveFolder.dispatchEvent(new Event("drop"));

    expect(line.layerId).toBe("layer-2");
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });

  test("drag-and-drop group onto layer folder moves all member entities", async () => {
    doc.layers.push(layer2);
    doc.groups.push({
      id: "grp-1",
      name: "Assembly",
      entityIds: [line.id, circle.id],
      rigid: true,
      origin: { x: 0, y: 0 },
      angle: 0,
    });
    doc.emitChange();
    await flush();

    const groupRow = row("Assembly");
    const engraveFolder = row("Engrave");

    // Start drag on group
    groupRow.dispatchEvent(new Event("dragstart"));
    expect(getTreeDragPayload()).toEqual({ type: "group", id: "grp-1" });

    // Drop on Engrave folder
    engraveFolder.dispatchEvent(new Event("drop"));

    expect(line.layerId).toBe("layer-2");
    expect(circle.layerId).toBe("layer-2");
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });
});

describe("LayersBar Context Menu and Actions", () => {
  let doc: CADDocument;
  let line: LineEntity;
  let host: HTMLElement;
  let pushHistory: ReturnType<typeof vi.fn>;
  let layersBar: LayersBar;

  const layer2: LayerDef = {
    id: "layer-2",
    name: "Engrave",
    color: "#3b82f6",
    visible: true,
    locked: false,
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    doc = new CADDocument({ width: 200, height: 200 }, "mm");
    doc.layers.push(layer2);
    line = doc.add(new LineEntity({ x: 0, y: 0 }, { x: 40, y: 0 }));
    host = document.createElement("div");
    document.body.appendChild(host);
    pushHistory = vi.fn();
    layersBar = new LayersBar(host, doc, pushHistory);
  });

  function rightClickLayer(name: string): void {
    const rows = [...host.querySelectorAll<HTMLElement>(".layer-row")];
    const target = rows.find((r) => r.querySelector<HTMLInputElement>("input[type='text']")?.value === name);
    if (!target) throw new Error(`Layer row "${name}" not found`);
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 20 }));
  }

  function menuItems(): { label: string; disabled: boolean; click: () => void }[] {
    const menu = [...document.querySelectorAll<HTMLElement>(".ctxmenu")].find(
      (m) => m.style.display === "block",
    );
    if (!menu) throw new Error("no open context menu");
    return [...menu.querySelectorAll<HTMLElement>(".fmenu-item")].map((el) => ({
      label: (el.querySelector("span:not(.fmenu-arrow):not(.fmenu-kbd)")?.textContent ?? "").trim(),
      disabled: el.className.includes("disabled"),
      click: () => el.click(),
    }));
  }

  test("Move Selection Here moves selected entities to clicked layer", () => {
    line.selected = true;
    doc.emitChange();

    rightClickLayer("Engrave");
    const items = menuItems();
    const moveItem = items.find((i) => i.label === "Move Selection Here");
    expect(moveItem).toBeDefined();
    expect(moveItem!.disabled).toBe(false);

    moveItem!.click();
    expect(line.layerId).toBe("layer-2");
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });

    test("Select All on Layer selects only objects on that layer", () => {
    line.layerId = "layer-2";
    const other = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 10, y: 10 }));
    other.layerId = DEFAULT_LAYER_ID;
    doc.emitChange();

    rightClickLayer("Engrave");
    const items = menuItems();
    const selectAllItem = items.find((i) => i.label === "Select All on Layer");
    expect(selectAllItem).toBeDefined();
    selectAllItem!.click();

    expect(line.selected).toBe(true);
    expect(other.selected).toBe(false);
  });

  test("drag-and-drop entity onto layer row in LayersBar moves entity", () => {
    const rows = [...host.querySelectorAll<HTMLElement>(".layer-row")];
    const engraveRow = rows.find(
      (r) => r.querySelector<HTMLInputElement>("input[type='text']")?.value === "Engrave",
    )!;

    setTreeDragPayload({ type: "entity", id: line.id });
    engraveRow.dispatchEvent(new Event("dragover"));
    engraveRow.dispatchEvent(new Event("drop"));

    expect(line.layerId).toBe("layer-2");
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });
});

