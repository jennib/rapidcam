// @vitest-environment happy-dom
/**
 * A picture or a 3D model arrives ready to cut: with its toolpaths, in an order that
 * cuts the part free last, and from stock it fits in.
 *
 * Driven through ProjectManager's importers, which a drop, the File menu and the start
 * screen all call. Of eight people who imported an STL, three got as far as Generate and
 * one exported: the model landed on a 10 mm board it was taller than, and the roughing,
 * the finish, the order and the stock were each theirs to find out about.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { loadLibrary } from "../src/cam/toolLibrary";
import type { CAMOperation } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { setLocaleSetting } from "../src/i18n";
import { setStockSize, stockForModel, stockIsUnchosen } from "../src/io/modelStock";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { type PolylineEntity, RasterImageEntity, RectEntity } from "../src/model/entities";
import { imageToolpaths } from "../src/ui/camBar/dialog/opFromState";
import { closeAllModals } from "../src/ui/modal";
import { binarySTL, hemisphere, steppedBlock, type Tri } from "./stlFixtures";
import { mountCamBar } from "./support/camBar";

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    new Proxy(
      { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) },
      { get: (o, k) => (k in o ? o[k as keyof typeof o] : () => {}), set: () => true },
    )) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  // happy-dom's own Option is not a node that a select can hold.
  vi.stubGlobal("Option", function Option(text: string, value: string) {
    return Object.assign(document.createElement("option"), { textContent: text, value });
  });
  setLocaleSetting("en");
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const tick = (name: string) =>
  document.querySelector<HTMLInputElement>(`#stl-backdrop [data-stl=${name}]`)!;
const shown = (el: HTMLElement) => el.closest<HTMLElement>(".tp-field")!.style.display !== "none";
const set = (el: HTMLInputElement, on: boolean) => {
  el.checked = on;
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

/** Import a model into `doc`, up to the dialog. `place` presses Place. */
async function importModel(doc: CADDocument, tris: Tri[], name = "dome") {
  const pushHistory = vi.fn();
  const cb = { onToolpathsAdded: vi.fn(), onStockChanged: vi.fn(), onFitView: vi.fn() };
  const project = Object.assign(Object.create(ProjectManager.prototype), { doc, pushHistory, cb });
  await project.stlImport(new File([binarySTL(tris)], `${name}.stl`));
  return {
    pushHistory,
    cb,
    place: () =>
      document.querySelector<HTMLButtonElement>("#stl-backdrop .tp-apply-btn")!.click(),
  };
}

/** A dome 40 mm across and 20 mm tall: it has an outline, and is taller than a new board. */
const dome = () => hemisphere(20, 24, 48);
/** A staircase 40 x 40 x 25 mm: its outline is its own box. */
const steps = () => steppedBlock(40, 40, 5, 5);
/** A cone 40 mm across and 12 mm tall: thin at its edge, where the tabs hold it. */
const cone = () =>
  dome().map((tri) =>
    tri.map((v, i) => (i % 3 !== 2 || v < 1e-6 ? v : 12 * (1 - Math.hypot(tri[i - 2], tri[i - 1]) / 20))),
  );
const kinds = (doc: CADDocument) => doc.operations.map((o) => o.type);
const outlines = (doc: CADDocument) =>
  doc.entities.filter((e): e is PolylineEntity => e.type === "polyline");
const wrongOrder = (doc: CADDocument) =>
  lintGCode("", buildLintContext(doc)).filter((f) => f.code === "cut-free-before-finish");

