// @vitest-environment happy-dom
/**
 * Importing a picture asks what it is for, and tracing one needs no picture on the
 * canvas first. Driven through ProjectManager's importer, which a drop, the File menu
 * and the start screen all call, with only the decoding of the file faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocaleSetting } from "../src/i18n";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RasterImageEntity, RectEntity } from "../src/model/entities";
import { ORIGIN_ENTITY_ID } from "../src/model/ids";

const PX = { w: 200, h: 150 };
/** A dark 80 x 30 px bar with a light hole, on a light board. */
const tool = () => {
  const g = new Uint8Array(PX.w * PX.h).fill(225);
  for (let y = 60; y < 90; y++) for (let x = 60; x < 140; x++) g[y * PX.w + x] = 40;
  for (let y = 70; y < 80; y++) for (let x = 70; x < 80; x++) g[y * PX.w + x] = 225;
  return g;
};

let pixels = tool;

vi.mock("../src/core/imageManager", async (orig) => ({
  ...(await orig<typeof import("../src/core/imageManager")>()),
  decodeImageFile: async (f: File) => ({ name: f.name, width: 200, height: 150, gray: pixels() }),
}));

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    new Proxy(
      { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) },
      { get: (o, k) => (k in o ? o[k as keyof typeof o] : () => {}), set: () => true },
    )) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  setLocaleSetting("en");
  document.body.innerHTML = "";
  localStorage.clear();
  pixels = tool;
});
afterEach(() => {
  document.body.innerHTML = "";
});

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
const shapes = (doc: CADDocument) => doc.entities.filter((e) => e.id !== ORIGIN_ENTITY_ID);

/** Import the picture into a 400 x 300 board, up to the question. */
async function importPicture(kind: CADDocument["machineKind"] = "mill") {
  const doc = new CADDocument({ width: 600, height: 500 });
  doc.machineKind = kind;
  doc.stockRect = { x: 100, y: 100, width: 400, height: 300 };
  const pushHistory = vi.fn();
  const importer: ProjectManager = Object.assign(Object.create(ProjectManager.prototype), {
    doc,
    pushHistory,
    cb: {},
  });
  const done = importer.imageImport(new File(["x"], "tools.png", { type: "image/png" }));
  await vi.waitFor(() => expect($("#picture-use-backdrop") ?? $("#iad-backdrop")).not.toBeNull());
  return { doc, pushHistory, done };
}

async function traceIt(kind?: CADDocument["machineKind"]) {
  const r = await importPicture(kind);
  $("[data-use=trace]")!.click();
  await r.done;
  expect($("#trace-dialog-backdrop")).not.toBeNull();
  return r;
}
const field = (key: string) => $<HTMLInputElement>(`[data-trace=${key}]`)!;
const type = (key: string, value: string) => {
  field(key).value = value;
  field(key).dispatchEvent(new Event("change", { bubbles: true }));
};
const place = () => $("#trace-dialog-backdrop .tp-apply-btn")!.click();
const stats = () => $("#trace-dialog-backdrop .tp-dialog-body")!.textContent!;
const outlines = (doc: CADDocument) =>
  shapes(doc).filter((e): e is PolylineEntity => e instanceof PolylineEntity);

