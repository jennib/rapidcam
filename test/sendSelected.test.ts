// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFlipSettings, generateFlipPrograms } from "../src/cam/flip";
import { generateGCode } from "../src/cam/gcode";
import { generateRotaryProgram } from "../src/cam/klein";
import type { CAMOperation } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";

/**
 * Send to machine, for only the checked toolpaths.
 *
 * The whole-job send has three special routes — two-sided, inlay, rotary — and
 * two of them (flip, rotary) are built by the worker from the WHOLE document, not
 * from an op list. So a subset that reached them un-narrowed would quietly send
 * every toolpath. These pin that the subset is what reaches the machine, down the
 * plain route and down the worker's whole-document routes.
 */

// --- the sender, the dialogs and the worker, replaced -----------------------

const { sent, rotaryOps } = vi.hoisted(() => ({
  sent: [] as { name: string; gcode: string }[],
  rotaryOps: [] as (CAMOperation[] | undefined)[],
}));
// happy-dom never paints, so the busy label's wait-for-a-frame would never end.
vi.mock("../src/ui/busy", () => ({
  busyOn: () => {},
  busyOff: () => {},
  nextPaint: async () => {},
}));
// Nor can it render the thumbnail the program would carry.
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/senderDialog", () => ({
  showSenderDialog: (cb: (app: string) => void) => cb("gSender"),
}));
vi.mock("../src/io/gsender", () => ({
  sendToGsender: async (_url: string, name: string, gcode: string) => {
    sent.push({ name, gcode });
    return { ok: true };
  },
}));
vi.mock("../src/ui/modal", () => ({
  confirmDialog: async () => true,
  choiceDialog: async () => "both",
}));
// In-process stand-ins: the worker's own module is driven separately below.
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  const klein = await import("../src/cam/klein");
  return {
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) =>
      gcode.generateGCode(ops, doc, opts),
    generateRotaryProgramInWorker: async (doc: CADDocument, opts: object, ops?: CAMOperation[]) => {
      rotaryOps.push(ops);
      return klein.generateRotaryProgram(doc, opts);
    },
    generateFlipProgramsInWorker: async () => {
      throw new Error("not in this test");
    },
    generateInlayProgramsInWorker: async () => {
      throw new Error("not in this test");
    },
  };
});

function profileOp(id: string, entityIds: string[], opts: Partial<CAMOperation> = {}): CAMOperation {
  return {
    id,
    name: `profile ${id}`,
    type: "profile",
    side: "outside",
    entityIds,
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
    ...opts,
  };
}

/** Three circles, one profile each, far enough apart that each program is distinct. */
function threeOpDoc(): CADDocument {
  const doc = new CADDocument({ width: 300, height: 100 });
  doc.stockThickness = 10;
  const ids = [50, 150, 250].map((x) => doc.add(new CircleEntity({ x, y: 50 }, 25)).id);
  doc.operations = ids.map((id, i) => profileOp(`op${i}`, [id]));
  return doc;
}

/** The program with the volatile header lines (timestamps) taken out. */
function body(code: string): string {
  return code
    .split("\n")
    .filter((l) => !/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}/.test(l))
    .join("\n");
}

// --- the service: the button's path ------------------------------------------

