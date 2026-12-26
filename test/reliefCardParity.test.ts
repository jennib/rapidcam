// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import type { CamBar } from "../src/ui/camBar";
import { CamExportService } from "../src/ui/camBar/camExportService";
import { mountCamBar } from "./support/camBar";

/**
 * The relief card is a toolpath card like any other.
 *
 * It was the odd one out, and each difference cost a capability rather than
 * just looking different:
 *
 * - **No select checkbox**, so a relief job could not join a combined export at
 *   all — the one control that puts several toolpaths in one file simply had no
 *   way to name it.
 * - **No export button**, so it could not be written to a file from the list
 *   either. Between the two, a relief was unexportable except as the whole job.
 * - **No colour swatch**, so it was the only toolpath whose colour you had to
 *   find by clicking it and looking at the drawing.
 * - **Three different action sets across three rows** — group: edit + bin,
 *   Roughing: edit + bin, Finishing: edit only. The missing bin read as a rule
 *   about reliefs ("the finish cannot be deleted alone") and was an omission:
 *   deleting the finish leaves a roughing operation, which is a legitimate job
 *   the list already knows how to draw.
 *
 * A relief is TWO operations, so the checkbox and the export button take both.
 * A program with only the finishing pass cuts full depth into stock nothing has
 * cleared.
 *
 * What is not here: the tool label's width. happy-dom has no layout engine, so
 * "T…" cannot be seen from a unit test — `e2e/relief-card.e2e.ts` measures it.
 */

function roughOp(entityIds: string[]): CAMOperation {
  return {
    id: "rr",
    name: "Relief Rough",
    type: "relief-rough",
    entityIds,
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 8,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10,
    stepdown: 2,
    stepover: 0.4,
    finishAllowance: 0.5,
  } as CAMOperation;
}

function finishOp(entityIds: string[]): CAMOperation {
  return {
    id: "ff",
    name: "Relief",
    type: "engrave",
    entityIds,
    side: "outside",
    toolType: "ball-nose",
    toolNumber: 2,
    diameter: 3,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10,
    stepdown: 1,
    stepover: 0.4,
    rasterLineInterval: 0.3,
    rasterDotPitch: 0.3,
  } as CAMOperation;
}

