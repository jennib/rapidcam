/**
 * The export preview's rows come from summarize(): one row per kind of finding
 * per operation, overshoot kept apart as information, and every skip mapped to a
 * translation key rather than shown as English.
 */
import { describe, expect, it } from "vitest";
import { type OpReport, reasonKey, summarize } from "../../src/cam/drawingCheck";

function report(o: Partial<OpReport> & { name: string }): OpReport {
  return {
    type: "profile",
    status: "checked",
    outside: 0,
    overshoot: 0,
    missing: 0,
    designTool: 6,
    designDepth: -3,
    entityIds: [`ent-${o.name}`],
    ...o,
  };
}

describe("drawing check summary", () => {
  it("is empty and clean for an operation that matches its drawing", () => {
    const s = summarize([report({ name: "outline" })]);
    expect(s.judged).toBe(1);
    expect(s.findings).toEqual([]);
    expect(s.overshoot).toEqual([]);
    expect(s.skipped).toEqual([]);
  });

  it("gives one row per kind of finding, so one operation can have several", () => {
    const s = summarize([
      report({
        name: "cut",
        outside: 40,
        missing: 25,
        tabs: { found: 3, expected: 4, least: 4, most: 4 },
        programDepth: -2,
        designDepth: -3,
        programTool: 3,
        designTool: 6,
      }),
    ]);
    expect(s.findings.map((r) => r.kind).sort()).toEqual(["depth", "missing", "outside", "tabs", "tool"]);
    const tabs = s.findings.find((r) => r.kind === "tabs");
    expect(tabs).toMatchObject({ found: 3, expected: 4 });
  });

  it("keeps overshoot out of the findings, as information", () => {
    const s = summarize([report({ name: "outline", overshoot: 300 })]);
    expect(s.findings).toEqual([]);
    expect(s.overshoot).toHaveLength(1);
    expect(s.overshoot[0]).toMatchObject({ op: "outline", cells: 300 });
  });

  it("does not count a skipped operation as judged, and maps its reason to a key", () => {
    const s = summarize([
      report({ name: "outline" }),
      report({ name: "engrave", status: "skipped", reason: 'op type "relief-rough" is not modelled' }),
      report({ name: "rings", status: "skipped", reason: "cutter not modelled: V-Bit(60deg)" }),
      report({ name: "score", status: "skipped", reason: "laser job is not modelled" }),
    ]);
    expect(s.judged).toBe(1);
    expect(s.total).toBe(4);
    expect(s.skipped.map((k) => k.why)).toEqual([
      { key: "exportPreview.drawingCheckReasonOpType", params: { type: "relief-rough" } },
      { key: "exportPreview.drawingCheckReasonCutter", params: { tool: "V-Bit(60deg)" } },
      { key: "exportPreview.drawingCheckReasonLaser" },
    ]);
  });

  it("flags an operation missing from the program as its own kind of finding", () => {
    const s = summarize([report({ name: "ghost", status: "absent", reason: "no header for this op in the program" })]);
    expect(s.findings).toEqual([expect.objectContaining({ op: "ghost", kind: "absent" })]);
  });

  it("maps an unrecognised reason to the generic key with the text as its parameter", () => {
    expect(reasonKey("something new")).toEqual({
      key: "exportPreview.drawingCheckReasonOther",
      params: { reason: "something new" },
    });
  });
});
