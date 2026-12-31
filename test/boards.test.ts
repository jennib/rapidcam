/**
 * Boards beside the stock: a part is cut at the thickness of the board it lies
 * on, by every route a program leaves by, and nothing puts it on another board
 * behind the user's back.
 */

import { expect, test } from "vitest";
import {
  adoptBoards,
  keepBoardsClear,
  newBoard,
  putOnBoard,
  shapesOnBoard,
} from "../src/cam/boards";
import { generateGCode } from "../src/cam/gcode";
import { crowdedParts } from "../src/cam/nest/outgrown";
import {
  boardOfPart,
  offEverySheet,
  partDocument,
  sheetDocument,
  sheetRects,
} from "../src/cam/nest/nestSheets";
import { listParts } from "../src/cam/parts";
import { postPrograms } from "../src/cam/postPrograms";
import { DEFAULTS, type CAMOperation, type CAMOpType } from "../src/cam/types";
import {
  findGenerator,
  regenerateFeature,
  regenerateStaleFeatures,
  runGenerator,
} from "../src/generators";
import { applyFile, damagedNumbers, serializeDoc } from "../src/io/fileio";
import { type Board, builtinContext, CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { evaluateAll } from "../src/model/variables";

const T = 12;

const makeOperation = (type: CAMOpType, entityIds: string[]): CAMOperation =>
  ({ ...DEFAULTS, id: `op-${type}`, name: type, type, entityIds, enabled: true }) as unknown as CAMOperation;

function job(): CADDocument {
  const doc = new CADDocument({ width: 700, height: 500 });
  doc.stockThickness = T;
  doc.stockRect = { x: 50, y: 50, width: 600, height: 400 };
  return doc;
}

const evaluate = (doc: CADDocument) =>
  evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc), doc.operations);

const rect = (doc: CADDocument, x: number, y: number, w: number, h: number) =>
  doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));

function cutOut(doc: CADDocument, ids: string[], more: Partial<CAMOperation> = {}): CAMOperation {
  const op: CAMOperation = {
    ...makeOperation("profile", ids),
    name: "Cut out",
    side: "outside",
    diameter: 6,
    stepdown: 3,
    paramExprs: { depth: "-stock" },
    ...more,
  };
  doc.operations.push(op);
  evaluate(doc);
  return op;
}

const deepest = (gcode: string): number =>
  Math.min(0, ...[...gcode.replace(/;.*|\([^)]*\)/g, "").matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1])));

/** A 12 mm stock with one part, and a 6 mm board with another, in one toolpath. */
function twoBoards() {
  const doc = job();
  const board = newBoard(doc, 6);
  adoptBoards(doc, [board]);
  const thick = rect(doc, 100, 100, 100, 80);
  const thin = rect(doc, board.x + 50, board.y + 50, 90, 70);
  const op = cutOut(doc, [thick.id, thin.id]);
  return { doc, board: doc.boards[0], thick, thin, op };
}

test("one toolpath over two boards goes through each at its own thickness", () => {
  const { doc, thin, thick } = twoBoards();
  expect(sheetRects(doc).map((s) => s.board?.thickness ?? doc.stockThickness)).toEqual([12, 6]);
  const [main, other] = [sheetDocument(doc, 0), sheetDocument(doc, 1)];
  expect(main.operations[0].entityIds).toEqual([thick.id]);
  expect(other.operations[0].entityIds).toEqual([thin.id]);
  expect(deepest(generateGCode(main.operations, main))).toBeCloseTo(-12, 3);
  expect(deepest(generateGCode(other.operations, other))).toBeCloseTo(-6, 3);
  // The drawing itself was not touched by any of it.
  expect(doc.stockThickness).toBe(12);
  expect(doc.operations[0].depth).toBeCloseTo(-12, 6);
});

