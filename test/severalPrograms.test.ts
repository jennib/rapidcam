// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defaultFlipSettings } from "../src/cam/flip";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { getPostFor, setHasToolChanger, setPostFor } from "../src/core/prefs";
import { setLocaleSetting, t } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * A job that is several programs (two sides, the two boards of an inlay) goes out
 * through ONE window with a tab for each: nothing in it can be missed because it
 * was on another tab, and what has to be done between the programs is said.
 */

const seen = vi.hoisted(() => ({ zipped: [] as { name: string; data: string }[], confirms: 0 }));
vi.mock("../src/ui/busy", () => ({ busyOn() {}, busyOff() {}, nextPaint: async () => {} }));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/toast", () => ({ toast() {} }));
vi.mock("../src/ui/sharePrompt", () => ({ maybeShowSharePrompt() {} }));
vi.mock("../src/ui/modal", async (original) => ({
  ...(await original<typeof import("../src/ui/modal")>()),
  confirmDialog: async () => {
    seen.confirms++;
    return true;
  },
}));
vi.mock("../src/io/zip", () => ({
  zipStore: (files: { name: string; data: string }[]) => {
    seen.zipped.push(...files);
    return new Uint8Array();
  },
}));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  const flip = await import("../src/cam/flip");
  return {
    generateFlipProgramsInWorker: async (doc: CADDocument, opts: object) =>
      flip.generateFlipPrograms(doc, opts),
    generateInlayProgramsInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) =>
      gcode.generateInlayPrograms(ops, doc, opts),
  };
});

const op = (id: string, over: Partial<CAMOperation>): CAMOperation =>
  ({
    ...DEFAULTS,
    id,
    name: id,
    type: "pocket",
    side: "inside",
    diameter: 6,
    stepdown: 3,
    depth: -3,
    safeZ: 5,
    ...over,
  }) as CAMOperation;

/** A 200 x 120 x 18 board with a pocket on each side, turned left to right on two pins. */
function twoSided(bottom: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.stockThickness = 18;
  const top = doc.add(new RectEntity({ x: 20, y: 40 }, { x: 60, y: 80 }));
  const under = doc.add(new RectEntity({ x: 140, y: 40 }, { x: 180, y: 80 }));
  doc.flip = defaultFlipSettings(doc);
  doc.operations = [
    op("Top pocket", { entityIds: [top.id] }),
    op("Bottom pocket", { entityIds: [under.id], face: "bottom", ...bottom }),
  ];
  return doc;
}

function inlay(width: number) {
  const doc = new CADDocument({ width, height: width });
  doc.stockThickness = 18;
  const c = width / 2;
  const shape = doc.add(new RectEntity({ x: c - 20, y: c - 20 }, { x: c + 20, y: c + 20 }));
  doc.operations = [
    op("Star inlay", { type: "inlay", entityIds: [shape.id], toolType: "v-bit", vAngle: 60 }),
  ];
  return doc;
}

async function open(doc: CADDocument) {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  const service = new CamExportService({ doc, getProjectName: () => "Tray" });
  const done = service.generate();
  await vi.waitFor(() => expect(document.querySelector(".export-panes")).not.toBeNull());
  // Shown after a frame, like the window itself.
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  return { done };
}
const tabs = () => [...document.querySelectorAll<HTMLButtonElement>(".export-tab")];
const panes = () => [...document.querySelectorAll<HTMLElement>(".export-pane")];
const onShow = () => panes().findIndex((p) => !p.classList.contains("export-pane--off"));
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".tp-dialog-footer button")].find(
    (b) => b.textContent === text,
  )!;
const pages = () => {
  const html = document.querySelector<HTMLIFrameElement>(".setup-sheet-frame")!.srcdoc;
  return html.split("<section>").slice(1);
};

beforeEach(() => {
  recordDisclaimerAccepted();
  setPostFor("mill", "grbl");
  setHasToolChanger(true);
  seen.zipped.length = 0;
  seen.confirms = 0;
});
afterEach(() => {
  setLocaleSetting("en");
  document.body.replaceChildren();
});

