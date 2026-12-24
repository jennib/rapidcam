// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { adoptBoards, newBoard } from "../src/cam/boards";
import { defaultFlipSettings } from "../src/cam/flip";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setMotion, setPostFor } from "../src/core/prefs";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * The warning that a feed is above the machine's top speed (feedAboveMachine.test.ts),
 * where the person meets it: in the export window, on every program that has such a
 * feed, and in the question asked before a program is sent.
 */

const asked = vi.hoisted(() => [] as string[]);
vi.mock("../src/ui/busy", () => ({ busyOn() {}, busyOff() {}, nextPaint: async () => {} }));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/toast", () => ({ toast() {} }));
vi.mock("../src/ui/modal", async (original) => ({
  ...(await original<typeof import("../src/ui/modal")>()),
  confirmDialog: async (o: { message: string }) => {
    asked.push(o.message);
    return false;
  },
}));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  const flip = await import("../src/cam/flip");
  return {
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) =>
      gcode.generateGCode(ops, doc, opts),
    generateFlipProgramsInWorker: async (doc: CADDocument, opts: object) =>
      flip.generateFlipPrograms(doc, opts),
    generateInlayProgramsInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) =>
      gcode.generateInlayPrograms(ops, doc, opts),
  };
});

const FAST = 4000;
const op = (name: string, id: string, over: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    ...DEFAULTS,
    id: name,
    name,
    type: "pocket",
    side: "inside",
    diameter: 6,
    stepdown: 3,
    depth: -3,
    safeZ: 5,
    feedrate: FAST,
    plungeRate: 500,
    entityIds: [id],
    ...over,
  }) as CAMOperation;

const board = (width: number, height: number) => {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 18;
  return doc;
};
const square = (doc: CADDocument, x: number, y: number) =>
  doc.add(new RectEntity({ x, y }, { x: x + 40, y: y + 40 })).id;

/** Each kind of job, and the toolpath with the fast feed in each of its programs. */
const JOBS: Record<string, { programs: string[]; make: () => CADDocument }> = {
  "one program": {
    programs: ["Only pocket"],
    make: () => {
      const doc = board(200, 120);
      doc.operations = [op("Only pocket", square(doc, 20, 40))];
      return doc;
    },
  },
  "two boards": {
    programs: ["Thick pocket", "Thin pocket"],
    make: () => {
      const doc = board(400, 300);
      doc.stockRect = { x: 0, y: 0, width: 400, height: 300 };
      const thin = newBoard(doc, 6);
      adoptBoards(doc, [thin]);
      doc.operations = [
        op("Thick pocket", square(doc, 50, 50)),
        op("Thin pocket", square(doc, thin.x + 50, thin.y + 50)),
      ];
      return doc;
    },
  },
  "two sides": {
    programs: ["Top pocket", "Bottom pocket"],
    make: () => {
      const doc = board(200, 120);
      doc.operations = [
        op("Top pocket", square(doc, 20, 40)),
        op("Bottom pocket", square(doc, 140, 40), { face: "bottom" }),
      ];
      doc.flip = defaultFlipSettings(doc);
      return doc;
    },
  },
  "an inlay": {
    programs: ["Star", "Star"],
    make: () => {
      const doc = board(200, 200);
      doc.operations = [
        op("Star", square(doc, 80, 80), { type: "inlay", toolType: "v-bit", vAngle: 60 }),
      ];
      return doc;
    },
  },
};

async function serviceFor(doc: CADDocument) {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  return new CamExportService({ doc, getProjectName: () => "Tray" });
}

/** What the window says of each program: its own tab, and the box above that is for them all. */
async function windowFor(doc: CADDocument): Promise<string[]> {
  void (await serviceFor(doc)).generate();
  await vi.waitFor(() => expect(document.querySelector(".export-pane")).not.toBeNull());
  const all = document.querySelector(".export-shared")?.textContent ?? "";
  return [...document.querySelectorAll(".export-pane")].map((p) => `${all}\n${p.textContent}`);
}

const warning = (name: string) => new RegExp(`${name}[^\\n]*F${FAST}|F${FAST}[^\\n]*${name}`);

beforeEach(() => {
  localStorage.clear();
  recordDisclaimerAccepted();
  setPostFor("mill", "grbl");
  setHasToolChanger(true);
  asked.length = 0;
});
afterEach(() => document.body.replaceChildren());

describe.each(Object.entries(JOBS))("the export window for %s", (_, { programs, make }) => {
  test("warns on every program with a feed the machine cannot reach", async () => {
    setMotion({ rapidXY: 3000 });
    const said = await windowFor(make());
    expect(said).toHaveLength(programs.length);
    for (const [i, name] of programs.entries()) {
      expect(said[i], name).toMatch(warning(name));
      expect(said[i], name).toContain("3000 mm/min");
    }
  });

  test("says nothing of it on a machine that is fast enough", async () => {
    setMotion({ rapidXY: 5000 });
    const said = await windowFor(make());
    expect(said).toHaveLength(programs.length);
    for (const text of said) expect(text).not.toContain(`F${FAST}`);
  });
});

test("the question before a program is sent says it too", async () => {
  const doc = JOBS["one program"].make();
  const { generateGCode } = await import("../src/cam/gcode");
  const program = generateGCode(doc.operations, doc);
  const service = await serviceFor(doc);
  setMotion({ rapidXY: 5000 });
  await service.preflight(program);
  expect(asked.join("\n")).not.toContain(`F${FAST}`);
  setMotion({ rapidXY: 3000 });
  expect(await service.preflight(program)).toBe(false);
  expect(asked.at(-1)).toMatch(warning("Only pocket"));
});
