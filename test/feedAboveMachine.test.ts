// @vitest-environment happy-dom
/**
 * A feed the machine cannot reach.
 *
 * The controller runs such a cut at its own top speed and says nothing. From real
 * use: a job planned at 4000 mm/min on a machine set to 3000 took a quarter longer
 * than the estimate, and its rapids ran no faster than its cuts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLintContext, type LintFinding, lintGCode } from "../src/cam/lint";
import { postPrograms } from "../src/cam/postPrograms";
import type { MachineMotion } from "../src/cam/timeEstimate";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { lintMessage } from "../src/ui/lintMessages";

const CODE = "feed-above-machine";

function job(feedrate: number, plungeRate = 500): CADDocument {
  const doc = new CADDocument({ width: 300, height: 300 });
  doc.stockThickness = 12;
  const r = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }));
  doc.operations.push({
    ...DEFAULTS,
    id: "o1",
    name: "Cut out",
    type: "profile",
    side: "outside",
    entityIds: [r.id],
    feedrate,
    plungeRate,
  } as CAMOperation);
  return doc;
}

const posted = (doc: CADDocument, motion?: MachineMotion | null): LintFinding[] =>
  postPrograms(doc, "job", { motion }).programs[0].lint.filter((f) => f.code === CODE);

const lines = (program: string[], motion: MachineMotion): LintFinding[] =>
  lintGCode(
    ["G21", "G90", "G0 X10 Y10 Z5", ...program].join("\n"),
    buildLintContext(job(1000), { motion }),
  ).filter((f) => f.code === CODE);

describe("a feed above the machine's top speed", () => {
  it("is said, with both numbers and the toolpath", () => {
    const [f, ...more] = posted(job(4000), { rapidXY: 3000 });
    expect(more).toHaveLength(0);
    expect(f.severity).toBe("warning");
    expect(f.message).toContain("F4000");
    expect(f.message).toContain("3000 mm/min");
    expect(f.message).toContain("Cut out");
    // The reader's copy is the same sentence.
    expect(lintMessage(f)).toBe(f.message);
  });

  it("is quiet at or under it, and when the speed was never given", () => {
    expect(posted(job(3000), { rapidXY: 3000 })).toHaveLength(0);
    expect(posted(job(4000), {})).toHaveLength(0);
    expect(posted(job(4000), null)).toHaveLength(0);
    expect(posted(job(4000))).toHaveLength(0);
  });

  it("holds a plunge to the Z axis, not to X and Y", () => {
    const at = { rapidXY: 5000, rapidZ: 1000 };
    expect(lines(["G1 Z-2 F1500"], at)[0]?.params?.axis).toBe("Z");
    expect(lines(["G1 X50 F1500"], at)).toHaveLength(0);
  });

  it("counts what each axis has to do: a diagonal shares the feed", () => {
    // 4000 along 45 degrees is 2828 for each axis.
    expect(lines(["G1 X60 Y60 F4000"], { rapidXY: 3000 })).toHaveLength(0);
    expect(lines(["G1 X60 F4000"], { rapidXY: 3000 })).toHaveLength(1);
    // Going round an arc, each axis has a turn at carrying it all.
    expect(lines(["G2 X60 Y60 I25 J25 F4000"], { rapidXY: 3000 })).toHaveLength(1);
  });

  it("leaves rapids and inverse-time moves alone: neither F is a speed", () => {
    expect(lines(["G1 X20 F1000", "G0 X60"], { rapidXY: 3000 })).toHaveLength(0);
    expect(lines(["G93", "G1 X60 F4000"], { rapidXY: 3000 })).toHaveLength(0);
  });

  it("reaches the export screen: both of its checks are told the speeds", () => {
    const src = readFileSync("src/ui/camBar/camExportService.ts", "utf8");
    const calls = src.split("buildLintContext(").slice(1).filter((s) => s.includes("bed: getBed()"));
    expect(calls).toHaveLength(2);
    for (const c of calls)
      expect(c.slice(0, 500)).toContain("motion: estimateOptsFromPrefs(this.doc).motion");
  });
});
