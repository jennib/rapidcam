// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { disclaimerAccepted, recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import type { CamExportService } from "../src/ui/camBar/camExportService";
import { closeAllModals } from "../src/ui/modal";

/**
 * The safety notice moved from app launch to the first time a program leaves the app.
 * That move is only safe if EVERY way out asks. Each button's entry point is driven here
 * on a profile that has not agreed: declining must stop it before any program is made,
 * and agreeing must let it carry on. The control for each is the agreed profile, where the
 * same call goes straight through without drawing the notice.
 *
 * The program itself is not the subject, so "a program was made" is read off the worker
 * stand-in, and the sender stand-in records what reached a machine.
 */

const { posted, sent } = vi.hoisted(() => ({
  posted: [] as number[],
  sent: [] as string[],
}));
vi.mock("../src/ui/busy", () => ({
  busyOn: () => {},
  busyOff: () => {},
  nextPaint: async () => {},
}));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/senderDialog", () => ({
  showSenderDialog: (cb: (app: string) => void) => {
    sent.push("dialog");
    cb("gSender");
  },
}));
vi.mock("../src/io/gsender", () => ({
  sendToGsender: async () => ({ ok: true }),
}));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  return {
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) => {
      posted.push(ops.length);
      return gcode.generateGCode(ops, doc, opts);
    },
    generateRotaryProgramInWorker: async () => {
      throw new Error("not in this test");
    },
    generateFlipProgramsInWorker: async () => {
      throw new Error("not in this test");
    },
    generateInlayProgramsInWorker: async () => {
      throw new Error("not in this test");
    },
  };
});

function oneOpDoc(): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = 10;
  const id = doc.add(new CircleEntity({ x: 50, y: 50 }, 25)).id;
  doc.operations = [
    {
      id: "op0",
      name: "profile",
      type: "profile",
      side: "outside",
      entityIds: [id],
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -2,
      stepdown: 2,
      stepover: 0.4,
    } as CAMOperation,
  ];
  return doc;
}

async function service(): Promise<CamExportService> {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  return new CamExportService({ doc: oneOpDoc() });
}

const notice = () => document.querySelector<HTMLElement>(".disclaimer-backdrop");

/** Each way a program leaves through the export service, as its button calls it. */
const exits: [string, (svc: CamExportService) => Promise<void>, () => number][] = [
  ["Generate G-code (whole job)", (svc) => svc.generate(), () => posted.length],
  ["Export selected", (svc) => svc.exportSelected(new Set(["op0"])), () => posted.length],
  ["Export one toolpath", (svc) => svc.exportSingleOp(svc["doc"].operations[0], 0), () => posted.length],
  ["Send to machine", (svc) => svc.sendToMachine(), () => sent.length],
  ["Send selected", (svc) => svc.sendSelected(new Set(["op0"])), () => sent.length],
];

// The machine question that follows the notice (ui/machineSetupDialog.ts) answered,
// as a person who has exported before would have: this file is about the notice.
// test/machineSetup.test.ts drives the question itself.
beforeEach(() => {
  setPostFor("mill", "grbl");
  setHasToolChanger(true);
});

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
  localStorage.clear();
  posted.length = 0;
  sent.length = 0;
});

describe("every export and send asks for the safety agreement first", () => {
  it.each(exits)("%s: Cancel stops it before any program is made", async (_name, run, made) => {
    const svc = await service();
    const done = run(svc);
    await vi.waitFor(() => expect(notice()).not.toBeNull());
    expect(made()).toBe(0);

    document.querySelector<HTMLButtonElement>(".disclaimer-cancel")!.click();
    await done;
    expect(made()).toBe(0);
    expect(disclaimerAccepted()).toBe(false);
  });

  it.each(exits)("%s: agreeing lets it carry on", async (_name, run, made) => {
    const svc = await service();
    void run(svc);
    await vi.waitFor(() => expect(notice()).not.toBeNull());

    const box = document.querySelector<HTMLInputElement>(".disclaimer-check")!;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    document.querySelector<HTMLButtonElement>(".disclaimer-agree")!.click();

    await vi.waitFor(() => expect(made()).toBeGreaterThan(0));
    expect(disclaimerAccepted()).toBe(true);
  });

  it.each(exits)("%s: once agreed, goes straight through without the notice (the control)", async (_name, run, made) => {
    recordDisclaimerAccepted();
    const svc = await service();
    void run(svc);
    await vi.waitFor(() => expect(made()).toBeGreaterThan(0));
    expect(notice()).toBeNull();
  });
});

describe("the desktop app's post_gcode", () => {
  it("refuses until agreed, and puts the notice up in the window for the person to answer", async () => {
    const { ProjectManager } = await import("../src/io/projectManager");
    const post = ProjectManager.prototype.postCurrentFile;
    await expect(post.call({} as never)).rejects.toThrow(/safety notice/);
    expect(notice()).not.toBeNull();
  });
});
