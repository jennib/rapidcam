// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LintFinding } from "../src/cam/lint";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import type { CamExportService } from "../src/ui/camBar/camExportService";
import { openExportPreview } from "../src/ui/exportPreviewDialog";
import { closeAllModals, confirmDialog } from "../src/ui/modal";

/**
 * The drill-size warning's one-click fix, where people meet it: as a button under the finding in the
 * Generate G-code preview, and under the text of the plain pre-flight box the per-toolpath exports
 * show. test/drillToProfileFix.test.ts holds what the fix does to the document and the program; this
 * holds that the buttons are there, that they do it as one undo step, and that the preview comes back
 * showing the fixed job instead of exporting the old one.
 */

const { posted } = vi.hoisted(() => ({ posted: [] as string[] }));
vi.mock("../src/ui/busy", () => ({
  busyOn: () => {},
  busyOff: () => {},
  nextPaint: async () => {},
}));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  return {
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) => {
      const program = gcode.generateGCode(ops, doc, opts);
      posted.push(program);
      return program;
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

const FIXABLE: LintFinding = {
  code: "drill-size-mismatch",
  severity: "warning",
  message: `"Drill 1": 1 picked circle is ⌀5mm, but this toolpath drills with a ⌀3mm tool.`,
  params: { name: "Drill 1", count: 1, tool: 3, sizes: "⌀5mm" },
  entityIds: ["c1"],
  opId: "d1",
  fix: { kind: "drill-to-profile-inside", opId: "d1", entityIds: ["c1"] },
};
const UNFIXABLE: LintFinding = { ...FIXABLE, fix: undefined };

const fixButtons = () => [...document.querySelectorAll<HTMLButtonElement>(".export-finding-fix")];
const actionButtons = () => [...document.querySelectorAll<HTMLButtonElement>(".tp-dialog-action")];

const preview = (findings: LintFinding[], onFix?: (f: LintFinding) => void) =>
  openExportPreview({
    filename: "job.nc",
    opCount: 1,
    stockLabel: "200 × 150 × 12mm",
    findings,
    estimatedSeconds: 60,
    highlight: () => {},
    ...(onFix ? { onFix } : {}),
  });

/** A 5 mm circle, drilled with a 3 mm end mill. */
function drillDoc(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 12;
  const c = doc.add(new CircleEntity({ x: 60, y: 60 }, 2.5));
  doc.operations.push({
    ...DEFAULTS,
    id: "d1",
    name: "Drill 1",
    type: "drill",
    side: "outside",
    entityIds: [c.id],
    diameter: 3,
    depth: -6,
  } as CAMOperation);
  return doc;
}

async function service(doc: CADDocument, pushHistory: () => void): Promise<CamExportService> {
  const { CamExportService } = await import("../src/ui/camBar/camExportService");
  return new CamExportService({ doc, pushHistory });
}

beforeEach(() => {
  recordDisclaimerAccepted();
  setPostFor("mill", "grbl");
  setHasToolChanger(true);
});

afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
  localStorage.clear();
  posted.length = 0;
});

describe("the Generate G-code preview", () => {
  it("puts the fix under its finding, and taking it closes the preview without exporting", async () => {
    const taken: LintFinding[] = [];
    const done = preview([FIXABLE], (f) => taken.push(f));
    expect(fixButtons().map((b) => b.textContent)).toEqual([
      "Cut 1 hole to size with Profile (inside)",
    ]);
    fixButtons()[0].click();
    expect(await done).toBe(false);
    expect(taken).toEqual([FIXABLE]);
    expect(document.querySelector(".tp-backdrop")).toBeNull();
  });

  it("shows no fix button for a finding that offers none, or when the caller cannot apply one", () => {
    void preview([UNFIXABLE], () => {});
    expect(fixButtons()).toHaveLength(0);
    closeAllModals();
    void preview([FIXABLE]);
    expect(fixButtons()).toHaveLength(0);
  });
});

