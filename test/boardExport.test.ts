// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adoptBoards, newBoard } from "../src/cam/boards";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { t } from "../src/i18n";
import { builtinContext, CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { evaluateAll } from "../src/model/variables";

/**
 * Every button a program leaves by, for a job on a 12 mm and a 6 mm board: each
 * has to cut each board to its own depth, and none may leave as one program.
 */

const seen = vi.hoisted(() => ({
  files: [] as { name: string; data: string }[],
  zips: 0,
  sent: [] as { name: string; gcode: string }[],
  asked: [] as { title: string; message: string }[],
  toasts: [] as string[],
  /** The export windows shown: each program's tab, file, deepest cut allowed for and set-up. */
  windows: [] as { zip?: string; programs: import("../src/ui/exportPreviewDialog").ExportPreviewOptions[] }[],
  /** What the person answers. */
  yes: true,
  pick: "1" as string | null,
}));
vi.mock("../src/ui/busy", () => ({ busyOn() {}, busyOff() {}, nextPaint: async () => {} }));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/ui/senderDialog", () => ({
  showSenderDialog: (cb: (app: string) => void) => cb("gSender"),
}));
vi.mock("../src/io/gsender", () => ({
  sendToGsender: async (_url: string, name: string, gcode: string) => {
    seen.sent.push({ name, gcode });
    return { ok: true };
  },
}));
vi.mock("../src/ui/toast", () => ({ toast: (m: string) => seen.toasts.push(m) }));
vi.mock("../src/ui/sharePrompt", () => ({ maybeShowSharePrompt() {} }));
vi.mock("../src/ui/modal", () => ({
  registerModal: () => () => {},
  confirmDialog: async (o: { title: string; message: string }) => {
    seen.asked.push(o);
    return seen.yes;
  },
  choiceDialog: async (o: { title: string; message: string; choices: { label: string }[] }) => {
    seen.asked.push({ title: o.title, message: o.choices.map((c) => c.label).join("|") });
    return seen.pick;
  },
}));
vi.mock("../src/ui/exportPreviewDialog", async (original) => ({
  ...(await original<typeof import("../src/ui/exportPreviewDialog")>()),
  openExportPreviews: async (
    programs: import("../src/ui/exportPreviewDialog").ExportPreviewOptions[],
    job?: { zip?: string },
  ) => {
    seen.windows.push({ zip: job?.zip, programs });
    return seen.yes;
  },
}));
vi.mock("../src/io/zip", () => ({
  zipStore: (files: { name: string; data: string }[]) => {
    seen.zips++;
    seen.files.push(...files);
    return new Uint8Array();
  },
}));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  const { applyFile, serializeDoc } = await import("../src/io/fileio");
  const model = await import("../src/model/document");
  return {
    // Sent as a file and opened again, as the worker does it.
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) => {
      const sent = new model.CADDocument({ width: 1, height: 1 });
      applyFile(sent, JSON.parse(JSON.stringify(serializeDoc(doc, "sent"))));
      return gcode.generateGCode(ops, sent, opts);
    },
  };
});

const profile = (id: string, entityIds: string[]): CAMOperation =>
  ({
    ...DEFAULTS,
    id,
    name: id,
    type: "profile",
    side: "outside",
    diameter: 6,
    stepdown: 3,
    safeZ: 5,
    entityIds,
    paramExprs: { depth: "-stock" },
  }) as unknown as CAMOperation;

function job() {
  const doc = new CADDocument({ width: 700, height: 500 });
  doc.stockThickness = 12;
  doc.stockRect = { x: 50, y: 50, width: 600, height: 400 };
  const board = newBoard(doc, 6);
  adoptBoards(doc, [board]);
  const add = (x: number, y: number) => doc.add(new RectEntity({ x, y }, { x: x + 90, y: y + 70 })).id;
  const thick = add(100, 100);
  const thin = add(board.x + 50, board.y + 50);
  doc.operations = [profile("both", [thick, thin]), profile("walls", [thick])];
  evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc), doc.operations);
  return { doc, thick, thin };
}

const deepest = (gcode: string) =>
  Math.min(...[...gcode.replace(/;.*/g, "").matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1])));

async function service(doc: CADDocument) {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  const s = new CamExportService({ doc, getProjectName: () => "drawer" });
  const { download } = s;
  s.download = (code, name) => {
    seen.files.push({ name, data: String(code) });
    return name;
  };
  expect(download).toBeTypeOf("function");
  return s;
}

const cuts = () => seen.files.map((f) => [/sheet\d-of-\d-\w+mm/.exec(f.name)?.[0], deepest(f.data)]);

