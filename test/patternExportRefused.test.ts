// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CAMOperation } from "../src/cam/types";
import { recordDisclaimerAccepted } from "../src/core/disclaimer";
import { setHasToolChanger, setPostFor } from "../src/core/prefs";
import { t } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { CamExportService } from "../src/ui/camBar/camExportService";
import { dismissError } from "../src/ui/errorNotice";

/**
 * A pattern whose boundary was deleted cannot be brought up to date, so its toolpaths
 * are not exported. The refusal was thrown where nothing caught it: the button did
 * nothing and said nothing.
 */

const { posted } = vi.hoisted(() => ({ posted: [] as number[] }));
vi.mock("../src/ui/busy", () => ({ busyOn: () => {}, busyOff: () => {}, nextPaint: async () => {} }));
vi.mock("../src/io/gcodeThumbnailRender", () => ({ renderGcodeThumbnails: async () => null }));
vi.mock("../src/cam/gcodeWorkerClient", async () => {
  const gcode = await import("../src/cam/gcode");
  return {
    generateGCodeInWorker: async (doc: CADDocument, ops: CAMOperation[], opts: object) => {
      posted.push(ops.length);
      return gcode.generateGCode(ops, doc, opts);
    },
  };
});

const drill = (id: string, entityId: string) =>
  ({
    id,
    name: id,
    type: "drill",
    entityIds: [entityId],
    toolType: "drill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 300,
    plungeRate: 300,
    spindleSpeed: 12000,
    safeZ: 5,
    depth: -2,
    stepdown: 2,
  }) as CAMOperation;

function docWithPattern(): CADDocument {
  const doc = new CADDocument({ width: 200, height: 100 });
  doc.stockThickness = 10;
  const hole = doc.add(new CircleEntity({ x: 20, y: 20 }, 3));
  const single = doc.add(new CircleEntity({ x: 20, y: 80 }, 3));
  createLinearPattern(doc, [hole.id], { countX: 3, countY: 1, spacingX: 40, spacingY: 0 });
  doc.operations = [drill("patterned", hole.id), drill("single", single.id)];
  return doc;
}

const shown = () => document.querySelector(".error-notice-text")?.textContent ?? null;

beforeEach(() => {
  localStorage.clear();
  recordDisclaimerAccepted();
  setPostFor("mill", "grbl");
  setHasToolChanger(false);
  posted.length = 0;
});
afterEach(() => dismissError());

it("says why a pattern that lost its boundary is not exported", async () => {
  const doc = docWithPattern();
  doc.patterns[0].boundaryId = "deleted";
  const service = new CamExportService({ doc });

  await service.exportSingleOp(doc.operations[0], 0);
  expect(shown()).toBe(t("patterns.outOfDate"));
  dismissError();
  await service.exportOps(doc.operations, "both");
  expect(shown()).toBe(t("patterns.outOfDate"));
  dismissError();
  await service.generate();
  expect(shown()).toBe(t("patterns.outOfDate"));
  dismissError();
  await service.sendToMachine();
  expect(shown()).toBe(t("patterns.outOfDate"));
  expect(posted).toEqual([]);
});

it("does not hold back a toolpath that cuts no shape of that pattern", async () => {
  const doc = docWithPattern();
  doc.patterns[0].boundaryId = "deleted";
  void new CamExportService({ doc }).exportSingleOp(doc.operations[1], 1);
  await vi.waitFor(() => expect(posted).toEqual([1]));
  expect(shown()).toBeNull();
});

it("exports a pattern that is as it should be", async () => {
  const doc = docWithPattern();
  void new CamExportService({ doc }).exportSingleOp(doc.operations[0], 0);
  await vi.waitFor(() => expect(posted).toEqual([1]));
  expect(shown()).toBeNull();
});