describe("importing a 3D model", () => {
  test("brings roughing, finishing and the cut-out, and the part is cut free last", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place, pushHistory, cb } = await importModel(doc, dome());
    place();

    expect(kinds(doc)).toEqual(["relief-rough", "engrave", "profile"]);
    expect(doc.operations.map((o) => o.name)).toEqual([
      "dome — Relief Rough",
      "dome — Relief",
      "dome — Cutout",
    ]);
    expect(wrongOrder(doc)).toEqual([]);
    // One step of Undo takes all of it back, and the list is brought to the front.
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect(cb.onToolpathsAdded).toHaveBeenCalledTimes(1);
  });

  test("carves inside the outline only, a ball's radius past it", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place } = await importModel(doc, dome());
    place();
    const [outline] = outlines(doc);
    const finish = doc.operations[1];
    expect(finish.reliefBoundaryIds).toEqual([outline.id]);
    expect(finish.reliefBoundaryOffset).toBeCloseTo(finish.diameter / 2, 6);
  });

  test("a model that fills its box is cut out along its edges, exactly", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place } = await importModel(doc, steps(), "steps");
    place();
    expect(kinds(doc)).toEqual(["relief-rough", "engrave", "profile"]);
    const [outline] = outlines(doc);
    expect(outline.closed).toBe(true);
    const b = outline.bounds();
    expect([b.max.x - b.min.x, b.max.y - b.min.y]).toEqual([
      expect.closeTo(40, 3),
      expect.closeTo(40, 3),
    ]);
    expect(wrongOrder(doc)).toEqual([]);
  });

  test("the board is already the part's own size: no cut-out is offered ticked", async () => {
    const doc = new CADDocument({ width: 300, height: 250 });
    doc.stockRect = { x: 50, y: 50, width: 40, height: 40 };
    doc.stockThickness = 25;
    await importModel(doc, steps(), "steps");
    expect(tick("cutout").checked).toBe(false);
    expect(shown(tick("stock"))).toBe(false);
  });

  test("with every box cleared it only places the model", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place, cb } = await importModel(doc, dome());
    for (const name of ["toolpaths", "cutout", "stock"]) set(tick(name), false);
    place();
    expect(doc.operations).toEqual([]);
    expect(outlines(doc)).toEqual([]);
    expect(doc.stockThickness).toBe(10);
    expect(doc.entities.some((e) => e instanceof RasterImageEntity)).toBe(true);
    expect(cb.onToolpathsAdded).not.toHaveBeenCalled();
  });

  test("a laser engraves it, and a tufting gun is offered no toolpath for it", async () => {
    const laser = new CADDocument({ width: 200, height: 150 });
    laser.machineKind = "laser";
    const a = await importModel(laser, dome());
    expect(shown(tick("stock"))).toBe(false);
    a.place();
    expect(kinds(laser)).toEqual(["engrave", "profile"]);

    const gun = new CADDocument({ width: 200, height: 150 });
    gun.machineKind = "tufting";
    await importModel(gun, dome());
    expect(document.querySelector("#stl-backdrop [data-stl=toolpaths]")).toBeNull();
  });
});

describe("the stock a model needs", () => {
  test("a new drawing's board is made thick enough, tabs included", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place, cb } = await importModel(doc, dome());
    expect(shown(tick("stock"))).toBe(true);
    expect(tick("stock").checked).toBe(true);
    place();
    expect(doc.stockThickness).toBe(22);
    expect(cb.onStockChanged).toHaveBeenCalled();
  });

  test("without the cut-out it asks for no more than the model's height", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place } = await importModel(doc, dome());
    set(tick("cutout"), false);
    place();
    expect(doc.stockThickness).toBe(20);
  });

  test("in a drawing with work on it, a bigger board is offered and not assumed", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.add(new RectEntity({ x: 5, y: 5 }, { x: 25, y: 25 }));
    const { place } = await importModel(doc, dome());
    expect(shown(tick("stock"))).toBe(true);
    expect(tick("stock").checked).toBe(false);
    place();
    expect(doc.stockThickness).toBe(10);
  });

  test("a board somebody entered is left alone when only the tabs want more", async () => {
    const doc = new CADDocument({ width: 300, height: 250 });
    doc.stockRect = { x: 50, y: 50, width: 200, height: 150 };
    doc.stockThickness = 20;
    await importModel(doc, dome());
    expect(shown(tick("stock"))).toBe(true);
    expect(tick("stock").checked).toBe(false);
  });

  test("a box the user has ticked or cleared stays so when the model is turned", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    await importModel(doc, dome());
    set(tick("stock"), false);
    set(tick("cutout"), false);
    const axis = document.querySelectorAll<HTMLSelectElement>("#stl-backdrop select")[1];
    axis.value = "-Z";
    axis.dispatchEvent(new Event("change", { bubbles: true }));
    expect(tick("stock").checked).toBe(false);
    expect(tick("cutout").checked).toBe(false);
  });

  const model = { widthMM: 40, heightMM: 30, zRangeMM: 9.6 };

  test("only ever grows, and to whole millimetres or sixteenths of an inch", () => {
    const doc = new CADDocument({ width: 60, height: 150 });
    expect(stockForModel(doc, model, false)).toBeNull();
    expect(stockForModel(doc, model, true)).toEqual({ width: 70, height: 150, thickness: 12 });
    doc.displayUnit = "in";
    expect(stockForModel(doc, model, true)?.thickness).toBeCloseTo((25.4 / 16) * 8, 6);
  });

  test("leaves a cylinder, a laser's sheet and a tufting cloth alone", () => {
    const tall = { ...model, zRangeMM: 50 };
    for (const kind of ["laser", "tufting"] as const) {
      const doc = new CADDocument({ width: 200, height: 150 });
      doc.machineKind = kind;
      expect(stockForModel(doc, tall, true)).toBeNull();
    }
  });

  test("keeps the corner the board is placed by", () => {
    const doc = new CADDocument({ width: 300, height: 250 });
    doc.stockRect = { x: 50, y: 60, width: 90, height: 60 };
    setStockSize(doc, { width: 110, height: 110, thickness: 12 });
    expect(doc.stockRect).toEqual({ x: 50, y: 60, width: 110, height: 110 });
    expect(doc.stockThickness).toBe(12);
  });

  test("a board is nobody's choice only at the size the app starts with", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    expect(stockIsUnchosen(doc)).toBe(true);
    doc.stockThickness = 18;
    expect(stockIsUnchosen(doc)).toBe(false);
  });
});

