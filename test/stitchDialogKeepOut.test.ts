// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram, type GMoveEvent } from "../src/cam/gcodeMotion";
import type { CAMOperation } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument, resolveOrigin } from "../src/model/document";
import { type Bounds, RectEntity } from "../src/model/entities";
import { openStitchDialog } from "../src/ui/stitchDialog";
import type { StitchPreview } from "../src/view/overlay";

/**
 * Stitch must not drill or score its registration marks into the finished part.
 *
 * The dialog planned the tile grid with no keep-out at all, so the two marks per
 * seam (12 mm in from each end) landed wherever the seam crossed: on a panel's
 * face, a pocket floor, the groove of the outline. The convention is Vectric's
 * feed-through tiling one: marks go in the WASTE. Two parts with a gap between
 * them, on an 80 mm bed: the first seam falls in the gap and keeps its marks;
 * every other seam crosses a part and has no waste to put one in.
 */

const TOOL = 6;
const op = (id: string, entityId: string): CAMOperation => ({
  id,
  name: id,
  type: "profile",
  entityIds: [entityId],
  toolType: "end-mill",
  side: "outside",
  toolNumber: 1,
  diameter: TOOL,
  feedrate: 1000,
  plungeRate: 300, // not 150, the marks' plunge, so the two can't be confused below
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 1.5,
  stepover: 0.4,
});

const partA: Bounds = { min: { x: 20, y: 20 }, max: { x: 80, y: 120 } };
const partB: Bounds = { min: { x: 140, y: 20 }, max: { x: 200, y: 120 } };

function twoParts(): CADDocument {
  const doc = new CADDocument({ width: 400, height: 400 });
  const a = new RectEntity(partA.min, partA.max);
  const b = new RectEntity(partB.min, partB.max);
  doc.entities.push(a, b);
  doc.operations.push(op("A", a.id), op("B", b.id));
  return doc;
}

/** The part plus the groove its outside profile cuts around it. */
const withGroove = (r: Bounds): Bounds => ({
  min: { x: r.min.x - TOOL, y: r.min.y - TOOL },
  max: { x: r.max.x + TOOL, y: r.max.y + TOOL },
});
const inside = (p: Vec2, r: Bounds) =>
  p.x > r.min.x && p.x < r.max.x && p.y > r.min.y && p.y < r.max.y;

let previews: (StitchPreview | null)[];
let doc: CADDocument;
let downloads: { name: string; blob: Blob }[];

function open(registration = "holes"): void {
  localStorage.setItem(
    StorageKeys.stitchSettings,
    JSON.stringify({ tileW: 80, tileH: 80, registration, output: "files" }),
  );
  doc = twoParts();
  openStitchDialog({
    gcode: generateGCode(doc.operations, doc),
    doc,
    baseName: "job",
    onPreview: (p) => previews.push(p),
  });
}

