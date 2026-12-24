// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateGCode, type GCodeOptions } from "../src/cam/gcode";
import { jobFacts } from "../src/cam/jobFacts";
import { buildLintContext } from "../src/cam/lint";
import { DEFAULTS } from "../src/cam/types";
import type { CAMOperation } from "../src/cam/types";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";
import { openExportPreview } from "../src/ui/exportPreviewDialog";
import { type SetupRow, setupRows } from "../src/ui/setupRows";
import { printSetupSheet, setupSheetHtml } from "../src/ui/setupSheet";

/**
 * "At the machine": the same rows in the export window and on the printed sheet.
 * Every program here is a real one, posted from a drawing.
 */

beforeEach(() => setLocaleSetting("en"));
afterEach(() => {
  setLocaleSetting("en");
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function op(over: Partial<CAMOperation>): CAMOperation {
  return {
    ...DEFAULTS,
    id: "op1",
    name: "Cut",
    type: "profile",
    entityIds: [],
    side: "on",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    depth: -3,
    stepdown: 3,
    safeZ: 5,
    ...over,
  } as CAMOperation;
}

/** A 100 x 80 x 12 board with a 60 x 40 rectangle well inside it. */
function board(): { doc: CADDocument; id: string } {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 12;
  doc.origin = { x: "left", y: "front", z: "top" };
  const corners = [
    { x: 20, y: 20 },
    { x: 80, y: 20 },
    { x: 80, y: 60 },
    { x: 20, y: 60 },
  ];
  return { doc, id: doc.add(new PolylineEntity(corners, true)).id };
}

function rows(doc: CADDocument, ops: CAMOperation[], opts: GCodeOptions = {}): SetupRow[] {
  doc.operations = ops;
  return setupRows(doc, ops, jobFacts(generateGCode(ops, doc, opts), buildLintContext(doc)));
}

const texts = (r: SetupRow[], label: string): string[] =>
  (r.find((x) => x.label === label)?.lines ?? []).map((l) => l.text);

describe("the rows", () => {
  test("a plain job: board, zero, bit and cut", () => {
    const { doc, id } = board();
    const r = rows(doc, [op({ name: "Outline", entityIds: [id] })]);
    expect(r.map((x) => x.label)).toEqual(["Stock", "Zero", "Bits", "Cut"]);
    expect(texts(r, "Stock")).toEqual(["100 × 80 × 12 mm"]);
    expect(texts(r, "Zero")).toEqual(["Front left corner of the stock", "Z0 on top of the stock"]);
    expect(texts(r, "Bits")).toEqual([
      "T1 · End Mill 6 mm: put it in before you start. Goes 3 mm deep. For Outline",
      "18000 rpm, cutting at 1000 mm/min, plunging at 300 mm/min",
    ]);
    expect(texts(r, "Cut")).toEqual([
      "3 mm deep, leaves 9 mm standing",
      "Stays inside the edges of the stock.",
    ]);
  });

  test("zero on the bed, in the middle", () => {
    const { doc, id } = board();
    doc.origin = { x: "center", y: "center", z: "bed" };
    const r = rows(doc, [op({ entityIds: [id] })]);
    expect(texts(r, "Zero")).toEqual([
      "Center of the stock",
      "Z0 on the surface the stock lies on",
    ]);
    // Moving zero does not change what is cut.
    expect(texts(r, "Cut")[0]).toBe("3 mm deep, leaves 9 mm standing");
  });

  test("into the board underneath, in numbers", () => {
    const { doc, id } = board();
    const r = rows(doc, [op({ entityIds: [id], depth: -12.5 })]);
    expect(texts(r, "Cut")[0]).toBe("12.5 mm deep, 0.5 mm into the board underneath");
  });

  test("a second bit the program does not stop for is a warning; one it stops for is not", () => {
    const { doc, id } = board();
    const ops = [
      op({ entityIds: [id] }),
      op({ id: "op2", name: "Fine", entityIds: [id], toolNumber: 2, diameter: 3 }),
    ];
    const stops = rows(doc, ops, { hasToolChanger: false }).find((x) => x.label === "Bits")!;
    expect(stops.lines[2].text).toContain("the program stops so you can put it in");
    expect(stops.lines.some((l) => l.warn)).toBe(false);
    const runsOn = rows(doc, ops, { hasToolChanger: false, pauseAtManualToolChange: false }).find(
      (x) => x.label === "Bits",
    )!;
    expect(runsOn.lines[2].text).toContain("does NOT stop");
    expect(runsOn.lines[2].warn).toBe(true);
  });

  test("in inches when the drawing is", () => {
    const { doc, id } = board();
    doc.displayUnit = "in";
    doc.stockThickness = 19.05;
    const r = rows(doc, [op({ entityIds: [id], diameter: 6.35, depth: -19.05 })]);
    expect(texts(r, "Bits")[0]).toContain("End Mill 0.25 in");
    expect(texts(r, "Cut")[0]).toBe("0.75 in deep, exactly through the stock");
  });

  test("a cylinder has an end and a turn, not a corner", () => {
    const { doc } = board();
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 30, wrapAxis: "y" };
    const zero = () => texts(setupRows(doc, [op({})], null), "Zero");
    expect(zero()).toEqual([
      "Left end of the cylinder",
      "Z0 on top of the cylinder",
      "Any turn will do: set A to 0 as the cylinder stands.",
    ]);
    doc.rotary = { axisWord: "B", diameter: 30, wrapAxis: "x", zero: "center" };
    expect(zero()).toEqual([
      "Front end of the cylinder",
      // Half of the 100 mm way round, over pi.
      "Z0 on the axis the cylinder turns on. Touch off on top of it and set Z to 15.92 mm.",
      "Any turn will do: set B to 0 as the cylinder stands.",
    ]);
  });

  test("every locale fills every row", () => {
    const { doc, id } = board();
    for (const locale of ["de", "es", "fr", "ja", "zh-CN"] as const) {
      setLocaleSetting(locale);
      const all = rows(doc, [op({ entityIds: [id] })]).flatMap((r) => [
        r.label,
        ...r.lines.map((l) => l.text),
      ]);
      for (const text of all) expect(text).not.toMatch(/setupSheet\.|[{}]|undefined|NaN/);
    }
  });
});

describe("in the export window", () => {
  const ROWS: SetupRow[] = [
    { label: "Zero", lines: [{ text: "Front left corner of the stock" }] },
    { label: "Bits", lines: [{ text: "T1" }, { text: "T2 runs on", warn: true }] },
  ];
  const open = (setup: boolean) =>
    openExportPreview({
      filename: "job.nc",
      opCount: 1,
      stockLabel: "100 × 80 × 12mm",
      findings: [],
      estimatedSeconds: 60,
      ...(setup ? { setup: { project: "Shelf", rows: ROWS } } : {}),
    });

  test("shows the rows, marks the warning, and offers the printed sheet", () => {
    void open(true);
    const block = document.querySelector(".export-setup")!;
    expect([...block.querySelectorAll("dt")].map((e) => e.textContent)).toEqual(["Zero", "Bits"]);
    expect([...block.querySelectorAll(".export-setup-warn")].map((e) => e.textContent)).toEqual([
      "T2 runs on",
    ]);
    expect(document.querySelector(".export-setup-print")!.textContent).toBe("Print setup sheet");
  });

  test("without set-up facts there is neither block nor button", () => {
    void open(false);
    expect(document.querySelector(".tp-dialog")).not.toBeNull();
    expect(document.querySelector(".export-setup, .export-setup-print")).toBeNull();
  });
});

describe("the printed sheet", () => {
  const SHEET = {
    project: "Shelf",
    filename: "shelf_all.nc",
    controller: "GRBL",
    time: "~12m",
    rows: [{ label: "Zero", lines: [{ text: "Front left corner of the stock" }] }],
    picture: null,
    findings: [],
  };
  const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

  test("holds the rows, the file, the controller, the time and room for notes", () => {
    const page = parse(setupSheetHtml(SHEET));
    expect(page.querySelector("h1")!.textContent).toBe("Shelf");
    expect([...page.querySelectorAll("th")].map((e) => e.textContent)).toEqual([
      "Zero",
      "Program",
      "Controller",
      "Time",
      "Checks",
      "Notes",
    ]);
    expect(page.body.textContent).toContain("The export check found nothing.");
  });

  test("prints what the check found instead of saying it found nothing", () => {
    const page = parse(
      setupSheetHtml({ ...SHEET, findings: [{ text: "Cuts a clamp.", error: true }] }),
    );
    expect(page.body.textContent).toContain("Cuts a clamp.");
    expect(page.body.textContent).not.toContain("found nothing");
  });

  test("names typed by the user are text, never markup", () => {
    const bad = `<img src=x onerror="alert(1)">`;
    const page = parse(
      setupSheetHtml({
        ...SHEET,
        project: bad,
        filename: bad,
        controller: bad,
        rows: [{ label: "Bits", lines: [{ text: bad }] }],
        findings: [{ text: bad, error: false }],
      }),
    );
    expect(page.querySelector("img")).toBeNull();
    expect(page.querySelector("h1")!.textContent).toBe(bad);
  });

  test("printing twice leaves one hidden page, not two", () => {
    printSetupSheet(SHEET);
    printSetupSheet(SHEET);
    expect(document.querySelectorAll(".setup-sheet-frame")).toHaveLength(1);
  });
});
