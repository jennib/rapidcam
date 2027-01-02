// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { adoptBoards, newBoard } from "../src/cam/boards";
import { defaultFlipSettings } from "../src/cam/flip";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { ASK_AFTER_MS, partToAskAbout } from "../src/core/partQuestion";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * Every way a program leaves the app is remembered, so its part can be asked about
 * later (core/partQuestion.ts): files, several files in one, and sends. A route that
 * forgot would just never be asked about, and the answers would be about the others.
 */

const world = vi.hoisted(() => ({
  analytics: true,
  sendOk: true,
  sends: 0,
  /** What the person answers in the export window, and to every other box. */
  yes: true,
  confirms: true,
}));
vi.mock("../src/analytics", () => ({
  analyticsRunning: () => world.analytics,
  track() {},
  captureError() {},
}));
vi.mock("../src/ui/busy", () => ({ busyOn() {}, busyOff() {}, nextPaint: async () => {} }));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/senderDialog", () => ({
  showSenderDialog: (cb: (app: string) => void) => cb("gSender"),
}));
vi.mock("../src/io/gsender", () => ({
  sendToGsender: async () => {
    world.sends++;
    return world.sendOk ? { ok: true } : { ok: false, error: "not running" };
  },
}));
vi.mock("../src/ui/toast", () => ({ toast() {} }));
vi.mock("../src/ui/sharePrompt", () => ({ maybeShowSharePrompt() {} }));
vi.mock("../src/ui/modal", () => ({
  registerModal: () => () => {},
  confirmDialog: async () => world.confirms,
  choiceDialog: async (o: { choices: { value: string }[] }) => o.choices[0].value,
}));
vi.mock("../src/ui/exportPreviewDialog", async (original) => ({
  ...(await original<typeof import("../src/ui/exportPreviewDialog")>()),
  openExportPreview: async () => world.yes,
  openExportPreviews: async () => world.yes,
}));
vi.mock("../src/io/zip", () => ({ zipStore: () => new Uint8Array() }));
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

const op = (id: string, over: Partial<CAMOperation>): CAMOperation =>
  ({
    ...DEFAULTS,
    id,
    name: id,
    type: "pocket",
    side: "inside",
    diameter: 6,
    stepdown: 3,
    depth: -3,
    safeZ: 5,
    ...over,
  }) as CAMOperation;

/** A tray: two pockets and a cut-out. */
function tray() {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 12;
  const a = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 100, y: 100 })).id;
  const b = doc.add(new RectEntity({ x: 160, y: 40 }, { x: 220, y: 100 })).id;
  doc.operations = [
    op("one", { entityIds: [a] }),
    op("two", { entityIds: [b] }),
    op("out", { type: "profile", side: "outside", entityIds: [a] }),
  ];
  return doc;
}

async function service(doc: CADDocument, name = "Tray") {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  return new CamExportService({ doc, getProjectName: () => name });
}
const remembered = () => partToAskAbout(Date.now() + ASK_AFTER_MS);

beforeEach(() => {
  localStorage.clear();
  recordDisclaimerAccepted();
  setPostFor("mill", "grbl");
  setPostFor("laser", "grbl-dynamic");
  setHasToolChanger(true);
  Object.assign(world, { analytics: true, sendOk: true, sends: 0, yes: true, confirms: true });
});

