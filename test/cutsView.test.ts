// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFlipSettings } from "../src/cam/flip";
import type { CAMOperation } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { setLocaleSetting } from "../src/i18n";
import { applyFile, type RcamFile, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { barOf, cutNothing, cutsJobs, CutsView, parseCutsPrefs } from "../src/ui/cutsView";
import { drawingOver } from "../src/view/renderer";
import { Viewport } from "../src/view/viewport";

/**
 * The Show cuts slider: whose setting it is, when the app may move it, and what it leaves
 * of the drawing. Drawing the material itself takes a graphics card: e2e/cuts-*.e2e.ts.
 */

vi.mock("../src/cam/cutsLayer", async (original) => ({
  ...(await original<typeof import("../src/cam/cutsLayer")>()),
  CutsLayer: {
    create: () => ({
      canvas: document.createElement("canvas"),
      ready: true,
      only: null,
      bar: null,
      banana: null,
      amount: 1,
      draw() {},
      setSheet() {},
      patch() {},
      setTool() {},
      trim() {},
    }),
  },
}));
vi.mock("../src/cam/rasterWorkerClient", async () => {
  const { rasterizeStock } = await import("../src/cam/stockRasterizer");
  return {
    rasterizeStockInWorker: async (doc: CADDocument, ops: CAMOperation[]) =>
      rasterizeStock(ops, doc),
    recordCutsInWorker: async (doc: CADDocument, ops: CAMOperation[]) => {
      const specs: never[] = [];
      return { hm: rasterizeStock(ops, doc, specs), specs };
    },
  };
});

const op = (over: Partial<CAMOperation>): CAMOperation => ({
  id: "x",
  name: "Outline",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 6,
  feedrate: 900,
  plungeRate: 250,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -4,
  stepdown: 2,
  stepover: 0.4,
  ...over,
});

function plate(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 60 });
  doc.stockThickness = 10;
  const part = doc.add(new RectEntity({ x: 20, y: 15 }, { x: 80, y: 45 }, "part"));
  doc.operations.push(op({ id: "one", entityIds: [part.id] }));
  doc.operations.push(op({ id: "two", name: "Inside", side: "inside", entityIds: [part.id] }));
  return doc;
}

const views: CutsView[] = [];
/** The control over a document that is open, with what the page around it is told. */
function open(doc = plate()) {
  document.body.innerHTML = "<div id='main'><div id='host'></div></div>";
  const host = document.getElementById("host")!;
  const view = new Viewport();
  view.setSize(800, 600);
  const saved = vi.fn();
  const cuts = new CutsView({
    doc,
    view,
    canvas: document.createElement("canvas"),
    host,
    requestRender() {},
    comparing: () => false,
    settingChanged: saved,
  });
  views.push(cuts);
  cuts.forget(); // as opening any design does
  vi.advanceTimersByTime(1);
  const slider = document.querySelector<HTMLInputElement>(".cuts-field input")!;
  const set = (n: number, letGo = true) => {
    slider.value = String(n);
    slider.dispatchEvent(new Event("input"));
    if (letGo) slider.dispatchEvent(new Event("change"));
  };
  return { doc, view, cuts, saved, set, at: () => Number(slider.value) };
}
/** Until the cuts have been worked out, and can be shown. */
const drawn = (cuts: CutsView) =>
  vi.waitFor(() => {
    if (!cuts.paint("select").under) throw new Error("not yet");
  });
/** Press Simulate, and wait until it plays. */
async function simulate(cuts: CutsView) {
  cuts.togglePlay();
  await vi.waitFor(() => {
    if (document.querySelector<HTMLElement>(".cuts-player")!.hidden) throw new Error("not yet");
  });
}