test("a depth that follows a variable following the stock follows the board too", () => {
  const { doc } = twoBoards();
  doc.variables.push({ id: "v", name: "ply", expr: "stock", value: 12 });
  doc.operations[0].paramExprs = { depth: "-ply" };
  evaluate(doc);
  const other = sheetDocument(doc, 1);
  expect(deepest(generateGCode(other.operations, other))).toBeCloseTo(-6, 3);
});

test("tab and lead sizes that follow the stock are worked out for each board by itself", () => {
  const { doc } = twoBoards();
  const op = doc.operations[0];
  op.tabs = { enabled: true, count: 4, width: 8, height: 1 };
  op.leadIn = { type: "arc", length: 1 };
  op.paramExprs = { depth: "-stock", "tabs.height": "stock / 4", leadInLen: "stock / 4" };
  evaluate(doc);
  expect([op.tabs.height, op.leadIn.length]).toEqual([3, 3]);
  const undo = doc.snapshot();

  const thin = sheetDocument(doc, 1).operations[0];
  expect([thin.tabs?.height, thin.leadIn?.length]).toEqual([1.5, 1.5]);
  // Neither the drawing nor the undo step taken before may have moved with it.
  expect([op.tabs.height, op.leadIn.length]).toEqual([3, 3]);
  expect(undo.operations?.[0].tabs?.height).toBe(3);

  doc.stockThickness = 20;
  evaluate(doc);
  expect(doc.operations[0].tabs?.height).toBe(5);
  expect(undo.operations?.[0].tabs?.height).toBe(3);
  doc.restore(undo);
  expect(doc.operations[0].tabs?.height).toBe(3);
});

test("a depth that names a board is kept through the copy a worker is sent", () => {
  const { doc } = twoBoards();
  doc.operations[0].paramExprs = { depth: "-board2 / 2" };
  evaluate(doc);
  for (const k of [0, 1]) {
    const back = new CADDocument({ width: 10, height: 10 });
    applyFile(back, JSON.parse(JSON.stringify(serializeDoc(sheetDocument(doc, k), "s"))));
    expect(deepest(generateGCode(back.operations, back))).toBeCloseTo(-3, 3);
  }
});

test("a thickness typed for the box, not taken from the stock, still cuts the bottom at its own", () => {
  const doc = job();
  runGenerator(doc, gen, { ...BOX, bottomBoard: 1, bottomThickness: 6 }, { createOps: true });
  evaluate(doc);
  const { programs } = postPrograms(doc, "box");
  expect(programs.map((p) => deepest(p.gcode))).toEqual([-12, -6]);
});

test("a sliding-lid box puts its bottom on the thinner board and its lid on the stock", () => {
  const doc = job();
  const out = runGenerator(
    doc,
    findGenerator("sliding-box")!,
    { length: 150, width: 90, height: 60, thickness: 6, bottomBoard: 1, bottomThickness: 3 },
    { createOps: true },
  );
  expect(doc.boards.map((b) => b.thickness)).toEqual([3]);
  const on = listParts(doc).flatMap((r) => r.parts.map((p) => [r.name, p.board?.thickness ?? 0]));
  expect(on.filter(([, th]) => th === 3)).toHaveLength(1);
  expect(on).toHaveLength(6);
  expect(out.fits).toBe(true);
});

test("Z zero on the bed is this board's thickness down, not the stock's", () => {
  const { doc } = twoBoards();
  doc.origin.z = "bed";
  const other = sheetDocument(doc, 1);
  const z = [...generateGCode(other.operations, other).matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1]));
  expect(Math.min(...z)).toBeCloseTo(0, 3);
});

test("the CLI and the agent route post a program for each board, and say a typed depth is too deep", () => {
  const { doc } = twoBoards();
  const { programs } = postPrograms(doc, "drawer");
  expect(programs.map((p) => p.name)).toEqual(["drawer-sheet1-of-2-12mm.nc", "drawer-sheet2-of-2-6mm.nc"]);
  expect(programs.map((p) => deepest(p.gcode))).toEqual([-12, -6]);
  expect(programs.flatMap((p) => p.lint).filter((f) => f.severity === "error")).toEqual([]);

  doc.operations[0].paramExprs = undefined;
  doc.operations[0].depth = -12;
  const typed = postPrograms(doc, "drawer").programs;
  expect(typed[0].lint.filter((f) => f.severity === "error")).toEqual([]);
  expect(typed[1].lint.map((f) => f.code)).toContain("over-deep");
});