describe("to a file", () => {
  test("the whole job: its name, and what kind of job it was", async () => {
    await (await service(tray())).generate();
    expect(remembered()).toMatchObject({
      name: "Tray",
      facts: {
        operations: ["pocket", "profile"],
        operation_count: 3,
        machine: "mill",
        post: "grbl",
        to: "file",
        app_version: __APP_VERSION__,
      },
    });
    expect(remembered()!.facts).not.toHaveProperty("two_sided");
  });

  test("some of the toolpaths, and one of them, count what was in the file", async () => {
    const doc = tray();
    const s = await service(doc);
    await s.exportSelected(new Set(["one", "out"]));
    expect(remembered()!.facts).toMatchObject({ operations: ["pocket", "profile"], operation_count: 2 });
    await s.exportSingleOp(doc.operations[2], 2);
    expect(remembered()!.facts).toMatchObject({ operations: ["profile"], operation_count: 1 });
  });

  test("two sides", async () => {
    const doc = tray();
    doc.flip = defaultFlipSettings(doc);
    doc.operations[1].face = "bottom";
    await (await service(doc)).generate();
    expect(remembered()!.facts).toMatchObject({ two_sided: true, operation_count: 3 });
  });

  test("an inlay", async () => {
    const doc = tray();
    doc.operations = [
      op("star", { type: "inlay", entityIds: doc.operations[0].entityIds, toolType: "v-bit", vAngle: 60 }),
    ];
    await (await service(doc)).generate();
    expect(remembered()!.facts.operations).toEqual(["inlay"]);
  });

  test("several boards", async () => {
    const doc = tray();
    const board = newBoard(doc, 6);
    adoptBoards(doc, [board]);
    const thin = doc.add(
      new RectEntity({ x: board.x + 30, y: board.y + 30 }, { x: board.x + 90, y: board.y + 90 }),
    );
    doc.operations.push(op("thin", { entityIds: [thin.id] }));
    await (await service(doc)).generate();
    expect(remembered()!.facts.operation_count).toBe(4);
  });

  test("a laser's own file format", async () => {
    setPostFor("laser", "ruida");
    const doc = tray();
    doc.machineKind = "laser";
    doc.operations = [
      op("cut", { type: "laser-cut" as CAMOperation["type"], entityIds: doc.operations[0].entityIds }),
    ];
    await (await service(doc)).generate();
    expect(remembered()!.facts).toMatchObject({ machine: "laser", post: "ruida" });
  });

  test("not when the person backs out of the export", async () => {
    world.yes = false;
    await (await service(tray())).generate();
    expect(remembered()).toBeNull();
  });
});

describe("to a sender", () => {
  const send = async (doc: CADDocument) => {
    await (await service(doc)).sendToMachine();
    // The sender dialog calls back; the send itself is not awaited.
    await new Promise((r) => setTimeout(r, 50));
  };

  test("sent: which one it went to", async () => {
    await send(tray());
    await vi.waitFor(() => expect(remembered()).not.toBeNull());
    expect(remembered()!.facts).toMatchObject({ to: "gSender", operation_count: 3 });
  });

  test("not sent, and saved as a file instead: a file", async () => {
    world.sendOk = false;
    await send(tray());
    await vi.waitFor(() => expect(remembered()).not.toBeNull());
    expect(remembered()!.facts.to).toBe("file");
  });

  test("not sent, and not saved either: it never left", async () => {
    Object.assign(world, { sendOk: false, confirms: false });
    await send(tray());
    await vi.waitFor(() => expect(world.sends).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(remembered()).toBeNull();
  });

  test("the two sides of a job, and an inlay's two boards", async () => {
    const flipped = tray();
    flipped.flip = defaultFlipSettings(flipped);
    flipped.operations[1].face = "bottom";
    await send(flipped);
    await vi.waitFor(() => expect(remembered()?.facts).toMatchObject({ to: "gSender", two_sided: true }));

    localStorage.clear();
    recordDisclaimerAccepted();
    setPostFor("mill", "grbl");
    setHasToolChanger(true);
    const star = tray();
    star.operations = [
      op("star", { type: "inlay", entityIds: star.operations[0].entityIds, toolType: "v-bit", vAngle: 60 }),
    ];
    await send(star);
    await vi.waitFor(() => expect(remembered()?.facts).toMatchObject({ to: "gSender", operations: ["inlay"] }));
  });
});

test("a project nobody named has no name here either", async () => {
  await (await service(tray(), "Untitled")).generate();
  expect(remembered()!.name).toBeNull();
});

test("a plugin's controller is not named", async () => {
  const doc = tray();
  const s = await service(doc);
  setPostFor("mill", "plugin:someone/their-machine");
  // Straight to the last step: a program for a plugin needs the plugin.
  s["programLeft"](doc.operations);
  expect(remembered()!.facts.post).toBe("plugin");
});

test("with analytics off nothing is kept: there will be no question", async () => {
  world.analytics = false;
  await (await service(tray())).generate();
  expect(remembered()).toBeNull();
});
