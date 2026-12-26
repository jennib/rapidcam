// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { type GMoveEvent, parseProgram } from "../src/cam/gcodeMotion";
import { pinHoleEvents, registrationEvents } from "../src/cam/registration";
import { markKeepOut } from "../src/cam/stitchKeepOut";
import type { CAMOperation } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { CADDocument, resolveOrigin } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { openStitchDialog } from "../src/ui/stitchDialog";
import type { StitchPreview } from "../src/view/overlay";

/**
 * Stitch indexing with the end mill: a pin hole milled to the dowel's size, and
 * a gutter of extra waste around the blank for the holes to go in.
 */

const C = { x: 50, y: 40 };
const cuts = (ms: GMoveEvent[]) => ms.filter((m) => m.motion === 1 && m.hasX && m.hasY);

describe("a milled pin hole", () => {
  const ms = pinHoleEvents(C, 5, 6, 10, 4, 400, 150);
  const ring = cuts(ms).slice(0, -1); // the last cut steps back to the centre

  it("runs the tool centre on the circle that leaves a hole of the pin's size", () => {
    expect(ring.length).toBeGreaterThan(0);
    for (const m of ring) expect(Math.hypot(m.x - C.x, m.y - C.y)).toBeCloseTo((10 - 4) / 2);
  });

  it("reaches full depth, and never ramps more than half a tool per lap", () => {
    expect(Math.min(...ms.filter((m) => m.hasZ).map((m) => m.z))).toBeCloseTo(-6);
    const perLap = 48;
    for (let i = perLap; i < ring.length; i++)
      expect(ring[i - perLap].z - ring[i].z).toBeLessThanOrEqual(4 / 2 + 1e-9);
    // a clean-up lap at full depth
    for (const m of ring.slice(-perLap)) expect(m.z).toBeCloseTo(-6);
  });

  it("control: a pin no wider than the tool is a plain plunge at the centre", () => {
    const plunge = pinHoleEvents(C, 5, 6, 4, 4, 400, 150);
    expect(cuts(plunge)).toHaveLength(0);
    expect(plunge.some((m) => m.motion === 0 && m.x === C.x && m.y === C.y)).toBe(true);
  });

  it("is what the 'pins' registration mode emits", () => {
    const evs = registrationEvents([C], {
      mode: "pins",
      safeZ: 5,
      holeDepth: 6,
      pinDiameter: 10,
      toolDiameter: 4,
    });
    const ms2 = evs.filter((e): e is GMoveEvent => e.kind === "move");
    expect(ms2).toEqual(ms);
  });
});

describe("the keep-out for pins and gutters", () => {
  const empty = parseProgram("G0 Z5");

  it("a pin wider than a crosshair widens the clearance by its radius", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    expect(markKeepOut(doc, empty, { pinDiameter: 20 }).clearance).toBe(10 + 6 + 1);
    expect(markKeepOut(doc, empty, { pinDiameter: 4 }).clearance).toBe(5 + 6 + 1); // control
  });

  it("a gutter lets a mark sit past the blank's edge, by up to the gutter", () => {
    const doc = new CADDocument({ width: 300, height: 300 });
    const { ox, oy } = resolveOrigin(doc);
    const p = { x: -10 - ox, y: 150 - oy }; // 10 mm off the blank
    expect(markKeepOut(doc, empty).blocked(p)).toBe(true); // control: no gutter
    expect(markKeepOut(doc, empty, { gutter: 30 }).blocked(p)).toBe(false);
  });
});

// ── the dialog, end to end ──────────────────────────────────────────────────

const TOOL = 6;
const profile = (entityId: string): CAMOperation => ({
  id: "P",
  name: "P",
  type: "profile",
  entityIds: [entityId],
  toolType: "end-mill",
  side: "outside",
  toolNumber: 1,
  diameter: TOOL,
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 1.5,
  stepover: 0.4,
});

/** One panel that fills its blank: there is no waste for a mark without a gutter. */
function panelFillingTheBlank(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 100 });
  const r = new RectEntity({ x: 0, y: 0 }, { x: 200, y: 100 });
  doc.entities.push(r);
  doc.operations.push(profile(r.id));
  return doc;
}

let previews: (StitchPreview | null)[];
let downloads: { name: string; blob: Blob }[];
let doc: CADDocument;