test("a sheet with nothing to cut is no program, and a shape on no sheet is said", () => {
  const { doc, thin } = twoBoards();
  thin.translate({ x: 0, y: 3000 });
  expect(offEverySheet(doc, doc.operations)).toEqual([thin.id]);
  const { programs, warnings } = postPrograms(doc, "drawer");
  expect(programs).toHaveLength(1);
  expect(warnings.join()).toMatch(/1 shape.*no sheet/);
});

test("facing the stock does not face the other board", () => {
  const { doc } = twoBoards();
  doc.operations.push({ ...makeOperation("face", []), depth: -1 });
  expect(sheetDocument(doc, 0).operations.map((o) => o.type)).toEqual(["profile", "face"]);
  expect(sheetDocument(doc, 1).operations.map((o) => o.type)).toEqual(["profile"]);
});

test("one part cut again is cut at its own board's thickness", () => {
  const { doc, thin } = twoBoards();
  const part = listParts(doc).flatMap((r) => r.parts).find((p) => p.outlineIds.includes(thin.id))!;
  expect(boardOfPart(doc, part)?.id).toBe("board2");
  const copy = partDocument(doc, part, 10);
  expect(copy.stockThickness).toBe(6);
  expect(deepest(generateGCode(copy.operations, copy))).toBeCloseTo(-6, 3);
});

test("a board's own material sets its feeds, on its own program only", () => {
  const { doc, board, op } = twoBoards();
  doc.tools.push({
    ...DEFAULTS,
    id: "em",
    name: '1/4" end mill',
    toolType: "end-mill",
    diameter: 6.35,
    unit: "in",
    flutes: 2,
    feedrate: 1234,
  } as never);
  op.toolId = "em";
  board.material = "plastic";
  const [main, other] = [sheetDocument(doc, 0), sheetDocument(doc, 1)];
  expect(main.tools[0].feedrate).toBe(1234);
  expect(other.tools[0].feedrate).not.toBe(1234);
  expect(doc.tools[0].feedrate).toBe(1234);
});

test("boards are saved, loaded, undone and cleared", () => {
  const { doc, board } = twoBoards();
  board.sheets = { count: 2, gap: 50 };
  board.material = "softwood";
  const file = JSON.parse(JSON.stringify(serializeDoc(doc, "x")));
  const back = new CADDocument({ width: 10, height: 10 });
  applyFile(back, file);
  expect(back.boards).toEqual(doc.boards);
  const snap = back.snapshot();
  back.boards[0].thickness = 99;
  back.boards[0].sheets!.count = 9;
  back.restore(snap);
  expect(back.boards).toEqual(doc.boards);
  back.clear();
  expect(back.boards).toEqual([]);
  expect("boards" in serializeDoc(job(), "x")).toBe(false);
});

test("a damaged board is repaired and said, or dropped", () => {
  const { doc } = twoBoards();
  const file = JSON.parse(JSON.stringify(serializeDoc(doc, "x")));
  file.boards[0].thickness = null;
  file.boards.push({ id: "board3", thickness: 3, x: 0, y: "?", width: 10, height: 10 });
  expect(damagedNumbers(file)).toEqual([{ where: "board2", field: "thickness" }]);
  const back = new CADDocument({ width: 10, height: 10 });
  applyFile(back, file);
  expect(back.boards.map((b) => b.id)).toEqual(["board2"]);
  expect(back.boards[0].thickness).toBeGreaterThan(0);
});