describe("a job on two boards", () => {
  beforeEach(() => {
    recordDisclaimerAccepted();
    setPostFor("mill", "grbl");
    setHasToolChanger(true);
    Object.assign(seen, { zips: 0, yes: true, pick: "1" });
    for (const list of [seen.files, seen.sent, seen.asked, seen.toasts, seen.windows]) list.length = 0;
  });

  it("Generate G-code writes one program per board, each at its depth", async () => {
    const { doc } = job();
    doc.operations.pop();
    await (await service(doc)).generate();
    expect(cuts()).toEqual([
      ["sheet1-of-2-12mm", -12],
      ["sheet2-of-2-6mm", -6],
    ]);
    expect(seen.zips).toBe(1);
    expect(seen.asked).toEqual([]);
  });

  it("one window shows every board: its own size, depth, file and set-up", async () => {
    const { doc } = job();
    doc.operations.pop();
    await (await service(doc)).generate();
    expect(seen.windows).toHaveLength(1);
    const [{ programs, zip }] = seen.windows;
    expect(zip).toMatch(/sheets.*\.zip$/);
    expect(programs.map((p) => p.tab)).toEqual(["Sheet 1 of 2, 12 mm", "Sheet 2 of 2, 6 mm"]);
    expect(programs.map((p) => p.filename)).toEqual(seen.files.map((f) => f.name));
    const rows = programs.map((p) => p.setup!.rows.flatMap((r) => r.lines.map((l) => l.text)).join("\n"));
    expect(rows[0]).toContain("12 mm deep, exactly through");
    expect(rows[1]).toContain("6 mm deep, exactly through");
    // Each sheet is zeroed on its own corner, so its board starts there in the picture.
    for (const p of programs) expect(p.setup!.scene!.stock.min).toEqual({ x: 0, y: 0 });
    // A sheet is a copy: a fix there would change nothing.
    expect(programs.every((p) => p.onFix === undefined)).toBe(true);
  });

  it("No in the window writes nothing", async () => {
    seen.yes = false;
    await (await service(job().doc)).generate();
    expect(seen.windows).toHaveLength(1);
    expect(seen.files).toEqual([]);
  });

  it("exporting one toolpath, or the ticked ones, does the same", async () => {
    const { doc } = job();
    const s = await service(doc);
    await s.exportSingleOp(doc.operations[0], 0);
    expect(cuts()).toEqual([
      ["sheet1-of-2-12mm", -12],
      ["sheet2-of-2-6mm", -6],
    ]);
    expect(seen.files[0].name).toContain("op1-both");
    seen.files.length = 0;
    await s.exportSelected(new Set(["both"]));
    expect(cuts().map(([, z]) => z)).toEqual([-12, -6]);
  });

  it("toolpaths on one board only are one plain file", async () => {
    await (await service(job().doc)).exportSelected(new Set(["walls"]));
    expect(cuts()).toEqual([["sheet1-of-2-12mm", -12]]);
    expect(seen.zips).toBe(0);
  });

  it("Send asks which sheet, and sends that one at its depth", async () => {
    const s = await service(job().doc);
    await s.sendToMachine();
    await vi.waitFor(() => expect(seen.sent).toHaveLength(1));
    expect(seen.asked[0].message).toBe("Sheet 1 of 2, 12 mm|Sheet 2 of 2, 6 mm");
    expect(deepest(seen.sent[0].gcode)).toBe(-6);
    expect(seen.sent[0].name).toContain("sheet2-of-2-6mm");

    seen.pick = null;
    await s.sendToMachine();
    expect(seen.sent).toHaveLength(1);
  });

  it("a shape on no sheet is asked about, and No writes nothing", async () => {
    const { doc, thin } = job();
    doc.entities.find((e) => e.id === thin)!.translate({ x: 0, y: 4000 });
    seen.yes = false;
    const s = await service(doc);
    await s.generate();
    expect(seen.asked.map((a) => a.title)).toEqual([t("nest.offSheetsTitle")]);
    expect(seen.files).toEqual([]);
    seen.yes = true;
    await s.generate();
    expect(cuts()).toEqual([["sheet1-of-2-12mm", -12]]);
  });

  it("an inlay or a two-sided toolpath is refused, by every button", async () => {
    const { doc } = job();
    doc.operations[0].type = "inlay";
    const s = await service(doc);
    await s.generate();
    await s.exportSingleOp(doc.operations[0], 0);
    await s.sendToMachine();
    expect(seen.toasts).toEqual(Array(3).fill(t("nest.exportNoPairs")));
    expect([...seen.files, ...seen.sent]).toEqual([]);
  });

  it("tiling refuses a job on two boards", async () => {
    const { openStitchWorkflow } = await import("../src/ui/camBar/camWorkflows");
    openStitchWorkflow(job().doc, {}, "drawer");
    expect(seen.toasts).toEqual([t("layerJob.stitchOneSheet")]);
  });
});
