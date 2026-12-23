// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adoptBoards, newBoard, removeBoard } from "../src/cam/boards";
import { applyBoardNests, partsByBoard } from "../src/cam/nest/nestBoards";
import { nestItemsOf, partsMovedRigidly, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { boardOfPart, partSheet, sheetRects } from "../src/cam/nest/nestSheets";
import { listParts } from "../src/cam/parts";
import { type Board, CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { cutListText } from "../src/ui/cutList";
import { movePartsToBoard } from "../src/ui/putOnBoard";
import { SettingsBar } from "../src/ui/settingsBar";

const said = vi.hoisted(() => ({ toasts: [] as string[], answer: null as string | null }));
vi.mock("../src/ui/toast", () => ({ toast: (m: string) => said.toasts.push(m) }));
vi.mock("../src/ui/modal", async (original) => ({
  ...(await original<typeof import("../src/ui/modal")>()),
  promptDialog: async () => said.answer,
}));

const rect = (doc: CADDocument, x: number, y: number, w: number, h: number, name?: string) => {
  const r = doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
  if (name) r.name = name;
  return r;
};

function job() {
  const doc = new CADDocument({ width: 700, height: 500 });
  doc.stockThickness = 12;
  doc.stockRect = { x: 50, y: 50, width: 600, height: 400 };
  return doc;
}

beforeEach(() => {
  said.toasts.length = 0;
  document.body.innerHTML = "";
});

describe("boards in Project Settings", () => {
  function panel(doc: CADDocument) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const history = vi.fn();
    const changed = vi.fn();
    new SettingsBar(host, doc, history, changed);
    const $ = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
    const type = (input: HTMLInputElement, v: string) => {
      input.value = v;
      input.dispatchEvent(new Event("change"));
    };
    return { host, history, changed, $, type };
  }

  it("adds a board, sets its size, and takes it away again", () => {
    const doc = job();
    const { $, type, host, history, changed } = panel(doc);
    $("button.board-list-add").click();
    expect(doc.boards).toMatchObject([{ id: "board2", thickness: 6, width: 600, height: 400 }]);
    expect($("[data-board=board2] summary").textContent).toBe("6 mm board");
    expect($<HTMLDetailsElement>("[data-board=board2]").open).toBe(true);
    const field = (n: number) => host.querySelectorAll<HTMLInputElement>("[data-board=board2] input")[n];
    type(field(0), "3");
    type(field(1), "300");
    expect(doc.boards[0]).toMatchObject({ thickness: 3, width: 300 });
    expect(history).toHaveBeenCalledTimes(3);
    // Formulas and generated parts read the thickness, as they read the stock's.
    expect(changed).toHaveBeenCalledTimes(3);
    type(field(0), "nonsense");
    expect(doc.boards[0].thickness).toBe(3);
    $("button.board-remove").click();
    expect(doc.boards).toEqual([]);
  });

  it("keeps a board that something lies on or that a formula reads", () => {
    const doc = job();
    const { $ } = panel(doc);
    $("button.board-list-add").click();
    const [b] = doc.boards;
    const part = rect(doc, b.x + 10, b.y + 10, 50, 50);
    $("button.board-remove").click();
    expect(doc.boards).toHaveLength(1);
    expect(said.toasts[0]).toContain("1 shape lies on this board");
    doc.entities = doc.entities.filter((e) => e !== part);
    doc.variables.push({ id: "v", name: "groove", expr: "board2 + 0.2", value: 6.2 });
    expect(removeBoard(doc, "board2")).toEqual({ reason: "formula", count: 0 });
    $("button.board-remove").click();
    expect(doc.boards).toHaveLength(1);
  });

  it("making the stock taller moves the boards out of its way, with their parts", () => {
    const doc = job();
    const { host, type, $ } = panel(doc);
    $("button.board-list-add").click();
    const part = rect(doc, doc.boards[0].x + 10, doc.boards[0].y + 10, 50, 50);
    const inputs = [...host.querySelectorAll<HTMLInputElement>("input.dim")];
    const height = inputs.find((i) => i.value === "400.00")!;
    type(height, "900");
    expect(doc.stockRect?.height).toBe(900);
    expect(doc.boards[0].y).toBeGreaterThan(950);
    expect(listParts(doc).flatMap((r) => r.parts)[0].board?.id).toBe("board2");
    expect(part.bounds().min.y - doc.boards[0].y).toBeCloseTo(10, 6);
  });
});

describe("a part put on another board", () => {
  const deps = (doc: CADDocument) => {
    const history: ReturnType<CADDocument["snapshot"]>[] = [];
    return {
      doc,
      pushHistory: () => void history.push(doc.snapshot()),
      undo: () => doc.restore(history.pop()!),
      solve: () => {},
    };
  };

  it("asks how thick for a new one, and uses the board it already has the next time", async () => {
    const doc = job();
    rect(doc, 60, 60, 100, 80, "Bottom");
    rect(doc, 200, 60, 100, 80, "Side");
    const row = (n: string) => listParts(doc).find((r) => r.name === n)!;
    said.answer = "6";
    await movePartsToBoard(deps(doc), row("Bottom"), "new");
    expect(row("Bottom").board?.thickness).toBe(6);
    expect(said.toasts[0]).toBe("Moved 1 part. It is now cut from: 6 mm board.");
    await movePartsToBoard(deps(doc), row("Side"), "new");
    expect(doc.boards).toHaveLength(1);
    expect(row("Side").board?.id).toBe("board2");
    await movePartsToBoard(deps(doc), row("Side"), null);
    expect(row("Side").board).toBeNull();
    said.answer = null;
    await movePartsToBoard(deps(doc), row("Side"), "new");
    expect(row("Side").board).toBeNull();
  });

  it("changes nothing when it is bigger than the board", async () => {
    const doc = job();
    rect(doc, 60, 60, 300, 80, "Side");
    adoptBoards(doc, [newBoard(doc, 6, { width: 100, height: 100 })]);
    const before = JSON.stringify(doc.snapshot());
    await movePartsToBoard(deps(doc), listParts(doc)[0], doc.boards[0]);
    expect(JSON.stringify(doc.snapshot())).toBe(before);
    expect(said.toasts[0]).toContain("bigger than a sheet of that board");
  });

  it("the same size from another board is another line of the cut list", () => {
    const doc = job();
    adoptBoards(doc, [{ ...newBoard(doc, 6), material: "softwood" }]);
    const [b] = doc.boards;
    rect(doc, 60, 60, 100, 80);
    rect(doc, 200, 60, 100, 80);
    rect(doc, b.x + 10, b.y + 10, 100, 80);
    const rows = listParts(doc);
    expect(rows.map((r) => [r.parts.length, r.board?.thickness])).toEqual([
      [2, undefined],
      [1, 6],
    ]);
    const cells = cutListText(doc, rows).split("\n").map((l) => l.split("\t"));
    expect(cells.map((c) => c[4])).toEqual(["Thickness (mm)", "12.00", "6.00"]);
    expect(cells.map((c) => c[5])[1]).toBe("");
    expect(cells.map((c) => c[5])[2]).not.toBe("");
  });
});

describe("Nest with two boards", () => {
  it("packs each board's parts on its own sheets, moving a board the stock grows into", () => {
    const doc = job();
    adoptBoards(doc, [newBoard(doc, 6, { width: 260, height: 260 })]);
    const thin: string[] = [];
    const thick: string[] = [];
    // Laid out anyhow, more than one sheet's worth of each.
    const [b] = doc.boards;
    for (let i = 0; i < 6; i++) thick.push(rect(doc, 60 + 12 * i, 60 + 9 * i + 45 * i, 200, 40).id);
    const inner = doc.add(new CircleEntity({ x: b.x + 60, y: b.y + 60 }, 8));
    thin.push(rect(doc, b.x + 10, b.y + 10, 120, 110).id);
    thin.push(rect(doc, b.x + 135, b.y + 10, 120, 110).id);
    thin.push(rect(doc, b.x + 10, b.y + 130, 120, 110).id);
    thin.push(rect(doc, b.x + 135, b.y + 130, 120, 110).id);
    const scan = scanParts(doc);
    const groups = partsByBoard(doc, scan);
    expect(groups.map((g) => g.scan.parts.length)).toEqual([6, 4]);
    const size = (board: Board | null) =>
      board ? { sheetW: board.width, sheetH: board.height } : { sheetW: 300, sheetH: 900 };
    const placed = groups.map((g) => {
      const s = size(g.board);
      const res = nestParts(nestItemsOf(g.scan, doc), {
        ...s,
        spacing: 12,
        margin: 10,
        rotations: [0, 90],
        useHoles: false,
      });
      return { ...g, ...s, placements: res.placements, sheets: res.sheets };
    });
    expect(placed.map((p) => p.placements.length)).toEqual([6, 4]);
    const report = applyBoardNests(doc, placed);
    expect(partsMovedRigidly(doc, report.expected)).toBe(true);

    expect(doc.boards[0].y).toBeGreaterThan(950);
    expect(doc.boards[0].sheets?.count).toBeGreaterThan(1);
    const parts = scanParts(doc).parts;
    const sheets = sheetRects(doc);
    for (const p of parts) {
      const isThin = p.outlineIds.some((id) => thin.includes(id));
      expect(boardOfPart(doc, p)?.id).toBe(isThin ? "board2" : undefined);
      const s = sheets[partSheet(doc, p)];
      for (const v of p.outline.flat()) {
        expect(v.x).toBeGreaterThanOrEqual(s.x + 9.9);
        expect(v.x).toBeLessThanOrEqual(s.x + s.width - 9.9);
        expect(v.y).toBeGreaterThanOrEqual(s.y + 9.9);
        expect(v.y).toBeLessThanOrEqual(s.y + s.height - 9.9);
      }
    }
    // Its hole went with the part it is in.
    expect(parts.find((p) => p.entityIds.includes(inner.id))?.outlineIds).toEqual([thin[0]]);
  });

  it("a board the stock grows into takes along what Nest did not place", () => {
    const doc = job();
    adoptBoards(doc, [newBoard(doc, 6)]);
    const [b] = doc.boards;
    rect(doc, 60, 60, 100, 80);
    const left = rect(doc, b.x + 20, b.y + 20, 90, 90);
    const [stock] = partsByBoard(doc, scanParts(doc));
    const res = nestParts(nestItemsOf(stock.scan, doc), {
      sheetW: 600,
      sheetH: 1200,
      spacing: 10,
      margin: 10,
      rotations: [0],
      useHoles: false,
    });
    applyBoardNests(doc, [
      { ...stock, sheetW: 600, sheetH: 1200, placements: res.placements, sheets: res.sheets },
    ]);
    expect(b.y).toBeGreaterThan(1250);
    expect(left.bounds().min.y - b.y).toBeCloseTo(20, 6);
  });
});
