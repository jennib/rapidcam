// @vitest-environment happy-dom
/**
 * "Cut this part again…": one part as a program of its own.
 *
 * What matters at the machine: the piece asked for is big enough, zero is on
 * that piece, everything in the part is cut and nothing of any other part, and
 * the drawing is left as it was. Read from the G-code, not from the copy.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { parseProgram } from "../src/cam/gcodeMotion";
import { partDocument, partPiece } from "../src/cam/nest/nestSheets";
import { listParts, partAt, setPartGrain } from "../src/cam/parts";
import { programCutBounds } from "../src/cam/tileClip";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { type CommandContext, command } from "../src/shell/commands";
import { openCutPartDialog } from "../src/ui/cutPartDialog";
import { closeAllModals } from "../src/ui/modal";

const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    ...DEFAULTS,
    id: `op-${over.name}`,
    side: "outside",
    diameter: 6,
    depth: -18,
    ...over,
  }) as CAMOperation;

/** Two shelves on sheet 1, one standing up on sheet 2, each with two holes; and a rail. */
function job() {
  const doc = new CADDocument({ width: 3000, height: 1000 });
  doc.stockThickness = 18;
  doc.stockRect = { x: 0, y: 0, width: 800, height: 600 };
  doc.nestSheets = { count: 2, gap: 50 };
  const outlines: string[] = [];
  const holes: string[] = [];
  const shelf = (x: number, y: number, w: number, h: number) => {
    const r = doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
    r.name = "Shelf";
    outlines.push(r.id);
    for (const dx of [30, w - 50])
      holes.push(doc.add(new CircleEntity({ x: x + dx, y: y + 40 }, 3)).id);
  };
  shelf(20, 20, 400, 200);
  shelf(20, 300, 400, 200);
  shelf(900, 100, 200, 400);
  doc.add(new RectEntity({ x: 500, y: 20 }, { x: 700, y: 60 }));
  doc.operations = [
    op({ name: "holes", type: "drill", entityIds: holes }),
    op({ name: "cutout", type: "profile", entityIds: outlines }),
  ];
  const shelves = listParts(doc).find((r) => r.name === "Shelf")!;
  setPartGrain(doc, shelves.parts, "length");
  doc.clearSelection();
  return doc;
}

/** Where the program puts a drill down, from its own zero. */
function drilled(doc: CADDocument): string[] {
  const at = new Set<string>();
  let x = 0;
  let y = 0;
  const drills = doc.operations.filter((o) => o.type === "drill");
  for (const line of generateGCode(drills, doc).split("\n")) {
    x = Number(/X(-?[\d.]+)/.exec(line)?.[1] ?? x);
    y = Number(/Y(-?[\d.]+)/.exec(line)?.[1] ?? y);
    if (/Z-/.test(line)) at.add(`${Math.round(x)},${Math.round(y)}`);
  }
  return [...at].sort();
}

describe("one part as a job of its own", () => {
  test("only that part, zeroed on its own piece, wherever it was nested", () => {
    const doc = job();
    const before = JSON.stringify(doc.snapshot());
    const row = listParts(doc)[0];
    expect(row.parts, "control").toHaveLength(3);
    const sizes = [
      [400, 200],
      [400, 200],
      [200, 400],
    ];
    row.parts.forEach((part, i) => {
      const [w, h] = sizes[i];
      const piece = partPiece(part, 10);
      expect([piece.width, piece.height]).toEqual([w + 20, h + 20]);
      const one = partDocument(doc, part, 10);
      expect(drilled(one)).toEqual(["40,50", `${w - 40},50`].sort());
      const cut = programCutBounds(parseProgram(generateGCode(one.operations, one)))!;
      // The bit's centre runs its radius outside the part, 10 mm in from the piece.
      expect(cut.min.x).toBeCloseTo(10 - 3, 2);
      expect(cut.min.y).toBeCloseTo(10 - 3, 2);
      expect(cut.max.x).toBeCloseTo(w + 10 + 3, 2);
      expect(cut.max.y).toBeCloseTo(h + 10 + 3, 2);
    });
    expect(JSON.stringify(doc.snapshot()), "the drawing is not touched").toBe(before);
  });

  test("a hole its toolpath reaches only through a pattern is drilled", () => {
    const doc = new CADDocument({ width: 2000, height: 600 });
    doc.stockThickness = 18;
    const panel = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 300, y: 200 }));
    const hole = doc.add(new CircleEntity({ x: 50, y: 60 }, 3));
    for (const e of [panel, hole])
      createLinearPattern(doc, [e.id], { countX: 3, countY: 1, spacingX: 400, spacingY: 0 });
    doc.operations = [op({ name: "holes", type: "drill", entityIds: [hole.id] })];
    const parts = listParts(doc).flatMap((r) => r.parts);
    expect(parts).toHaveLength(3);
    for (const p of parts) expect(drilled(partDocument(doc, p, 10))).toEqual(["60,70"]);
  });
});