describe("Send selected (the service)", () => {
  // A profile that has agreed to the safety notice, so a send goes straight through;
  // that the notice is asked for first is safetyAgreementAtExport.test.ts's subject.
  beforeEach(() => {
    recordDisclaimerAccepted();
    // The first export's machine question answered too; this file is about the subset.
    setPostFor("mill", "grbl");
    setHasToolChanger(true);
  });
  afterEach(() => {
    sent.length = 0;
    rotaryOps.length = 0;
  });

  async function service(doc: CADDocument) {
    const { CamExportService } = await import("../src/ui/camBar/camExportService");
    return new CamExportService({ doc });
  }

  it("sends only the checked toolpaths, in list order, named for the subset", async () => {
    const doc = threeOpDoc();
    const svc = await service(doc);
    // Checked out of order: the program follows the LIST, as Export selected does.
    await svc.sendSelected(new Set(["op2", "op0"]));
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    const [ op0, , op2 ] = doc.operations;
    expect(body(sent[0].gcode)).toBe(body(generateGCode([op0, op2], doc, svc.gcodeOpts())));
    expect(sent[0].name).toMatch(/selected-2/);
  });

  it("is a different program from Send to machine on the whole job (the control)", async () => {
    const doc = threeOpDoc();
    const svc = await service(doc);
    await svc.sendToMachine();
    await svc.sendSelected(new Set(["op1"]));
    await vi.waitFor(() => expect(sent).toHaveLength(2));

    expect(body(sent[0].gcode)).toBe(body(generateGCode(doc.operations, doc, svc.gcodeOpts())));
    expect(sent[0].name).toMatch(/_all_/);
    expect(body(sent[1].gcode)).toBe(body(generateGCode([doc.operations[1]], doc, svc.gcodeOpts())));
    expect(body(sent[1].gcode)).not.toBe(body(sent[0].gcode));
  });

  it("hands a rotary job's subset to the worker, not the whole document", async () => {
    const doc = threeOpDoc();
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 100, wrapAxis: "y" };
    const svc = await service(doc);
    await svc.sendSelected(new Set(["op1"]));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(rotaryOps[0]?.map((op) => op.id)).toEqual(["op1"]);
    expect(sent[0].name).toMatch(/selected-1-rotary/);
  });

  it("does nothing when nothing is checked", async () => {
    const svc = await service(threeOpDoc());
    await svc.sendSelected(new Set());
    expect(sent).toHaveLength(0);
  });
});

// --- the worker: whole-document routes narrowed by id ------------------------

describe("Send selected (the worker's flip and rotary routes)", () => {
  const replies = new Map<number, unknown>();
  let onmessage: (e: { data: unknown }) => Promise<void>;

  beforeAll(async () => {
    vi.doMock("../src/core/fontManager", () => ({ initBundledFonts: async () => {} }));
    const fakeSelf = {
      onmessage: null as unknown,
      postMessage: (m: { seq: number; result?: unknown; error?: string }) => {
        if (m.error) throw new Error(m.error);
        replies.set(m.seq, m.result);
      },
    };
    vi.stubGlobal("self", fakeSelf);
    await import("../src/cam/gcodeWorker");
    onmessage = fakeSelf.onmessage as typeof onmessage;
  });

  let seq = 0;
  async function ask(kind: "flip" | "rotary", doc: CADDocument, ops?: CAMOperation[]) {
    const s = ++seq;
    await onmessage({
      data: {
        seq: s,
        kind,
        file: serializeDoc(doc, "export"),
        optsJson: "{}",
        ...(ops ? { opsJson: JSON.stringify(ops) } : {}),
      },
    });
    return replies.get(s);
  }

  /** The same document with only `keep` left in its toolpath list. */
  function only(doc: CADDocument, keep: string[]): CADDocument {
    const copy = new CADDocument({ width: 1, height: 1 });
    applyFile(copy, serializeDoc(doc, "export"));
    copy.operations = copy.operations.filter((op) => keep.includes(op.id));
    return copy;
  }

  it("rotary: posts just the chosen ops, and all of them without a subset", async () => {
    const doc = threeOpDoc();
    doc.rotary = { axisWord: "A", diameter: 100, wrapAxis: "y" };
    const subset = (await ask("rotary", doc, [doc.operations[1]])) as { program: string };
    const whole = (await ask("rotary", doc)) as { program: string };

    expect(body(subset.program)).toBe(body(generateRotaryProgram(only(doc, ["op1"])).program));
    expect(body(whole.program)).toBe(body(generateRotaryProgram(doc).program));
    expect(body(subset.program)).not.toBe(body(whole.program));
  });

  it("two-sided: side B carries only the chosen bottom ops", async () => {
    const doc = threeOpDoc();
    doc.flip = { ...defaultFlipSettings(doc), registration: "none" };
    doc.operations[1].face = "bottom";
    doc.operations[2].face = "bottom";
    const pick = [doc.operations[0], doc.operations[2]];
    const subset = (await ask("flip", doc, pick)) as { sideA: string; sideB: string };
    const whole = (await ask("flip", doc)) as { sideA: string; sideB: string };

    const expected = generateFlipPrograms(only(doc, ["op0", "op2"]));
    expect(body(subset.sideA)).toBe(body(expected.sideA));
    expect(body(subset.sideB)).toBe(body(expected.sideB));
    expect(body(subset.sideB)).not.toBe(body(whole.sideB));
  });
});