describe("the plain confirm's extra actions", () => {
  it("close it as Cancel does, then run", async () => {
    const ran: string[] = [];
    const done = confirmDialog({
      title: "T",
      message: "m",
      actions: [{ label: "Fix it", run: () => ran.push("fix") }],
    });
    expect(actionButtons().map((b) => b.textContent)).toEqual(["Fix it"]);
    actionButtons()[0].click();
    expect(await done).toBe(false);
    expect(ran).toEqual(["fix"]);
  });
});

describe("the export service", () => {
  it("Generate G-code: the fix becomes one undo step and the preview comes back with the job fixed", async () => {
    const doc = drillDoc();
    let undoSteps = 0;
    const svc = await service(doc, () => undoSteps++);
    const saved = vi
      .spyOn(svc as unknown as { download: () => string }, "download")
      .mockReturnValue("job.nc");

    const done = svc.generate();
    await vi.waitFor(() => expect(fixButtons()).toHaveLength(1));
    expect(undoSteps).toBe(0);
    fixButtons()[0].click();

    // The second preview: the job posted again, now a profile, with nothing left to fix.
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    await vi.waitFor(() => expect(document.querySelector(".tp-backdrop")).not.toBeNull());
    expect(doc.operations.map((o) => [o.type, o.side])).toEqual([["profile", "inside"]]);
    expect(undoSteps).toBe(1);
    expect(fixButtons()).toHaveLength(0);
    expect(document.body.textContent).not.toContain("drills with");
    expect(saved).not.toHaveBeenCalled();

    // And Export from there saves the fixed program, which circles the bit round the hole.
    document.querySelector<HTMLButtonElement>(".tp-dialog-footer .tp-apply-btn")!.click();
    await done;
    expect(saved).toHaveBeenCalledTimes(1);
    expect(posted[1]).toMatch(/G2 /);
  });

  it("Export one toolpath: the same window, and taking the fix brings it back with the job fixed", async () => {
    const doc = drillDoc();
    let undoSteps = 0;
    const svc = await service(doc, () => undoSteps++);
    const saved = vi
      .spyOn(svc as unknown as { download: () => string }, "download")
      .mockReturnValue("job.nc");

    const done = svc.exportSingleOp(doc.operations[0], 0);
    await vi.waitFor(() => expect(fixButtons()).toHaveLength(1));
    expect(fixButtons()[0].textContent).toBe("Cut 1 hole to size with Profile (inside)");
    fixButtons()[0].click();

    await vi.waitFor(() => expect(posted).toHaveLength(2));
    await vi.waitFor(() => expect(document.querySelector(".tp-backdrop")).not.toBeNull());
    expect(saved).not.toHaveBeenCalled();
    expect(undoSteps).toBe(1);
    expect(doc.operations.map((o) => [o.type, o.side])).toEqual([["profile", "inside"]]);

    // Export saves the toolpath as it is now, not the one it was asked for.
    document.querySelector<HTMLButtonElement>(".tp-dialog-footer .tp-apply-btn")!.click();
    await done;
    expect(saved).toHaveBeenCalledTimes(1);
    expect(posted[1]).toMatch(/G2 /);
  });

  it("Export one toolpath, the control: Cancel changes and saves nothing", async () => {
    const doc = drillDoc();
    let undoSteps = 0;
    const svc = await service(doc, () => undoSteps++);
    const saved = vi
      .spyOn(svc as unknown as { download: () => string }, "download")
      .mockReturnValue("job.nc");
    const done = svc.exportSingleOp(doc.operations[0], 0);
    await vi.waitFor(() => expect(fixButtons()).toHaveLength(1));
    const cancel = [
      ...document.querySelectorAll<HTMLButtonElement>(".tp-dialog-footer .btn"),
    ].find((b) => b.textContent === "Cancel");
    cancel!.click();
    await done;
    expect(saved).not.toHaveBeenCalled();
    expect(undoSteps).toBe(0);
    expect(doc.operations.map((o) => o.type)).toEqual(["drill"]);
  });
});