const lastPreview = (): StitchPreview => {
  const p = previews[previews.length - 1];
  if (!p) throw new Error("no preview");
  return p;
};
const dialogText = () => document.querySelector(".tp-dialog-body")?.textContent ?? "";

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  localStorage.setItem(StorageKeys.gcodeEmbedThumbnails, "0"); // no WebGL thumbnail render here
  previews = [];
  downloads = [];
  let lastBlob: Blob | null = null;
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
    lastBlob = b as Blob;
    return "blob:test";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (lastBlob) downloads.push({ name: this.download, blob: lastBlob });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("Stitch registration marks", () => {
  it("never land in a part or in the groove cut around it", () => {
    open();
    const marks = lastPreview().features;
    for (const m of marks) {
      for (const part of [partA, partB]) {
        expect(inside(m, withGroove(part)), `mark at ${m.x},${m.y}`).toBe(false);
      }
    }
  });

  it("control: a seam through the waste between the parts keeps two marks", () => {
    open();
    // Cut bounds start at x = 17 (outline 20, minus the tool radius), so the
    // first vertical seam is x = 97: in the 60 mm of waste between A and B.
    // Its lower half (y 17…97) is long enough for two marks.
    const inGap = lastPreview().features.filter((m) => Math.abs(m.x - 97) < 1e-6 && m.y < 97);
    expect(inGap).toHaveLength(2);
  });

  it("the dialog says which seams have no mark, instead of exporting without alignment", () => {
    open();
    expect(dialogText()).toMatch(/no spot for a mark/);
  });

  it("control: says nothing about marks when no registration is asked for", () => {
    open("none");
    expect(dialogText()).not.toMatch(/no spot for a mark/);
  });

  it("export cuts exactly the marks the preview shows", async () => {
    open();
    const preview = lastPreview();
    const { ox, oy } = resolveOrigin(doc);
    const cols = new Set(preview.tiles.map((t) => t.min.x)).size;

    const exportBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Export tiles",
    );
    exportBtn?.click();
    await vi.waitFor(() => expect(downloads.length).toBeGreaterThan(0));

    let compared = 0;
    for (const d of downloads) {
      const m = /_c(\d+)_r(\d+)\.nc$/.exec(d.name);
      if (!m) throw new Error(`unexpected file ${d.name}`);
      const rect = preview.tiles[(Number(m[2]) - 1) * cols + (Number(m[1]) - 1)];
      const origin = { x: rect.min.x - ox, y: rect.min.y - oy }; // tile's work-coord corner

      // A mark is a rapid over X Y, then a Z-only plunge at the marks' 150 mm/min.
      const ev = parseProgram(await d.blob.text()).events.filter(
        (e): e is GMoveEvent => e.kind === "move",
      );
      const cut: string[] = [];
      for (let i = 1; i < ev.length; i++) {
        const plunge = ev[i];
        if (plunge.motion === 1 && !plunge.hasX && !plunge.hasY && plunge.f === 150) {
          cut.push(`${ev[i - 1].x.toFixed(3)},${ev[i - 1].y.toFixed(3)}`);
        }
      }
      const shown = preview.features
        .filter(
          (f) =>
            f.x >= rect.min.x - 1e-6 &&
            f.x <= rect.max.x + 1e-6 &&
            f.y >= rect.min.y - 1e-6 &&
            f.y <= rect.max.y + 1e-6,
        )
        .map((f) => `${(f.x - ox - origin.x).toFixed(3)},${(f.y - oy - origin.y).toFixed(3)}`);
      expect(cut.sort(), d.name).toEqual(shown.sort());
      compared += cut.length;
    }
    expect(compared).toBeGreaterThan(0); // the comparison saw real marks, not two empty lists
  });
});

function openPanel(panel: Bounds, tileW: number, tileH: number, stock = 600): void {
  localStorage.setItem(
    StorageKeys.stitchSettings,
    JSON.stringify({ tileW, tileH, registration: "holes", output: "files" }),
  );
  const d = new CADDocument({ width: stock, height: stock });
  const r = new RectEntity(panel.min, panel.max);
  d.entities.push(r);
  d.operations.push(op("P", r.id));
  openStitchDialog({
    gcode: generateGCode(d.operations, d),
    doc: d,
    baseName: "panel",
    onPreview: (p) => previews.push(p),
  });
}

describe("the waste margin the warning suggests", () => {
  it("is enough: a panel longer than the bed gets marks on every seam, all outside it", () => {
    const panel: Bounds = { min: { x: 100, y: 100 }, max: { x: 300, y: 150 } };
    openPanel(panel, 80, 200); // one row: every seam runs right across the panel

    // No margin: a seam across one panel has no waste, and the dialog says so.
    expect(lastPreview().features).toEqual([]);
    const said = /about (\d+) mm gives every seam a mark/.exec(dialogText());
    expect(said, dialogText()).not.toBeNull();

    // Take the advice.
    const marginIn = [...document.querySelectorAll<HTMLInputElement>("input")].find((i) =>
      i.closest("label")?.textContent?.includes("Waste margin"),
    );
    if (!marginIn) throw new Error("no margin field");
    marginIn.value = String(said?.[1]);
    marginIn.dispatchEvent(new Event("input"));

    expect(dialogText()).not.toMatch(/no spot for a mark/);
    const marks = lastPreview().features;
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks)
      expect(inside(m, withGroove(panel)), `mark at ${m.x},${m.y}`).toBe(false);
  });

  it("is not promised past the edge of the stock: a hole in the air lines nothing up", () => {
    // The same panel 20 mm from the bottom and top of a 90 mm-tall blank.
    openPanel({ min: { x: 100, y: 20 }, max: { x: 300, y: 70 } }, 80, 200, 90);
    expect(dialogText()).toMatch(/no spot for a mark/);
    expect(dialogText()).not.toMatch(/waste margin of about/);
  });

  it("is not promised where it cannot help: a seam between two inner corners over the part", () => {
    // 4 × 4 tiles over one panel: the inner seams start and end over the part.
    openPanel({ min: { x: 20, y: 20 }, max: { x: 320, y: 320 } }, 80, 80);
    expect(dialogText()).toMatch(/no spot for a mark/);
    expect(dialogText()).not.toMatch(/gives every seam a mark/);
  });
});
