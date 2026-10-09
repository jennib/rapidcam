// @vitest-environment happy-dom
/**
 * Surfacing the spoilboard with no bed size set exported an EMPTY program, and said nothing.
 *
 * Found driving it as a newcomer: New Project, Add Toolpath, Facing, Skim "The spoilboard",
 * Generate G-code. The export preview read "No toolpath motion, ~0 s", and its one warning
 * was about the tool changer. The program was a single comment, "spoilboard surfacing needs
 * the machine's bed size ... skipped", which only someone who opens the .nc would ever see.
 * A newcomer cannot know the bed size is what's missing: it is an optional field in Machine
 * Settings whose own note says leaving it blank is fine.
 *
 * The rule reads the generated program, the way the tool-change checks do, rather than the
 * context's bed: the AI check lints a document with no machine at all, and must not claim a
 * bed is missing just because it was never asked.
 */

import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintDocumentFast, lintGCode } from "../src/cam/lint";
import type { CAMOperation } from "../src/cam/types";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { lintMessage } from "../src/ui/lintMessages";

const BED = { width: 600, height: 400 };

function faceOp(extra: Partial<CAMOperation> = {}): CAMOperation {
  return {
    id: "f1",
    name: "Facing 1",
    type: "face",
    side: "inside",
    entityIds: [],
    diameter: 25,
    depth: -1,
    stepdown: 1,
    stepover: 0.6,
    feedrate: 2500,
    plungeRate: 500,
    spindleSpeed: 12000,
    safeZ: 5,
    ...extra,
  } as CAMOperation;
}

function docWith(...ops: CAMOperation[]): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 12;
  doc.operations = ops;
  return doc;
}

const lint = (doc: CADDocument, bed: { width: number; height: number } | null) =>
  lintGCode(generateGCode(doc.operations, doc, bed ? { bed } : {}), buildLintContext(doc, {}));

describe("spoilboard surfacing with no bed size", () => {
  it("is an error that names the toolpath and says where the bed size lives", () => {
    const f = lint(docWith(faceOp({ faceTarget: "bed" })), null).find(
      (x) => x.code === "spoilboard-no-bed",
    );
    expect(f?.severity).toBe("error");
    expect(f?.message).toContain("Facing 1");
    expect(f?.message).toContain("Machine Settings");
    expect(f?.message).toContain("Bed travel");
  });

  it("control: the same job with the bed set raises nothing of the kind, and has motion", () => {
    const doc = docWith(faceOp({ faceTarget: "bed" }));
    expect(lint(doc, BED).map((x) => x.code)).not.toContain("spoilboard-no-bed");
    expect(generateGCode(doc.operations, doc, { bed: BED })).toMatch(/^G1 X/m);
  });

  it("control: facing the BLANK needs no bed, so it is not flagged", () => {
    expect(lint(docWith(faceOp({ faceTarget: "stock" })), null).map((x) => x.code)).not.toContain(
      "spoilboard-no-bed",
    );
  });

  it("a rotary job is skipped for its own reason, so the bed is not blamed", () => {
    const doc = docWith(faceOp({ faceTarget: "bed" }));
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 100, wrapAxis: "y" };
    expect(lint(doc, null).map((x) => x.code)).not.toContain("spoilboard-no-bed");
  });

  it("still fires when the surfacing pass is mixed in with other toolpaths", () => {
    const doc = docWith(
      faceOp({ faceTarget: "bed" }),
      faceOp({ id: "f2", name: "Facing 2", faceTarget: "stock" }),
    );
    const codes = lint(doc, null).map((x) => x.code);
    expect(codes).toContain("spoilboard-no-bed");
    expect(codes).toContain("spoilboard-mixed-program");
  });

  it("is not claimed by the document-only check, which has no machine to ask", () => {
    // The AI check lints the document alone. Saying a bed is missing there would be wrong
    // whenever the owner HAS set one, so this finding belongs to the program, not the document.
    const doc = docWith(faceOp({ faceTarget: "bed" }));
    const codes = lintDocumentFast(buildLintContext(doc)).map((x) => x.code);
    expect(codes).not.toContain("spoilboard-no-bed");
  });

  it("reads in the interface language and keeps the toolpath's name", () => {
    const f = lint(docWith(faceOp({ name: "Wasteboard skim", faceTarget: "bed" })), null).find(
      (x) => x.code === "spoilboard-no-bed",
    );
    expect(f).toBeTruthy();
    if (!f) return;
    try {
      setLocaleSetting("en");
      expect(lintMessage(f)).toBe(f.message);
      for (const loc of ["fr", "es", "zh-CN"] as const) {
        setLocaleSetting(loc);
        const text = lintMessage(f);
        expect(text, loc).not.toBe(f.message);
        expect(text, loc).toContain("Wasteboard skim");
      }
    } finally {
      setLocaleSetting("en");
    }
  });
});