test("a new board takes no name a formula still uses, and claims nothing already drawn", () => {
  const doc = job();
  rect(doc, 60, 520, 100, 100); // set aside above the stock
  const op = cutOut(doc, []);
  op.paramExprs = { depth: "-board2" };
  const b = newBoard(doc, 6);
  expect(b.id).toBe("board3");
  adoptBoards(doc, [b]);
  expect(shapesOnBoard(doc, doc.boards[0])).toEqual([]);
});

test("a part put on a board goes with its holes to a free place, and back", () => {
  const { doc, thick, thin, board } = twoBoards();
  const hole = doc.add(new CircleEntity({ x: 150, y: 140 }, 10));
  const isThick = (p: { outlineIds: string[] }) => p.outlineIds.includes(thick.id);
  expect(putOnBoard(doc, isThick, board)?.tooBig).toEqual([]);
  expect(new Set(shapesOnBoard(doc, doc.boards[0]))).toEqual(new Set([thick.id, thin.id, hole.id]));
  const [a, b, h] = [thick, thin, hole].map((e) => doc.entities.find((x) => x.id === e.id)!.bounds());
  const apart = a.max.x <= b.min.x || a.min.x >= b.max.x || a.max.y <= b.min.y || a.min.y >= b.max.y;
  expect(apart).toBe(true);
  expect([h.min.x - a.min.x, h.min.y - a.min.y]).toEqual([40, 30]);

  putOnBoard(doc, isThick, null);
  expect(shapesOnBoard(doc, doc.boards[0])).toEqual([thin.id]);
  expect(sheetRects(doc)).toHaveLength(2);
});

test("a full board gets a second sheet; a part bigger than a sheet is refused", () => {
  const doc = job();
  const board: Board = { ...newBoard(doc, 6), width: 120, height: 120 };
  adoptBoards(doc, [board]);
  const parts = [rect(doc, 60, 60, 100, 100), rect(doc, 200, 60, 100, 100), rect(doc, 320, 60, 130, 100)];
  const report = putOnBoard(doc, () => true, doc.boards[0])!;
  expect(report.tooBig.map((p) => p.outlineIds[0])).toEqual([parts[2].id]);
  expect(doc.boards[0].sheets?.count).toBe(2);
  expect(shapesOnBoard(doc, doc.boards[0])).toHaveLength(2);
  expect(putOnBoard(doc, (p) => p.outlineIds.includes(parts[2].id), doc.boards[0])).toBeNull();
});

test("stock that grows into a board moves it up with what is on it", () => {
  const { doc, thin, thick } = twoBoards();
  const third = newBoard(doc, 3);
  adoptBoards(doc, [third]);
  const on3 = rect(doc, third.x + 20, third.y + 20, 40, 40);
  doc.stockRect = { x: 50, y: 50, width: 600, height: 900 };
  const at = thick.bounds().min.y;
  keepBoardsClear(doc);
  expect(shapesOnBoard(doc, doc.boards[0])).toEqual([thin.id]);
  expect(shapesOnBoard(doc, doc.boards[1])).toEqual([on3.id]);
  expect(thick.bounds().min.y).toBe(at);
  const tops = sheetRects(doc).map((s) => [s.y, s.y + s.height]);
  expect(tops[1][0]).toBeGreaterThan(tops[0][1]);
  expect(tops[2][0]).toBeGreaterThan(tops[1][1]);
});

// --- box generators ----------------------------------------------------------

const gen = findGenerator("finger-box")!;
const BOX = { length: 200, width: 150, height: 80, thickness: T };

function drawer(more: Record<string, number> = { bottomBoard: 1, bottomThickness: 6 }) {
  const doc = job();
  const out = runGenerator(doc, gen, { ...BOX, ...more }, { createOps: true, paramExprs: { thickness: "stock" } });
  evaluate(doc);
  const id = (k: string) => out.feature.keyIds![k];
  const box = (k: string) => doc.entities.find((e) => e.id === id(k))!.bounds();
  const on = (k: string) => {
    const s = sheetRects(doc).find(
      ({ x, y, width, height }) =>
        box(k).min.x >= x && box(k).max.x <= x + width && box(k).min.y >= y && box(k).max.y <= y + height,
    );
    return s ? (s.board?.thickness ?? doc.stockThickness) : null;
  };
  return { doc, feature: out.feature, on, box, fits: out.fits };
}
const WALLS = ["front-wall", "back-wall", "left-wall", "right-wall"];