let imgCounter = 0;
function reliefDoc(): CADDocument {
  const id = `relief-parity-${imgCounter++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: 8,
    height: 8,
    data: btoa(String.fromCharCode(...new Array(64).fill(0))),
  });
  const doc = new CADDocument({ width: 100, height: 80 });
  const image = doc.add(new RasterImageEntity(id, { x: 10, y: 10 }, 40, 40, 0));
  doc.operations.push(roughOp([image.id]), finishOp([image.id]));
  return doc;
}

/**
 * Mount the panel, and remember to stop it.
 *
 * The panel schedules two debounced timers the moment it renders — the run-time
 * estimates and the canvas backplots. Left running, they fire after the test
 * ends, into an environment vitest has already torn down: their `console.warn`
 * for "no Worker here" then goes down an RPC channel that is closing, and the
 * whole run fails with every test passed. That is exactly how CI failed this
 * file while it was green locally.
 */
const mounted: CamBar[] = [];
function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounted.push(mountCamBar(host, doc));
  return host;
}

const card = (host: HTMLElement) => host.querySelector<HTMLElement>(".tp-op-item.tp-op-group")!;
const header = (host: HTMLElement) => card(host).querySelector<HTMLElement>(".tp-op-top")!;
const rows = (host: HTMLElement) => [
  ...card(host).querySelectorAll<HTMLElement>(".tp-op-group-child"),
];
const titles = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>(".tp-icon-btn")].map((b) => b.title);

describe("the relief card carries what every other card carries", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    for (const bar of mounted.splice(0)) bar.dispose();
  });

  test("its checkbox selects BOTH passes, because half a relief is not a job", () => {
    const doc = reliefDoc();
    const host = mount(doc);
    const box = header(host).querySelector<HTMLInputElement>("input.tp-select");
    expect(box, "the relief card has no select checkbox").not.toBeNull();
    expect(box!.checked).toBe(false);

    box!.checked = true;
    box!.dispatchEvent(new Event("change"));

    // The combined-export button counts what is selected, and it must count two.
    const exportSel = host.querySelector<HTMLElement>(".cam-export-sel-btn");
    expect(exportSel?.textContent).toMatch(/2 selected/);
  });

  test("its badge has a path's colour, like every other toolpath", () => {
    const host = mount(reliefDoc());
    expect(header(host).querySelector(".tp-badge-path")).not.toBeNull();
    // And each pass shows its own, because each has its own path.
    for (const row of rows(host)) expect(row.querySelector(".tp-color-swatch")).not.toBeNull();
  });

  test("it can be exported from the list, and the export takes both passes", () => {
    const doc = reliefDoc();
    const host = mount(doc);
    const btn = [...header(host).querySelectorAll<HTMLButtonElement>(".tp-icon-btn")].find((b) =>
      /export/i.test(b.title),
    );
    expect(btn, "the relief card cannot be exported from the list").toBeDefined();
    expect(btn!.title).toMatch(/both passes/i);
  });

  test("both passes offer the same actions", () => {
    const host = mount(reliefDoc());
    const [rough, finish] = rows(host).map((r) =>
      titles(r).map((t) => t.replace(/roughing|finishing/i, "this")),
    );
    expect(rough).toEqual(finish);
    expect(rough.length, "a pass row should offer visibility toggle, edit, and delete").toBe(3);
  });

  test("deleting one pass deletes that pass, not the other", () => {
    const doc = reliefDoc();
    const host = mount(doc);
    const finishRow = rows(host)[1];
    const bin = [...finishRow.querySelectorAll<HTMLButtonElement>(".tp-icon-btn")].find((b) =>
      /delete/i.test(b.title),
    );
    expect(bin, "the finishing pass has no delete").toBeDefined();
    bin!.click();

    expect(doc.operations.map((o) => o.id)).toEqual(["rr"]);
  });

  /**
   * Two operations, two cutter paths on the canvas, two colours — so the inset
   * bar that marks the selected pass has to be painted in the colour of the
   * path it is about, not in the card's.
   */
  test("each pass carries its own colour", () => {
    const host = mount(reliefDoc());
    const [rough, finish] = rows(host).map((r) => r.style.getPropertyValue("--tp-color"));
    expect(rough).toMatch(/^#[0-9a-f]{6}$/i);
    expect(finish).toMatch(/^#[0-9a-f]{6}$/i);
    expect(rough, "both passes were painted the same colour").not.toBe(finish);
    expect(card(host).style.getPropertyValue("--tp-color")).toBe(finish);
  });

  /**
   * The tool line is a sibling of the row's top line, not a cell in it. That IS
   * the fix for the truncation — a unit test cannot see the width, but it can
   * see that the label is no longer competing for it.
   */
  test("the tool label is on its own line", () => {
    const host = mount(reliefDoc());
    for (const row of rows(host)) {
      const tool = row.querySelector<HTMLElement>(".tp-op-group-tool")!;
      expect(tool.parentElement).toBe(row);
      expect(row.querySelector(".tp-op-group-child-top")?.contains(tool)).toBe(false);
      // The full text stays reachable however narrow the panel gets.
      expect(tool.title).toBe(tool.textContent);
    }
  });

  test("clicking a pass says what it does to the drawing", () => {
    const host = mount(reliefDoc());
    expect(rows(host)[0].title).toMatch(/bring this pass's cutter path forward/i);
    rows(host)[0].click();
    expect(rows(host)[0].title).toMatch(/click again/i);
  });

  test("selecting the card twice does not leave half a job selected", () => {
    const doc = reliefDoc();
    const host = mount(doc);
    const box = () => header(host).querySelector<HTMLInputElement>("input.tp-select")!;
    box().checked = true;
    box().dispatchEvent(new Event("change"));
    box().checked = false;
    box().dispatchEvent(new Event("change"));
    expect(host.querySelector<HTMLElement>(".cam-export-sel-btn")?.style.display).toBe("none");
  });

  /** A relief job is one export: rough then finish, in that order, one file. */
  test("exporting the card asks for the pair, in cut order", () => {
    const doc = reliefDoc();
    const host = mount(doc);
    const spy = vi
      .spyOn(CamExportService.prototype, "exportOps")
      .mockImplementation(async () => {});
    const btn = [...header(host).querySelectorAll<HTMLButtonElement>(".tp-icon-btn")].find((b) =>
      /export/i.test(b.title),
    )!;
    btn.click();

    expect(spy).toHaveBeenCalledTimes(1);
    const [ops] = spy.mock.calls[0];
    expect((ops as { id: string }[]).map((o) => o.id)).toEqual(["rr", "ff"]);
    spy.mockRestore();
  });
});
