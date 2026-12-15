/**
 * The cut oracle over every shipped example. Two things are pinned here:
 *
 *  - the findings: each one the oracle reports is named below with its reason. A
 *    new finding fails this test, and so does a known one that stops appearing
 *    (delete its entry then: the test says so).
 *  - the coverage: skipped operations are NOT passes. The count of operations
 *    judged is pinned too, so a run that quietly judges less reads red.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import { applyFile, parseRcam } from "../../src/io/fileio";
import { CADDocument } from "../../src/model/document";
import { checkProgram, isFinding } from "../../src/cam/drawingCheck";

const examplesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples");

/**
 * Findings the oracle is known to report on the shipped examples, each with its
 * reason. None today. The box-joint panel's notch spurs were the one for a while:
 * they are the T-bone relief the op asks for, so the oracle allows them now
 * (cutOracle.test.ts has the control). A new finding fails this test.
 */
const KNOWN: Record<string, { op: string; why: string }[]> = {};

describe("cut oracle on the shipped examples", () => {
  it("reports only the known findings, and judges the operations it says it does", () => {
    const files = readdirSync(examplesDir)
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    // Assert the instrument first: an empty directory would pass every check below.
    expect(files.length).toBeGreaterThan(10);

    let operations = 0;
    let judged = 0;
    for (const f of files) {
      const doc = new CADDocument({ width: 10, height: 10 });
      applyFile(doc, parseRcam(readFileSync(join(examplesDir, f), "utf8")));
      const reports = checkProgram(doc, generateGCode(doc.operations, doc, { postProcessor: "grbl" }));
      operations += reports.length;
      judged += reports.filter((r) => r.status === "checked").length;

      const flagged = reports
        .filter(isFinding)
        .map((r) => r.name)
        .sort();
      const expected = (KNOWN[f] ?? []).map((k) => k.op).sort();
      expect(flagged, f).toEqual(expected);
    }

    // Skips are not passes. This is the number to watch: it may only rise, and a
    // new example changes the operation count on purpose, so update it then.
    // 43: tufted-door-mat.rcam added three (the oracle skips them — it checks cuts).
    // 44: finger-joint-drawer.rcam added one, a profile the oracle judges.
    expect(operations, "operations in examples/").toBe(44);
    expect(judged, "operations the oracle judged").toBeGreaterThanOrEqual(20);
  }, 120_000); // real work: every example is generated and simulated, in a shared run
});
