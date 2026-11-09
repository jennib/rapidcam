/**
 * A flip job posts two programs. Side A cuts the top operations as drawn. Side B
 * cuts the bottom operations on a mirrored copy of the document, so it is judged
 * against that copy: judged against the original, it would be a wrong accusation.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSideB, generateFlipPrograms, partitionOps } from "../../src/cam/flip";
import { checkProgram, isFinding } from "../../src/cam/drawingCheck";
import { applyFile, parseRcam } from "../../src/io/fileio";
import { CADDocument } from "../../src/model/document";

const example = join(import.meta.dirname, "..", "..", "examples", "flip-spacer-block.rcam");

function loadFlipExample(): CADDocument {
  const doc = new CADDocument({ width: 10, height: 10 });
  applyFile(doc, parseRcam(readFileSync(example, "utf8")));
  return doc;
}

describe("drawing check on the two sides of a flip job", () => {
  it("side A is clean against the document as drawn", () => {
    const doc = loadFlipExample();
    const { top } = partitionOps(doc.operations);
    const programs = generateFlipPrograms(doc, { postProcessor: "grbl" } as never);
    const reports = checkProgram(doc, String(programs.sideA), top);
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.some(isFinding)).toBe(false);
  });

  it("side B is clean against its mirrored copy", () => {
    const doc = loadFlipExample();
    const side = buildSideB(doc);
    expect(side).not.toBeNull();
    const programs = generateFlipPrograms(doc, { postProcessor: "grbl" } as never);
    const reports = checkProgram(side!.doc, String(programs.sideB), side!.ops);
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.some(isFinding)).toBe(false);
  });
  // Not tested here: checking side B against the unmirrored drawing gives the same
  // answer on this example, because it is symmetric about the flip axis. A part that
  // is not symmetric would be the control for the mirrored scope.
});