describe("two sides", () => {
  test("one window, a tab for each side, and one Export for both", async () => {
    const { done } = await open(twoSided());
    expect(document.querySelectorAll(".tp-dialog")).toHaveLength(1);
    expect(tabs().map((b) => b.textContent!.split(" · ")[0])).toEqual([
      "Side A (top)",
      "Side B (bottom)",
    ]);
    expect(document.querySelector(".export-total")!.textContent).toMatch(/^2 programs, .*two-sided.*\.zip$/);
    expect(seen.zipped).toEqual([]);
    button("Export").click();
    await done;
    expect(seen.zipped.map((f) => /side[AB]/.exec(f.name)?.[0])).toEqual(["sideA", "sideB"]);
    expect(seen.confirms, "no chain of boxes besides the window").toBe(0);
  });

  test("each side says what to do before it, and lists only its own toolpaths", async () => {
    await open(twoSided());
    const [a, b] = panes().map((p) => p.querySelector(".export-setup")!.textContent!);
    expect(a).toContain("Cut it first");
    expect(a).toContain("2 pin holes");
    // The holes go through and on: 18 mm of board and the pins' 4 mm.
    expect(a).toContain("22 mm deep, 4 mm into the board underneath");
    expect(a).toContain("Top pocket");
    expect(a).not.toContain("Bottom pocket");
    expect(b).toContain("from left to right");
    expect(b).toContain("on the pins");
    expect(b).toContain("Set Z zero again");
    expect(b).toContain("Bottom pocket");
    expect(b).not.toContain("Top pocket");
  });

  test("turned front to back, without pins, zeroed on the bed: it says so", async () => {
    const doc = twoSided();
    doc.flip = { ...doc.flip!, axis: "v", registration: "none" };
    doc.origin = { ...doc.origin, z: "bed" };
    await open(doc);
    const [a, b] = panes().map((p) => p.querySelector(".export-setup")!.textContent!);
    expect(a).not.toContain("pin holes");
    expect(b).toContain("from front to back");
    expect(b).toContain("there are no pins");
    expect(b).toContain("Leave zero where it is, Z too");
    expect(b).not.toContain("Set Z zero again");
  });

  test("a problem on the other side opens on that side, and marks its tab", async () => {
    // Its retract is inside the board, so it crosses the stock at full speed: side B only.
    await open(twoSided({ safeZ: -2 }));
    expect(onShow()).toBe(1);
    expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
    expect(tabs()[1].textContent).toMatch(/\d error/);
    expect(tabs()[0].textContent).not.toMatch(/error/);
    expect(button(t("preflight.exportAnyway"))).toBeDefined();
    tabs()[0].click();
    expect(onShow()).toBe(0);
    expect(button(t("preflight.exportAnyway")), "still said with the clean side on show").toBeDefined();
  });

  test("what is wrong with the job, not with one side, is said once", async () => {
    // Two bits under one number: a finding about the drawing, the same for both sides.
    const doc = twoSided({ diameter: 3 });
    doc.operations[1].toolNumber = doc.operations[0].toolNumber;
    await open(doc);
    const shared = document.querySelector(".export-shared")!;
    expect(shared.textContent).toContain("All programs: 1 error");
    expect(shared.querySelectorAll(".export-finding")).toHaveLength(1);
    expect(tabs().some((b) => /error/.test(b.textContent!))).toBe(false);
    expect(button(t("preflight.exportAnyway"))).toBeDefined();
    button("Print setup sheets").click();
    const text = shared.querySelector(".export-finding")!.textContent!.slice(-40, -2);
    for (const page of pages()) expect(page).toContain(text.replace(/"/g, "&#34;"));
  });

  test("advice about turning it over is in the window and on every page", async () => {
    const doc = twoSided();
    // One pin off the middle line: the board will not go back on the pins.
    doc.flip!.pins = [{ x: 30, y: 15 }];
    await open(doc);
    expect(document.querySelector(".export-cautions")!.textContent).toContain("not symmetric");
    button("Print setup sheets").click();
    for (const page of pages()) expect(page).toContain("not symmetric");
  });

  test("prints a page for each side, named, with its own file", async () => {
    await open(twoSided());
    button("Print setup sheets").click();
    expect(pages()).toHaveLength(2);
    expect(pages()[0]).toContain("<h1>Tray: Side A (top)</h1>");
    expect(pages()[0]).toMatch(/sideA[^<]*\.nc/);
    expect(pages()[1]).toContain("<h1>Tray: Side B (bottom)</h1>");
    expect(pages()[1]).toMatch(/sideB[^<]*\.nc/);
  });

  test("Cancel writes nothing", async () => {
    const { done } = await open(twoSided());
    button("Cancel").click();
    await done;
    expect(seen.zipped).toEqual([]);
  });

  test("another controller writes both sides again and shows them again", async () => {
    const { done } = await open(twoSided());
    const first = document.querySelector(".tp-dialog");
    const select = document.querySelector<HTMLSelectElement>("#export-controller")!;
    select.value = "linuxcnc";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      const now = document.querySelector(".export-panes")?.closest(".tp-dialog");
      expect(now).toBeTruthy();
      expect(now).not.toBe(first);
    });
    expect(getPostFor("mill")).toBe("linuxcnc");
    expect(seen.zipped).toEqual([]);
    (button("Export") ?? button(t("preflight.exportAnyway"))).click();
    await done;
    expect(seen.zipped).toHaveLength(2);
  });

  test("arrow keys go from tab to tab, and round", async () => {
    await open(twoSided());
    const key = (k: string) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    tabs()[0].focus();
    key("ArrowRight");
    expect([onShow(), document.activeElement]).toEqual([1, tabs()[1]]);
    key("ArrowRight");
    expect(onShow()).toBe(0);
    key("ArrowLeft");
    expect(onShow()).toBe(1);
  });

  test("every language has every word", async () => {
    for (const locale of ["de", "fr", "es", "ja", "zh-CN"] as const) {
      setLocaleSetting(locale);
      await open(twoSided());
      const text = document.querySelector(".tp-dialog")!.textContent!;
      expect(text, locale).not.toMatch(/setupSheet\.|exportPreview\.|\{\w+\}/);
      expect(text, locale).not.toContain("Side A");
      document.body.replaceChildren();
    }
  });
});

describe("an inlay", () => {
  test("a tab for the pocket's board and one for the plug's", async () => {
    const { done } = await open(inlay(200));
    expect(tabs().map((b) => b.textContent!.split(" · ")[0])).toEqual([
      "Pocket (board A)",
      "Plug (board B)",
    ]);
    const [a, b] = panes().map((p) => p.querySelector(".export-setup")!.textContent!);
    expect(a).toContain("the pocket is cut into this one");
    expect(b).toContain("second piece of stock");
    expect(b, "200 mm is big enough").not.toContain("needs a bigger board");
    (button("Export") ?? button(t("preflight.exportAnyway"))).click();
    await done;
    expect(seen.zipped).toHaveLength(2);
  });

  test("a stock too small for the plug is a warning on the plug's tab only", async () => {
    await open(inlay(46));
    const [a, b] = panes().map((p) => [...p.querySelectorAll(".export-setup-warn")].map((e) => e.textContent));
    expect(a.join()).not.toContain("bigger board");
    expect(b.join()).toContain("needs a bigger board");
  });
});
