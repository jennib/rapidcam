// @vitest-environment happy-dom
/**
 * Grain and names where a person meets them: the parts list, the cut list, the
 * Nest dialog, and the notes on the canvas. What grain means is
 * test/partGrain.test.ts's; where an engraved name goes is test/partLabels.test.ts's.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { registerBundledFonts } from "../cli/core";
import { applyNest, nestItemsOf, partsMovedRigidly, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { grainTurns, listParts } from "../src/cam/parts";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { engravePartNames, partLabels } from "../src/generators/partLabels";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { cutListText } from "../src/ui/cutList";
import { DesignTreePanel } from "../src/ui/designTree";
import { leftOverNotes, openRenestDialog } from "../src/ui/nestDialog";
import { noteMoved, type PartNote, partNotes, placeNote } from "../src/view/partNotes";

beforeAll(() => registerBundledFonts());
beforeEach(() => localStorage.clear());
afterEach(() => {
  document.body.innerHTML = "";
});

const flush = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

const board = (width = 3000, height = 3000) => {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 18;
  return doc;
};
const rect = (doc: CADDocument, x: number, y: number, w: number, h: number, name?: string) => {
  const e = doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
  if (name) e.name = name;
  return e;
};
const cabinet = () => {
  const doc = board(6000, 6000);
  runGenerator(
    doc,
    GENERATORS["cabinet-shelf"],
    { height: 900, depth: 250, shelfWidth: 740, shelfCount: 1 },
    { createOps: true },
  );
  return doc;
};

function tree(doc: CADDocument) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const pushHistory = vi.fn();
  new DesignTreePanel({
    container: host,
    doc,
    onHoverEntity: () => {},
    onHoverDimension: () => {},
    onHoverConstraint: () => {},
    pushHistory,
    onDeleteSelection: () => {},
  }).setOpen(true);
  const row = (i: number) => host.querySelectorAll<HTMLElement>(".tree-part-row")[i];
  const grain = (i: number) => row(i).querySelector<HTMLButtonElement>(".tree-grain-btn");
  return { host, pushHistory, row, grain };
}

describe("the parts list", () => {
  test("the board on a row steps through length, width and none, one Undo each", async () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "Shelf");
    rect(doc, 0, 200, 300, 100, "Shelf");
    const { pushHistory, grain } = tree(doc);
    const seen: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      grain(0)!.click();
      await flush();
      seen.push(listParts(doc)[0].grain);
      expect(listParts(doc)[0].parts, "both of them").toHaveLength(2);
    }
    expect(seen).toEqual(["length", "width", null]);
    expect(pushHistory).toHaveBeenCalledTimes(3);
  });

  test("says which way it runs, and is not on a disc", async () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "Shelf").grain = "width";
    doc.add(new CircleEntity({ x: 600, y: 100 }, 50));
    const { grain } = tree(doc);
    expect(grain(0)!.title).toMatch(/along the width/);
    expect(grain(1)).toBeNull();
  });

  test("a rename changes the name engraved on the part", async () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "Shelf");
    engravePartNames(doc);
    const { row } = tree(doc);
    row(0).querySelector(".tree-label")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const box = row(0).querySelector("input")!;
    box.value = "Top shelf";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(partLabels(doc).map((e) => e.text)).toEqual(["Top shelf"]);
  });

  test("the right-click menu sets it too", async () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "Shelf");
    const { row } = tree(doc);
    row(0).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const item = [...document.querySelectorAll<HTMLElement>(".ctxmenu *")].find(
      (e) => e.children.length === 0 && /along the width/.test(e.textContent ?? ""),
    );
    expect(item, "control: the menu is up").toBeDefined();
    item!.click();
    expect(listParts(doc)[0].grain).toBe("width");
  });

  test("the cut list has a column for it only when a part has one", () => {
    const doc = board();
    const e = rect(doc, 0, 0, 300, 100, "Shelf");
    rect(doc, 0, 200, 200, 100, "Door");
    const cells = () => cutListText(doc, listParts(doc)).split("\n").map((l) => l.split("\t"));
    expect(cells()[0]).not.toContain("Grain along");
    e.grain = "length";
    const [head, shelf, door] = cells();
    const at = head.indexOf("Grain along");
    expect([shelf[at], door[at]]).toEqual(["Length", ""]);
  });
});

describe("the Nest dialog", () => {
  function open(doc: CADDocument) {
    openRenestDialog({ doc, pushHistory: () => {}, undo: () => {}, solve: () => {} });
    const dialog = document.querySelector<HTMLElement>(".tp-dialog")!;
    const sheetGrain = () =>
      [...dialog.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "x"));
    const inputs = () => dialog.querySelectorAll<HTMLInputElement>('input[type="text"]');
    const size = (w: number, h: number) => {
      inputs()[0].value = String(w);
      inputs()[1].value = String(h);
      inputs()[1].dispatchEvent(new Event("input"));
    };
    const go = async () => {
      dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
      await vi.waitFor(() => expect(document.querySelector(".tp-dialog")).toBeNull());
    };
    return { dialog, sheetGrain, size, go };
  }

  test("asks about the sheet's grain only when a part has one", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100);
    expect(open(doc).sheetGrain()).toBeUndefined();
  });

  test("starts on the sheet's long side, follows the size, and stops once it is set", () => {
    const { sheetGrain, size } = open(cabinet());
    size(1220, 610);
    expect(sheetGrain()!.value).toBe("x");
    size(610, 1220);
    expect(sheetGrain()!.value).toBe("y");
    sheetGrain()!.value = "none";
    sheetGrain()!.dispatchEvent(new Event("change"));
    size(1220, 610);
    expect(sheetGrain()!.value).toBe("none");
  });

  test("has none to start with on a plastic sheet", () => {
    const doc = cabinet();
    doc.material = "plastic";
    const { sheetGrain, size } = open(doc);
    size(1220, 610);
    expect(sheetGrain()!.value).toBe("none");
  });

  test("nests a cabinet with every board along the sheet, whichever way that is", async () => {
    for (const way of ["x", "y"] as const) {
      const doc = cabinet();
      const { size, sheetGrain, go } = open(doc);
      size(1000, 1000);
      sheetGrain()!.value = way;
      sheetGrain()!.dispatchEvent(new Event("change"));
      await go();
      const scan = scanParts(doc);
      // Along the sheet already: the turn each one still needs is none.
      expect([...grainTurns(doc, scan, way).turns.values()], way).toEqual(Array(5).fill([0, 180]));
      for (const v of scan.parts.flatMap((p) => p.outline.flat()))
        expect(v.y > 0 && v.y < 1000, "on a sheet").toBe(true);
    }
  });

  test("a part left off for its own grain is told apart from the other reasons", () => {
    const doc = board();
    rect(doc, 0, 0, 900, 250).grain = "length";
    rect(doc, 0, 1000, 2000, 2000).grain = "length";
    const scan = scanParts(doc);
    const along = grainTurns(doc, scan, "y");
    const res = nestParts(nestItemsOf(scan, doc, along.turns), {
      sheetW: 1220,
      sheetH: 610,
      spacing: 6,
      margin: 10,
      rotations: [0, 90, 180, 270],
    });
    const notes = leftOverNotes(res, false, along);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/^1 part .*grain running across/);
    expect(notes[1]).toMatch(/bigger than the sheet/);
    const skewed = { turns: new Map([["part1", []]]), skewed: new Set(["part1"]) };
    expect(leftOverNotes({ tooBig: ["part1"], fitsTurned: ["part1"], overflow: [] }, true, skewed)).toEqual([
      expect.stringMatching(/drawn at an angle/),
    ]);
  });
});

test("nested over and over, a cabinet is still five boards, grooves and all", () => {
  const doc = cabinet();
  const inEach = () => scanParts(doc).parts.map((p) => p.entityIds.length);
  const was = inEach();
  for (const sheet of ["x", "y", "x", "y"] as const) {
    const scan = scanParts(doc);
    const size = sheet === "x" ? { sheetW: 1220, sheetH: 610 } : { sheetW: 610, sheetH: 1220 };
    const res = nestParts(nestItemsOf(scan, doc, grainTurns(doc, scan, sheet).turns), {
      ...size,
      spacing: 7,
      margin: 10,
      rotations: [0, 90, 180, 270],
    });
    const at = { origin: { x: 0, y: 0 }, ...size, gap: 50 };
    const { expected } = applyNest(doc, scan, res.placements, at);
    expect(inEach(), sheet).toEqual(was);
    expect(partsMovedRigidly(doc, expected)).toBe(true);
  }
});

describe("the notes on the canvas", () => {
  test("a name and an arrow for each part that has one, and nothing on the rest", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "Shelf").grain = "width";
    rect(doc, 0, 200, 300, 120);
    const notes = partNotes(doc);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ name: "Shelf", grain: "across", at: { x: 150, y: 50 } });
  });

  test("not in the hole of a frame", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 200, "Frame");
    rect(doc, 40, 40, 220, 120);
    const { at } = partNotes(doc)[0];
    expect(at.x > 40 && at.x < 260 && at.y > 40 && at.y < 160).toBe(false);
  });

  test("a name that is engraved is not written over itself", () => {
    const doc = board();
    const e = rect(doc, 0, 0, 300, 100, "Shelf");
    engravePartNames(doc);
    expect(partLabels(doc), "control").toHaveLength(1);
    expect(partNotes(doc)).toEqual([]);
    e.grain = "length";
    const [note] = partNotes(doc);
    expect(note).toMatchObject({ name: null, grain: "along", at: { x: 150, y: 50 } });
    // Its arrow is under the letters, whatever the zoom, or it is not drawn.
    const label = partLabels(doc)[0].bounds();
    for (const scale of [0.3, 1, 5]) {
      const p = placeNote(note, { x: 0, y: 0 }, (q) => q, scale, () => 0);
      if (scale === 0.3) expect(p).toBeNull();
      else expect(p!.arrow!.down).toBeGreaterThan(((label.max.y - label.min.y) / 2) * scale + 4);
    }
  });

  test("goes along while its part is dragged", () => {
    const doc = board();
    const e = rect(doc, 0, 0, 300, 100, "Shelf");
    const [note] = partNotes(doc);
    e.translate({ x: 40, y: -15 });
    expect(noteMoved(note, e)).toEqual({ x: 40, y: -15 });
  });

  test("is dropped when it does not fit, the arrow before the name", () => {
    const note: PartNote = {
      entityId: "e",
      hungAt: { x: 0, y: 0 },
      at: { x: 0, y: 0 },
      angle: 0,
      length: 100,
      width: 50,
      name: "Shelf",
      under: null,
      grain: "along",
    };
    const at = (scale: number, over: Partial<PartNote> = {}) =>
      placeNote({ ...note, ...over }, { x: 0, y: 0 }, (p) => p, scale, () => 40);
    const shown = (p: ReturnType<typeof at>) => p && [p.textAt !== null, p.arrow !== null];
    expect(shown(at(2))).toEqual([true, true]);
    expect(shown(at(0.55))).toEqual([true, false]);
    expect(at(0.1)).toBeNull();
    // Beside each other, not on top of each other.
    const both = at(2)!;
    expect(both.arrow!.at - both.arrow!.half).toBeGreaterThan(both.textAt! + 20);
    // An arrow across a narrow part has to fit its width, not its length.
    expect(at(2, { grain: "across", width: 9 })).toBeNull();
  });
});