describe("importing a picture", () => {
  it("asks first, and adds nothing if the answer is Cancel", async () => {
    const { doc, pushHistory, done } = await importPicture();
    expect($("#picture-use-backdrop")!.textContent).toContain("tools.png");
    [...document.querySelectorAll<HTMLButtonElement>("#picture-use-backdrop button")].at(-1)!.click();
    await done;
    expect(document.querySelector(".tp-backdrop")).toBeNull();
    expect(shapes(doc)).toEqual([]);
    expect(pushHistory).not.toHaveBeenCalled();
  });

  it("says carve on a router and engrave on a laser", async () => {
    await importPicture("mill");
    expect($("[data-use=tone]")!.textContent).toMatch(/Carve/);
    document.body.innerHTML = "";
    await importPicture("laser");
    expect($("[data-use=tone]")!.textContent).toMatch(/Engrave/);
    expect($("[data-use=tone]")!.textContent).not.toMatch(/Carve/);
  });

  it("still carves: the tone dialog, then the picture on the stock", async () => {
    const { doc, done } = await importPicture();
    $("[data-use=tone]")!.click();
    await done;
    $("#iad-backdrop .tp-apply-btn")!.click();
    expect(shapes(doc).map((e) => e instanceof RasterImageEntity)).toEqual([true]);
  });

  it("arrives with its toolpaths, before the cut that frees the part it is carved into", async () => {
    const { doc, pushHistory, done } = await importPicture();
    const part = doc.add(new RectEntity({ x: 150, y: 120 }, { x: 450, y: 380 }));
    doc.operations.push({
      id: "out",
      name: "Cutout",
      type: "profile",
      side: "outside",
      entityIds: [part.id],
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
    $("[data-use=tone]")!.click();
    await done;
    $("#iad-backdrop .tp-apply-btn")!.click();
    expect(doc.operations.map((o) => o.type)).toEqual(["relief-rough", "engrave", "profile"]);
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect($(".toast")!.textContent).toContain("Generate G-code");
  });

  it("does not ask on a tufting machine, whose pictures have their own command", async () => {
    await importPicture("tufting");
    expect($("#picture-use-backdrop")).toBeNull();
    expect($("#iad-backdrop")).not.toBeNull();
  });
});

describe("tracing an imported picture", () => {
  it("finds a dark tool on a light board without being told, and leaves only its outline", async () => {
    const { doc, pushHistory } = await traceIt();
    expect(stats()).toContain("1 closed loop");
    expect(stats()).not.toContain("own rectangle");
    place();
    expect(shapes(doc)).toHaveLength(1);
    const [o] = outlines(doc);
    expect(o.closed).toBe(true);
    expect(o.selected).toBe(true);
    expect(doc.operations).toEqual([]);
    expect(pushHistory).toHaveBeenCalledTimes(1);
    expect($(".toast")!.textContent).toContain("Pocket");
  });

  it("comes out at the width typed, still centred on the stock", async () => {
    const { doc } = await traceIt();
    type("width", "400");
    place();
    const b = outlines(doc)[0].bounds();
    // 80 x 30 px of a 200 px picture that is 400 mm wide, 60 px in from its left and top.
    expect(b.max.x - b.min.x).toBeCloseTo(160, 6);
    expect(b.max.y - b.min.y).toBeCloseTo(60, 6);
    expect(b.min.x).toBeCloseTo(100 + 120, 6);
    expect(b.max.y).toBeCloseTo(100 + 300 - 120, 6);
  });

  it("says how big the outlines are, all of them together", async () => {
    pixels = () => {
      const g = tool();
      for (let y = 120; y < 140; y++) for (let x = 20; x < 40; x++) g[y * PX.w + x] = 40;
      return g;
    };
    await traceIt();
    type("width", "400");
    expect(stats()).toContain("2 closed loops");
    // px 20..140 across and 60..140 down, at 2 mm a pixel.
    expect(stats()).toContain("240.0 × 160.0 mm");
  });

  it("adds the clearance all round, at the size typed", async () => {
    const { doc } = await traceIt();
    type("width", "400");
    type("clearance", "1");
    place();
    const b = outlines(doc)[0].bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(162, 1);
    expect(b.max.y - b.min.y).toBeCloseTo(62, 1);
  });

  it("uses a number still being typed when Enter places the outlines", async () => {
    const { doc } = await traceIt();
    field("width").value = "400";
    field("width").focus();
    field("width").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect($("#trace-dialog-backdrop")).toBeNull();
    const b = outlines(doc)[0].bounds();
    expect(b.max.x - b.min.x).toBeCloseTo(160, 6);
  });

  it("keeps the last good number when what is typed is no size", async () => {
    await traceIt();
    const before = field("width").value;
    for (const bad of ["", "abc", "0", "-5"]) {
      type("width", bad);
      expect(field("width").value, `width "${bad}"`).toBe(before);
    }
    type("clearance", "-1");
    expect(Number(field("clearance").value)).toBe(0);
  });

  it("traces a light subject when the box is cleared", async () => {
    await traceIt();
    const box = [...document.querySelectorAll<HTMLLabelElement>("#trace-dialog-backdrop label")].find(
      (l) => /darker than the background/.test(l.textContent!),
    )!.querySelector("input")!;
    expect(box.checked).toBe(true);
    box.click();
    expect(stats()).toContain("own rectangle");
  });
});