test("a box with a 6 mm bottom puts it on a 6 mm board and leaves the walls on the stock", () => {
  const { doc, feature, on, fits, box } = drawer();
  expect(fits).toBe(true);
  expect(doc.boards.map((b) => [b.id, b.thickness])).toEqual([["board2", 6]]);
  expect(on("bottom")).toBe(6);
  expect(WALLS.map(on)).toEqual([12, 12, 12, 12]);
  expect(feature.paramExprs?.bottomThickness).toBe("board2");
  const groove = box("groove-front");
  expect(groove.max.y - groove.min.y).toBeCloseTo(6, 6);
  const { programs } = postPrograms(doc, "box");
  expect(programs.map((p) => deepest(p.gcode))).toEqual([-12, -6]);
  expect(programs.flatMap((p) => p.lint).filter((f) => f.severity === "error")).toEqual([]);
});

test("a second box uses the same board, clear of the first one's bottom", () => {
  const { doc, feature, box } = drawer();
  const two = runGenerator(doc, gen, { ...BOX, height: 30, bottomBoard: 1, bottomThickness: 6 });
  expect(doc.boards).toHaveLength(1);
  expect(shapesOnBoard(doc, doc.boards[0]).sort()).toEqual(
    [feature.keyIds!.bottom, two.feature.keyIds!.bottom].sort(),
  );
  const b = doc.entities.find((e) => e.id === two.feature.keyIds!.bottom)!.bounds();
  expect(b.min.x >= box("bottom").max.x || b.min.y >= box("bottom").max.y).toBe(true);
  // Neither the walls of the first nor the gap up to its bottom counts as taken.
  expect(two.fits).toBe(true);
});

test("a bottom as thick as the walls stays on the stock", () => {
  expect(drawer({}).doc.boards).toEqual([]);
  expect(drawer({ bottomBoard: 1, bottomThickness: T }).doc.boards).toEqual([]);
});

test("changing the board's thickness redraws the grooves for it", () => {
  const { doc, on, box } = drawer();
  doc.boards[0].thickness = 9;
  regenerateStaleFeatures(doc);
  expect(box("groove-front").max.y - box("groove-front").min.y).toBeCloseTo(9, 6);
  expect(on("bottom")).toBe(9);
  // Even when that makes it as thick as the stock: it is still that board.
  doc.boards[0].thickness = T;
  regenerateStaleFeatures(doc);
  expect(shapesOnBoard(doc, doc.boards[0])).toHaveLength(1);
});

test("typing another thickness in Edit changes the bottom's board; it does not leave one behind", () => {
  const { doc, feature, on } = drawer();
  const edit = (params: Record<string, number>) =>
    regenerateFeature(doc, feature.id, { ...params }, { paramExprs: { thickness: "stock" } });
  edit({ bottomThickness: 9 });
  expect(doc.boards.map((b) => [b.id, b.thickness])).toEqual([["board2", 9]]);
  expect(on("bottom")).toBe(9);
  edit({ bottomBoard: 0 });
  expect(doc.boards).toEqual([]);
  expect(on("bottom")).toBe(12);
  edit({ bottomBoard: 1, bottomThickness: 4 });
  expect(doc.boards.map((b) => b.thickness)).toEqual([4]);
  expect(on("bottom")).toBe(4);
});

