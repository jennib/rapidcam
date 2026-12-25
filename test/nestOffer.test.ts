// @vitest-environment happy-dom
/**
 * A file nested for a bigger machine offers to be nested again when it is opened.
 *
 * From real use: kitchen cabinets exported on a 4 × 8 ft sheet, opened for a
 * smaller router. The parts were deleted, moved and turned by hand, because
 * nothing said that Nest parts on sheets does that.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { applyNest, nestItemsOf, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { layoutFor, setNestSheets } from "../src/cam/nest/nestSheets";
import { tooBigForMachine } from "../src/cam/nest/tooBigForMachine";
import { serializeDoc } from "../src/io/fileio";
import { ProjectManager } from "../src/io/projectManager";
import { CADDocument, stockBox } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { openRenestDialog } from "../src/ui/nestDialog";
import { showTooBigNotice } from "../src/ui/renestNotice";

const BED = { width: 1220, height: 1220 };
const FULL = { x: 0, y: 0, width: 2440, height: 1220 };

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

/** A sheet with parts at the places given: x, y, width, height. */
function sheet(parts: [number, number, number, number][], stock = FULL): CADDocument {
  const doc = new CADDocument({ width: 3000, height: 2000 });
  doc.stockRect = { ...stock };
  for (const [x, y, w, h] of parts) doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
  return doc;
}

/** Sides and shelves across the whole sheet, as a cabinet program lays them out. */
const CABINET: [number, number, number, number][] = [
  [10, 10, 720, 560],
  [750, 10, 720, 560],
  [1500, 10, 720, 560],
  [10, 600, 700, 540],
  [750, 600, 700, 540],
  [1500, 600, 700, 540],
];

const notice = () => document.querySelector<HTMLElement>(".too-big-notice");

describe("when a job is too big for the machine", () => {
  test("parts spread over a full sheet, on a half-sheet machine", () => {
    const doc = sheet(CABINET);
    expect(tooBigForMachine(doc, BED)).toMatchObject({ width: 2216.35, height: 1136.35, oversize: 0 });
  });

  test("not when the machine's size is unknown, or takes the sheet", () => {
    const doc = sheet(CABINET);
    expect(tooBigForMachine(doc, null)).toBeNull();
    expect(tooBigForMachine(doc, { width: 2440, height: 1220 })).toBeNull();
  });

  test("not when the parts lie in one corner of a big sheet", () => {
    expect(tooBigForMachine(sheet([CABINET[0], CABINET[3]]), BED)).toBeNull();
  });

  test("the cut round the parts counts: 6.35 mm more than they measure", () => {
    const reach = (w: number) => tooBigForMachine(sheet([[10, 10, 100, 100], [w - 90, 10, 100, 100]]), BED);
    expect(reach(1220 - 6.35)).toBeNull();
    expect(reach(1220 - 6)).not.toBeNull();
  });

  test("a sheet the other way round is offered: Nest turns the parts", () => {
    const tall = sheet([[10, 10, 500, 1500]], { x: 0, y: 0, width: 600, height: 1600 });
    expect(tooBigForMachine(tall, { width: 1600, height: 600 })).toMatchObject({ oversize: 0 });
  });

  test("counts the parts that are too big however they are turned", () => {
    expect(tooBigForMachine(sheet([...CABINET, [10, 1150, 1400, 60]]), BED)?.oversize).toBe(1);
  });

  test("not when no part would fit: nesting is no answer to that", () => {
    expect(tooBigForMachine(sheet([[10, 10, 2000, 100], [10, 200, 2000, 100]]), BED)).toBeNull();
  });

  test("the sheet's own outline is not a part", () => {
    const doc = sheet([...CABINET, [0, 0, 2440, 1220]]);
    expect(tooBigForMachine(doc, BED)).toMatchObject({ width: 2216.35, oversize: 0 });
  });

  test("a hole does not count as a part", () => {
    const doc = sheet(CABINET);
    doc.add(new CircleEntity({ x: 100, y: 100 }, 5));
    expect(tooBigForMachine(doc, BED)?.ids).toHaveLength(6);
  });

  test("each sheet is measured on its own, and one nested for this machine is left alone", () => {
    const doc = sheet(CABINET);
    const scan = scanParts(doc);
    const size = { sheetW: BED.width, sheetH: BED.height };
    const res = nestParts(nestItemsOf(scan, doc), {
      ...size,
      spacing: 6.35,
      margin: 10,
      rotations: [0, 90, 180, 270],
    });
    expect(res.placements, "control: all of them placed").toHaveLength(6);
    const layout = layoutFor({ x: 0, y: 0 }, BED.width, BED.height, 50);
    applyNest(doc, scan, res.placements, layout);
    const count = Math.max(...res.placements.map((p) => p.sheet)) + 1;
    expect(count, "control: on more than one sheet").toBeGreaterThan(1);
    setNestSheets(doc, layout, count);
    expect(tooBigForMachine(doc, BED)).toBeNull();
    // On a smaller machine, what counts is one sheet's reach and not the row of them.
    const small = tooBigForMachine(doc, { width: 800, height: 800 });
    expect(small).not.toBeNull();
    expect(small!.width).toBeLessThanOrEqual(BED.width + 6.35);
  });

  test("not on a rotary job", () => {
    const doc = sheet(CABINET);
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 300, wrapAxis: "y" };
    expect(tooBigForMachine(doc, BED)).toBeNull();
  });
});