beforeEach(() => {
  setLocaleSetting("en");
  localStorage.clear();
  vi.useFakeTimers();
  // The view is where it is going at once: how it gets there is not what this is about.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  // happy-dom has no such constructor.
  vi.stubGlobal("Option", function (text: string, value: string) {
    return Object.assign(document.createElement("option"), { textContent: text, value });
  });
});
afterEach(() => {
  for (const v of views.splice(0)) v.forget();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the Show cuts slider", () => {
  it("starts at 0, and is the drawing's own once it is set", () => {
    const { doc, set, at, saved } = open();
    expect(at()).toBe(0);
    set(40, false);
    expect(doc.cutsView).toEqual({ show: 0.4 });
    expect(saved).not.toHaveBeenCalled(); // not for every step of a drag
    set(45);
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("opens a design where it was left in that design", () => {
    const doc = plate();
    doc.cutsView = { show: 0.35 };
    expect(open(doc).at()).toBe(35);
  });

  it("comes back from 0 to the last amount that was easy to see, not to the end of the drag", () => {
    const { set, at, cuts } = open();
    set(80);
    for (const n of [50, 20, 3, 1]) set(n, false);
    set(0);
    cuts.toggle();
    expect(at()).toBe(80);
    cuts.toggle();
    expect(at()).toBe(0);
  });

  it("gives the drawing room: all of it to 70%, none at the end", () => {
    expect([0, 0.25, 0.7].map(drawingOver)).toEqual([1, 1, 1]);
    expect(drawingOver(0.85)).toBeCloseTo(0.5, 6);
    expect(drawingOver(1)).toBe(0);
  });
});

describe("the banana for scale", () => {
  const button = () => document.querySelector<HTMLButtonElement>(".cuts-banana")!;
  const pressed = () => button().getAttribute("aria-pressed");

  it("lies in the drawing with the slider at 0, and is taken away by a second press", () => {
    const { cuts, at } = open();
    expect(pressed()).toBe("false");
    expect(cuts.paint("select").under).toBeNull(); // control: nothing is under the drawing
    button().click();
    expect(pressed()).toBe("true");
    expect(at()).toBe(0);
    expect(cuts.turned).toBe(false); // the view moves when the user moves it
    expect(cuts.paint("select").under).toMatchObject({ amount: 0, drawing: 1 });
    expect(cuts.paint("select").under?.banana?.length).toBeGreaterThan(20);
    button().click();
    expect(pressed()).toBe("false");
    expect(cuts.paint("select").under).toBeNull();
  });

  it("stays when the view is turned and comes back", () => {
    const { cuts } = open();
    button().click();
    cuts.toggleTurn();
    expect(pressed()).toBe("true");
    cuts.toTop();
    expect(cuts.shown).toBe(false); // control: the material has gone again
    expect(pressed()).toBe("true");
    expect(cuts.paint("select").under?.banana).toBeDefined();
  });

  it("is where it is moved to, from straight above, at an angle and turned over", () => {
    const doc = plate();
    doc.flip = defaultFlipSettings(doc);
    doc.operations[1].face = "bottom";
    const { cuts, view } = open(doc);
    button().click();
    const sides = document.querySelectorAll<HTMLButtonElement>(".cuts-sides button");
    for (const look of [
      () => {},
      () => cuts.toggleTurn(),
      () => sides[1].click(),
    ]) {
      look();
      const spots = cuts.paint("select").under!.banana!;
      const spot = spots[spots.length >> 1]; // its thickest part
      expect(cuts.bananaAt(spot)).toBe(true);
      // As a drag does it: by what the pointer went over on the drawing.
      const to = { x: spot.x + 150, y: spot.y - 90 };
      const [a, b] = [spot, to].map((p) => view.screenToWorld(view.screenToPlane(p)));
      cuts.moveBanana(b.x - a.x, b.y - a.y);
      const now = cuts.paint("select").under!.banana![spots.length >> 1];
      expect(now.x).toBeCloseTo(to.x, 6);
      expect(now.y).toBeCloseTo(to.y, 6);
      expect(cuts.bananaAt(to)).toBe(true);
      cuts.moveBanana(a.x - b.x, a.y - b.y);
    }
    expect(view.over).not.toBeNull(); // control: it was turned over
  });

  it("is not there to take hold of when it is taken away, or on a bar", () => {
    const { cuts, doc } = open();
    button().click();
    const [spot] = cuts.paint("select").under!.banana!.slice(20);
    expect(cuts.bananaAt(spot)).toBe(true);
    button().click();
    expect(cuts.bananaAt(spot)).toBe(false);
    button().click();
    expect(cuts.bananaAt(spot)).toBe(true);
    doc.machineKind = "mill-rotary";
    doc.emitChange();
    expect(cuts.bananaAt(spot)).toBe(false);
    expect(cuts.paint("select").under?.banana).toBeUndefined();
  });

  it("is not in the design, and does not go along to the next one", () => {
    const { doc, cuts, saved } = open();
    const file = () => JSON.stringify(serializeDoc(doc, "", { embedImages: false }));
    const before = file();
    button().click();
    expect(pressed()).toBe("true");
    expect(file()).toBe(before);
    expect(saved).not.toHaveBeenCalled();
    cuts.forget();
    cuts.refresh();
    expect(pressed()).toBe("false");
  });
});

describe("drawing with the slider up", () => {
  it("brings it down to 25% when a drawing tool is picked, and leaves it until it is moved", async () => {
    const { set, at, cuts, doc } = open();
    set(100);
    await drawn(cuts);
    expect(cuts.paint("select").under).toEqual({ amount: 1, drawing: 0 }); // the case: no lines
    cuts.toolPicked("circle");
    expect(at()).toBe(25);
    cuts.toolPicked("select");
    expect(at()).toBe(25);
    expect(cuts.paint("select").under).toEqual({ amount: 0.25, drawing: 1 });
    expect(doc.cutsView).toEqual({ show: 1 }); // what the user set is not touched
    set(90);
    expect(at()).toBe(90);
  });

  it("does not bring it up, and not for tools that only look", () => {
    const { set, at, cuts } = open();
    set(10);
    cuts.toolPicked("line");
    expect(at()).toBe(10);
    set(100);
    cuts.toolPicked("measure");
    cuts.toolPicked("select");
    expect(at()).toBe(100);
  });

  it("does the same for a shape that arrives without a tool: pasted, inserted, imported", () => {
    const { set, at, doc } = open();
    set(100);
    doc.entities[1].translate({ x: 1, y: 0 });
    doc.emitChange();
    expect(at()).toBe(100); // moving one is no reason
    doc.add(new CircleEntity({ x: 50, y: 30 }, 5));
    doc.emitChange();
    expect(at()).toBe(25);
  });

  it("is not set off by opening another design with more in it", () => {
    const { doc, cuts, at } = open();
    const other = plate();
    for (let i = 0; i < 5; i++) other.add(new CircleEntity({ x: 10 * i, y: 5 }, 2));
    other.cutsView = { show: 1 };
    cuts.forget();
    applyFile(doc, serializeDoc(other, "other"));
    doc.emitChange();
    vi.advanceTimersByTime(1);
    doc.emitChange();
    expect(at()).toBe(100);
  });
});

describe("turning the view", () => {
  it("brings the material in when it is too faint to see depth by, and puts it back after", () => {
    const { at, cuts } = open();
    cuts.toggleTurn();
    expect(cuts.turned).toBe(true);
    expect(at()).toBe(60);
    cuts.toggleTurn();
    expect(cuts.turned).toBe(false);
    expect(at()).toBe(0);
  });

  it("never so far that it hides what was just drawn", async () => {
    const { set, at, cuts } = open();
    set(100);
    await drawn(cuts);
    cuts.toolPicked("circle");
    cuts.toolPicked("select");
    cuts.toggleTurn();
    expect(at()).toBe(70);
    expect(cuts.paint("select").under?.drawing).toBe(1);
  });

  it("goes back to the top view for a drawing tool, unless that is switched off", () => {
    const { cuts } = open();
    cuts.toggleTurn();
    cuts.toolPicked("line");
    expect(cuts.turned).toBe(false);
    cuts.toggleAutoTop();
    cuts.toggleTurn();
    cuts.toolPicked("line");
    expect(cuts.turned).toBe(true);
  });
});

describe("Simulate", () => {
  it("shows the material at 100% whatever the slider is at, and gives that back after", async () => {
    const { set, at, cuts } = open();
    set(15);
    await simulate(cuts);
    expect(at()).toBe(100);
    cuts.togglePlay();
    expect(at()).toBe(15);
  });

  it("has a setting of its own, kept in the design", async () => {
    const { set, at, cuts, doc } = open();
    set(15);
    await simulate(cuts);
    set(75);
    expect(doc.cutsView).toEqual({ show: 0.15, simulate: 0.75 });
    cuts.togglePlay();
    expect(at()).toBe(15);
    await simulate(cuts);
    expect(at()).toBe(75);
  });

  it("never starts too faint to follow", async () => {
    const doc = plate();
    doc.cutsView = { simulate: 0.05 };
    const { at, cuts, set } = open(doc);
    await simulate(cuts);
    expect(at()).toBe(100);
    set(20); // while it plays the user may have it as faint as they like
    expect(at()).toBe(20);
    expect(doc.cutsView).toEqual({ simulate: 0.05 }); // but that is not one to start with
  });

  it("does not write to the toolpath list while it is dropped down", async () => {
    // Sixty writes a second into an open list left Firefox no time to take the choice.
    vi.stubGlobal("CSS", { supports: () => false });
    const { cuts } = open();
    await simulate(cuts);
    const list = document.querySelector<HTMLSelectElement>(".cuts-pick")!;
    expect(list.options.length).toBe(2);
    let writes = 0;
    const own = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!;
    Object.defineProperty(list, "value", {
      get: () => own.get!.call(list),
      set: (v) => {
        writes++;
        own.set!.call(list, v);
      },
    });
    const line = document.querySelector<HTMLInputElement>(".cuts-line")!;
    const goTo = (n: number) => {
      line.value = String(n);
      line.dispatchEvent(new Event("input"));
    };
    list.focus();
    expect(document.activeElement).toBe(list); // control
    goTo(990);
    expect(writes).toBe(0);
    list.blur();
    goTo(995);
    expect(writes).toBe(1);
  });
});

describe("what is remembered in this browser", () => {
  it("reads anything damaged as the default", () => {
    const fresh = { amount: 0, last: 0.6, autoTop: true };
    for (const raw of [null, "", "{", "3", "null", '{"amount":7,"last":"x"}', '{"amount":-1}'])
      expect(parseCutsPrefs(raw), String(raw)).toEqual(fresh);
    const kept = { amount: 0.3, last: 0.8, autoTop: false };
    expect(parseCutsPrefs(JSON.stringify(kept))).toEqual(kept);
    expect(parseCutsPrefs('{"last":0.01}').last).toBe(0.6); // too faint to come back to
  });

  it("starts a new project the way the last one was looked at, and writes that in it", () => {
    localStorage.setItem(StorageKeys.cutsView, '{"amount":0.4,"last":0.7,"autoTop":true}');
    const { doc, cuts } = open();
    cuts.startProject();
    expect(doc.cutsView).toEqual({ show: 0.4 });
  });
});

describe("the setting in the file", () => {
  const reopened = (cutsView: unknown): CADDocument => {
    const file = { ...serializeDoc(plate(), "x"), cutsView } as RcamFile;
    const doc = new CADDocument({ width: 10, height: 10 });
    doc.cutsView = { show: 0.99 }; // the last design's must not stay
    applyFile(doc, JSON.parse(JSON.stringify(file)));
    return doc;
  };

  it("is saved and read back, and left out when it was never set", () => {
    const doc = plate();
    expect(serializeDoc(doc, "x")).not.toHaveProperty("cutsView");
    doc.cutsView = { show: 0.4, simulate: 0.8 };
    expect(reopened(serializeDoc(doc, "x").cutsView).cutsView).toEqual({ show: 0.4, simulate: 0.8 });
  });

  it.each([undefined, null, 3, "a", [], {}, { show: 2 }, { show: "1" }, { simulate: -0.1 }])(
    "reads %j as never set",
    (damaged) => {
      expect(reopened(damaged).cutsView).toBeNull();
    },
  );

  it("is not undone with the drawing", () => {
    const doc = plate();
    const before = doc.snapshot();
    doc.cutsView = { show: 0.5 };
    doc.restore(before);
    expect(doc.cutsView).toEqual({ show: 0.5 });
  });
});

describe("what is worked out", () => {
  it("both sides of a two-sided job, the same each time it is asked", () => {
    // Side A's pins had new ids every time, so each look was a different job and stopped
    // the simulation of the one before.
    const doc = plate();
    doc.flip = defaultFlipSettings(doc);
    doc.operations[1].face = "bottom";
    const jobs = () => cutsJobs(doc).map((j) => serializeDoc(j.doc, ""));
    expect(jobs()).toHaveLength(2);
    expect(jobs()[0].operations?.length).toBeGreaterThan(1); // control: the pins are in it
    expect(jobs()).toEqual(jobs());
  });

  it("a bar as thick as the drawing is long round it", () => {
    const doc = plate();
    expect(barOf(doc)).toBeNull();
    doc.machineKind = "mill-rotary";
    const bar = barOf(doc)!;
    const round = bar.wraps === "x" ? 100 : 60;
    expect(bar.radius * 2 * Math.PI).toBeCloseTo(round, 6);
  });

  it("names a toolpath that cuts nothing on any sheet, once", () => {
    const [a, b] = [op({ id: "a" }), op({ id: "b" })];
    const sheets = [
      { ops: [a, b], silent: ["a", "b"] },
      { ops: [a, b], silent: ["b"] },
    ];
    expect(cutNothing(sheets)).toEqual([b]);
    expect(cutNothing([{ ops: [a], silent: [] }])).toEqual([]);
  });
});