function open(settings: Record<string, unknown>, zeroOnBed = false): void {
  localStorage.setItem(
    StorageKeys.stitchSettings,
    JSON.stringify({ tileW: 120, tileH: 200, output: "files", ...settings }),
  );
  doc = panelFillingTheBlank();
  if (zeroOnBed) doc.origin = { ...doc.origin, z: "bed" };
  openStitchDialog({
    gcode: generateGCode(doc.operations, doc),
    doc,
    baseName: "job",
    onPreview: (p) => previews.push(p),
  });
}
const marks = () => previews[previews.length - 1]?.features ?? [];

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  localStorage.setItem(StorageKeys.gcodeEmbedThumbnails, "0");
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

describe("Stitch dialog: pins and gutter", () => {
  it("control: a panel filling its blank gets no mark without a gutter", () => {
    open({ registration: "pins", pinDiameter: 10, pinDepth: 6, gutter: 0 });
    expect(marks()).toHaveLength(0);
  });

  it("a gutter gives the seam marks, all in the gutter, off the panel and its groove", () => {
    open({ registration: "pins", pinDiameter: 10, pinDepth: 6, gutter: 30 });
    const ms = marks();
    expect(ms.length).toBeGreaterThan(0);
    for (const m of ms) {
      const onPanelOrGroove = m.x > -TOOL && m.x < 200 + TOOL && m.y > -TOOL && m.y < 100 + TOOL;
      expect(onPanelOrGroove, `mark at ${m.x},${m.y}`).toBe(false);
      // inside the gutter: no further than 30 mm past the blank
      expect(m.y).toBeGreaterThanOrEqual(-30);
      expect(m.y).toBeLessThanOrEqual(130);
    }
  });

  it("cuts every pass with Z zero on the bed, not only the last one", async () => {
    const steps = async (zeroOnBed: boolean) => {
      downloads = [];
      open({ registration: "none" }, zeroOnBed);
      document.querySelector<HTMLButtonElement>("button.tp-apply-btn")?.click();
      await vi.waitFor(() => expect(downloads.length).toBeGreaterThan(1));
      const text = await downloads[0].blob.text();
      return new Set([...text.matchAll(/^G1 .*?Z(-?[\d.]+)/gm)].map((m) => m[1])).size;
    };
    const onTop = await steps(false);
    expect(onTop).toBeGreaterThan(1);
    expect(await steps(true)).toBe(onTop);
  });

  it("exports pin holes milled with the job's end mill, to the pin's size", async () => {
    open({ registration: "pins", pinDiameter: 10, pinDepth: 6, gutter: 30 });
    const exportBtn = [...document.querySelectorAll("button")].find((b) =>
      b.classList.contains("tp-apply-btn"),
    );
    exportBtn?.click();
    await vi.waitFor(() => expect(downloads.length).toBeGreaterThan(1));
    const texts = await Promise.all(downloads.map((d) => d.blob.text()));
    const text = texts.find((t) => t.includes("Stitch registration")) ?? texts[0];
    expect(text).toMatch(/Stitch registration \(pins\)/);
    // The ring: tool centre (10 − 6)/2 = 2 mm from the hole's centre.
    const prog = parseProgram(text.slice(text.indexOf("Stitch registration")));
    const ring = prog.events.filter(
      (e): e is GMoveEvent => e.kind === "move" && e.motion === 1 && e.hasX && e.hasY && e.hasZ,
    );
    expect(ring.length).toBeGreaterThan(48);
    const zs = ring.map((m) => m.z);
    expect(Math.min(...zs)).toBeCloseTo(-6);
  });

  it("shows the pin fields only for pins, and the gutter for any marks", () => {
    open({ registration: "holes" });
    const visible = (label: string) =>
      [...document.querySelectorAll<HTMLLabelElement>("label")].find((l) =>
        l.textContent?.includes(label),
      )?.style.display !== "none";
    expect(visible("Pin diameter")).toBe(false);
    expect(visible("Gutter")).toBe(true);
    const sel = document.querySelector("select") as HTMLSelectElement;
    sel.value = "pins";
    sel.dispatchEvent(new Event("input"));
    expect(visible("Pin diameter")).toBe(true);
  });
});