describe("the notice", () => {
  test("gives both sizes, and hands the machine's size to Nest", () => {
    const open = vi.fn();
    showTooBigNotice(sheet(CABINET), BED, open);
    expect(notice()!.textContent).toContain("2216 × 1136 mm");
    expect(notice()!.textContent).toContain("1220 × 1220 mm");
    expect(notice()!.textContent).not.toContain("left off");
    notice()!.querySelector<HTMLButtonElement>(".renest-notice-go")!.click();
    expect(open).toHaveBeenCalledWith(BED);
    expect(notice()).toBeNull();
  });

  test("says so when a part will not fit any sheet", () => {
    showTooBigNotice(sheet([...CABINET, [10, 1150, 1400, 60]]), BED, () => {});
    expect(notice()!.textContent).toContain("1 part is too big for the machine");
  });

  test("the dialog starts on that sheet, not on the last one used", async () => {
    localStorage.setItem("rcam:nest:settings", JSON.stringify({ sheetW: 111, sheetH: 222 }));
    const doc = sheet(CABINET);
    openRenestDialog({ doc, pushHistory: () => {}, undo: () => {}, solve: () => {}, sheet: BED });
    const [w, h] = document.querySelectorAll<HTMLInputElement>(".tp-dialog input[type=text]");
    expect([w.value, h.value].map(Number)).toEqual([1220, 1220]);
    document.querySelector<HTMLButtonElement>(".tp-dialog .tp-apply-btn")!.click();
    await vi.waitFor(() => expect(stockBox(doc).width).toBe(1220));
    expect(tooBigForMachine(doc, BED), "and what it makes can be cut").toBeNull();
  });
});

describe("opening a file", () => {
  function manager(onOpened: (doc: CADDocument) => void) {
    const doc = new CADDocument({ width: 200, height: 160 }, "mm");
    const pm = new ProjectManager(doc, {
      onDocumentChange: () => {},
      onDirtyChanged: () => {},
      onSolve: () => {},
      onFitView: () => {},
      onCloseEditors: () => {},
      onOpened: () => onOpened(doc),
      onDiagnostics: () => {},
    });
    return { doc, pm };
  }

  test("offers it, and opening another file that fits takes it away", () => {
    const { pm } = manager((doc) => showTooBigNotice(doc, BED, () => {}));
    pm.loadDocument(serializeDoc(sheet(CABINET), "kitchen"), "kitchen", null, false);
    expect(notice()).not.toBeNull();
    pm.loadDocument(serializeDoc(sheet([CABINET[0]]), "one"), "one", null, false);
    expect(notice()).toBeNull();
  });

  test("a file that could not be opened offers nothing", () => {
    const opened = vi.fn();
    const { pm } = manager(opened);
    const bad = { ...serializeDoc(sheet(CABINET), "bad"), constraints: "garbage" } as never;
    pm.loadDocument(bad, "bad", null, false);
    expect(opened).not.toHaveBeenCalled();
  });
});