test("a board something else is cut from keeps its thickness, and the bottom moves off it", () => {
  const { doc, feature, on } = drawer();
  const shelf = rect(doc, doc.boards[0].x + 400, doc.boards[0].y + 250, 50, 50);
  regenerateFeature(doc, feature.id, { bottomThickness: 9 }, { paramExprs: { thickness: "stock" } });
  expect(doc.boards.map((b) => b.thickness)).toEqual([6, 9]);
  expect(on("bottom")).toBe(9);
  expect(shapesOnBoard(doc, doc.boards[0])).toEqual([shelf.id]);
});

test("a bottom dragged onto the stock goes back to its board when the box is rebuilt", () => {
  const { doc, feature, on } = drawer();
  const bottom = doc.entities.find((e) => e.id === feature.keyIds!.bottom)!;
  const wall = doc.entities.find((e) => e.id === feature.keyIds!["left-wall"])!;
  wall.translate({ x: 5, y: 0 }); // the layout has been touched, so parts keep their places
  bottom.translate({ x: 0, y: 60 - bottom.bounds().min.y });
  expect(on("bottom")).toBe(12);
  regenerateFeature(doc, feature.id, { height: 70 });
  expect(on("bottom")).toBe(6);
});

test("a bottom that grew past its sheet is reported, one inside it is not", () => {
  const { doc, feature } = drawer();
  const ids = [[feature.keyIds!.bottom]];
  expect(crowdedParts(doc, ids)).toEqual([]);
  doc.boards[0].width = 100;
  expect(crowdedParts(doc, ids)).toEqual(ids);
});

// The worker that writes the program gets the sheet as a FILE, and opening a file
// redraws what its formulas no longer agree with. On a 6 mm board `stock` is 6,
// so the whole box was drawn again for 6 mm walls, and the bottom cut 600 mm away.
const asSent = (doc: CADDocument) => {
  const back = new CADDocument({ width: 10, height: 10 });
  applyFile(back, JSON.parse(JSON.stringify(serializeDoc(doc, "sent"))));
  return back;
};
const drawn = (doc: CADDocument) => doc.entities.map((e) => [e.id, e.bounds()]);

test("what the worker is sent is the sheet as drawn, not the box drawn again", () => {
  const { doc } = drawer();
  for (const k of [0, 1]) {
    const sheet = sheetDocument(doc, k);
    expect(sheet.operations.length).toBeGreaterThan(0);
    expect(drawn(asSent(sheet))).toEqual(drawn(sheet));
    expect(generateGCode(asSent(sheet).operations, asSent(sheet))).toBe(
      generateGCode(sheet.operations, sheet),
    );
  }
  const bottom = listParts(doc).find((r) => r.name === "Bottom")!.parts[0];
  const alone = partDocument(doc, bottom, 10);
  expect(drawn(asSent(alone))).toEqual(drawn(alone));
});

test("a pattern spaced by the stock's thickness keeps its spacing on a thinner board", () => {
  const doc = job();
  adoptBoards(doc, [newBoard(doc, 6)]);
  const [b] = doc.boards;
  const hole = doc.add(new CircleEntity({ x: b.x + 50, y: b.y + 50 }, 3));
  createLinearPattern(doc, [hole.id], {
    countX: 3,
    countY: 1,
    spacingX: T,
    spacingY: 0,
    spacingXExpr: "stock",
  });
  cutOut(doc, [hole.id]);
  const sheet = sheetDocument(doc, 1);
  expect(sheet.entities.filter((e) => e.type === "circle")).toHaveLength(3);
  expect(drawn(asSent(sheet))).toEqual(drawn(sheet));
});

test("a table sized by the stock is cut again as drawn, not at the size of its piece", () => {
  const doc = job();
  runGenerator(
    doc,
    findGenerator("spoilboard-grid")!,
    { gridWidth: 560, gridHeight: 360 },
    { createOps: true, paramExprs: { gridWidth: "stock_width - 40", gridHeight: "stock_height - 40" } },
  );
  evaluate(doc);
  const [part] = listParts(doc).flatMap((r) => r.parts);
  const alone = partDocument(doc, part, 10);
  expect(drawn(asSent(alone))).toEqual(drawn(alone));
});