/**
 * The thinnest place of every tab, looking outwards from the part all the way round:
 * across the width of the 6 mm cut, wherever something is left standing in it.
 */
function tabsLeft(doc: CADDocument): number[] {
  const b = outlines(doc)[0].bounds();
  const cx = (b.min.x + b.max.x) / 2;
  const cy = (b.min.y + b.max.y) / 2;
  const r = (b.max.x - b.min.x) / 2;
  const map = rasterizeStock(doc.operations, doc);
  const k = map.gridW / map.stockW;
  const thinnest = Array.from({ length: 360 }, (_, i) => {
    const a = (i * Math.PI) / 180;
    return Math.min(
      ...[1, 2, 3, 4, 5].map((out) => {
        const x = Math.floor((cx + (r + out) * Math.cos(a)) * k);
        const y = Math.floor((cy + (r + out) * Math.sin(a)) * k);
        return map.data[y * map.gridW + x];
      }),
    );
  });
  return thinnest.filter((h) => h > 0.02);
}

describe("the part stays held until the program ends", () => {
  test("the tabs of an imported model stand at their full height", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const { place } = await importModel(doc, cone(), "cone");
    place();
    expect(doc.stockThickness).toBe(14);
    const tabs = tabsLeft(doc);
    expect(tabs.length).toBeGreaterThan(10);
    expect(Math.min(...tabs)).toBeGreaterThan(1.95);
  });

  // The control, and what the stock row is for: on a board only as thick as the
  // model the relief is carved down to the underside, and the tabs with it.
  test("on a board just as thick as the model, they do not", async () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.stockThickness = 12;
    const { place } = await importModel(doc, cone(), "cone");
    set(tick("stock"), false);
    place();
    expect(kinds(doc)).toContain("profile");
    expect(Math.max(0, ...tabsLeft(doc))).toBeLessThan(1);
  });
});

let images = 0;
function pictureDoc(kind: CADDocument["machineKind"] = "mill") {
  const id = `import-tp-${images++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: 8,
    height: 8,
    data: btoa(String.fromCharCode(...new Array(64).fill(90))),
  });
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.machineKind = kind;
  const image = doc.add(new RasterImageEntity(id, { x: 60, y: 40 }, 60, 60, 0)) as RasterImageEntity;
  return { doc, image };
}

/** What differs between two runs that wrote the same thing: the ids. */
const written = (ops: CAMOperation[]) =>
  ops.map(({ id: _id, entityIds, ...rest }) => ({
    ...JSON.parse(JSON.stringify(rest)),
    shapes: entityIds.length,
  }));

describe("the toolpaths a picture brings", () => {
  test.each(["mill", "laser"] as const)(
    "are what + Add Toolpath writes with nothing changed (%s)",
    (kind) => {
      const a = pictureDoc(kind);
      a.image.selected = true;
      const host = document.createElement("div");
      document.body.appendChild(host);
      mountCamBar(host, a.doc);
      [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")]
        .find((b) => b.textContent?.includes("Add Toolpath"))!
        .click();
      document.querySelector<HTMLButtonElement>(".tp-dialog .tp-apply-btn")!.click();

      const b = pictureDoc(kind);
      const ops = imageToolpaths(b.doc, b.image, { library: loadLibrary() });
      expect(ops.map((o) => o.type)).toEqual(
        kind === "mill" ? ["relief-rough", "engrave"] : ["engrave"],
      );
      expect(written(ops)).toEqual(written(a.doc.operations));
    },
  );

  test("are none on a tufting gun", () => {
    const { doc, image } = pictureDoc("tufting");
    expect(imageToolpaths(doc, image)).toEqual([]);
  });
});

describe("a picture counts as part of the piece it is carved into", () => {
  /** A 50 mm part cut out of a 60 mm picture, through the board. */
  const cutOut = (doc: CADDocument, rect: RectEntity): CAMOperation => ({
    id: "out",
    name: "Cutout",
    type: "profile",
    side: "outside",
    entityIds: [rect.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -doc.stockThickness,
    stepdown: 2,
    stepover: 0.4,
  });

  test("so carving it after the cut that frees the piece is reported", () => {
    const { doc, image } = pictureDoc();
    const rect = doc.add(new RectEntity({ x: 65, y: 45 }, { x: 115, y: 95 })) as RectEntity;
    const relief = imageToolpaths(doc, image);
    doc.operations = [cutOut(doc, rect), ...relief];
    expect(wrongOrder(doc).length).toBeGreaterThan(0);
    doc.operations = [...relief, cutOut(doc, rect)];
    expect(wrongOrder(doc)).toEqual([]);
  });

  test("and a picture that only reaches over a neighbouring part's corner is not", () => {
    const { doc, image } = pictureDoc();
    const rect = doc.add(new RectEntity({ x: 110, y: 90 }, { x: 190, y: 145 })) as RectEntity;
    doc.operations = [cutOut(doc, rect), ...imageToolpaths(doc, image)];
    expect(wrongOrder(doc)).toEqual([]);
  });
});