describe("the part under the pointer", () => {
  test("is the one whose outline it is in, and none between them", () => {
    const rows = listParts(job());
    expect(partAt(rows, { x: 200, y: 400 })?.part).toBe(rows[0].parts[1]);
    expect(partAt(rows, { x: 460, y: 100 })).toBeNull();
  });

  test("Select This Part takes it with its holes; both commands need a pointer", () => {
    const doc = job();
    const cut = vi.fn();
    const ctx = {
      doc,
      pointerWorld: { x: 200, y: 100 },
      cutPart: cut,
    } as unknown as CommandContext;
    expect(command("select-part").visible!(ctx)).toBe(true);
    command("select-part").run(ctx);
    expect(doc.selected).toHaveLength(3);
    expect(command("select-part").visible!(ctx), "nothing more to take").toBe(false);
    expect(command("cut-part").visible!(ctx)).toBe(true);
    command("cut-part").run(ctx);
    expect(cut.mock.calls[0][1].outlineIds).toEqual([doc.selected[0].id]);
    const menu = { doc } as unknown as CommandContext;
    expect(command("select-part").visible!(menu)).toBe(false);
    expect(command("cut-part").visible!(menu)).toBe(false);
  });
});

describe("the dialog", () => {
  afterEach(() => {
    closeAllModals();
    document.body.innerHTML = "";
  });
  const q = <T extends HTMLElement>(s: string) =>
    document.querySelector<T>(`.cut-part-dialog ${s}`)!;

  function open(over: { part?: number; before?: (doc: CADDocument) => void } = {}) {
    const doc = job();
    over.before?.(doc);
    const row = listParts(doc)[0];
    openCutPartDialog({
      doc,
      row,
      part: over.part === undefined ? undefined : row.parts[over.part],
    });
    return { doc, row };
  }

  test("says what piece to put on the machine, for the part picked", () => {
    const { doc, row } = open();
    const which = q<HTMLSelectElement>(".cut-part-which");
    expect([...which.options].map((o) => o.textContent)).toEqual([
      "1 of 3, on sheet 1",
      "2 of 3, on sheet 1",
      "3 of 3, on sheet 2",
    ]);
    const piece = () => [...q(".cut-part-piece").children].map((c) => c.textContent);
    expect(piece()).toEqual([
      "You need a piece at least 416.00 × 216.00 mm (X × Y), 18.00 mm thick.",
      "Its grain runs left to right, along X.",
      "Zero is on this piece: X Left, Y Front.",
    ]);
    expect([...doc.toolpathHighlightIds!]).toEqual(row.parts[0].outlineIds);
    which.value = "2";
    which.dispatchEvent(new Event("change"));
    expect(piece()[0]).toContain("216.00 × 416.00");
    expect(piece()[1]).toContain("along Y");
    expect([...doc.toolpathHighlightIds!]).toEqual(row.parts[2].outlineIds);
    expect(doc.regionPickFills![0][0]).toEqual(row.parts[2].outline[0]);
    q<HTMLButtonElement>(".tp-dialog-footer .btn").click();
    expect(doc.toolpathHighlightIds).toBeNull();
    expect(doc.regionPickFills).toBeNull();
    expect(document.querySelector(".cut-part-dialog")).toBeNull();
  });

  test("starts on the one asked for, or the one selected on the drawing", () => {
    open({ part: 1 });
    expect(q<HTMLSelectElement>(".cut-part-which").value).toBe("1");
    closeAllModals();
    open({
      before: (doc) => {
        doc.entities.find((e) => e.bounds().min.x === 900)!.selected = true;
      },
    });
    expect(q<HTMLSelectElement>(".cut-part-which").value).toBe("2");
  });

  test("will not go without a room it can read, or a toolpath, or for a pair of programs", () => {
    const go = () => q<HTMLButtonElement>(".tp-apply-btn");
    const status = () => q(".cut-part-status").textContent;
    open();
    expect(go().disabled).toBe(false);
    const room = q<HTMLInputElement>(".cut-part-room");
    for (const bad of ["", "-3", "wide"]) {
      room.value = bad;
      room.dispatchEvent(new Event("input"));
      expect(go().disabled, bad).toBe(true);
      expect(status()).toContain("space around");
    }
    closeAllModals();
    open({
      before: (doc) => {
        doc.operations = [];
      },
    });
    expect(go().disabled).toBe(true);
    expect(status()).toContain("No toolpath");
    closeAllModals();
    open({
      before: (doc) => {
        doc.operations[1].type = "inlay";
      },
    });
    expect(go().disabled).toBe(true);
    expect(status()).toContain("inlay");
  });
});
