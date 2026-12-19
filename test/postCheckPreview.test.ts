/**
 * The post check's preview rule: when the preview's reader (cam/gcodePath.ts) draws
 * a plugin post's program differently from the GRBL one, the check says so, even
 * though every move agrees. The two readers share the word lexer today, so no real
 * program splits them; the reader is replaced here with one that does, to prove the
 * rule fires when one ever does.
 */
import { describe, expect, test, vi } from "vitest";

vi.mock("../src/cam/gcodePath", async (orig) => {
  const real = await orig<typeof import("../src/cam/gcodePath")>();
  return {
    ...real,
    // Draws a program with parenthesis comment lines one segment short.
    parseGcodePath: (g: string) => {
      const r = real.parseGcodePath(g);
      return /^\(/m.test(g) ? { ...r, segments: r.segments.slice(1) } : r;
    },
  };
});

const { checkPostedProgram } = await import("../src/cam/postCheck");
const { checkDialect, formatProgram, readGrblProgram } = await import("../src/cam/postprocessors/dialect");
const { POST_TEST_JOBS } = await import("../src/plugins/postTestJobs");

describe("the preview rule", () => {
  const job = POST_TEST_JOBS[0].gcode;
  const post = (comments: string) =>
    formatProgram(readGrblProgram(job), checkDialect({ comments }, "p")).join("\n");

  test("the control: a program the preview reads the same has no finding", () => {
    expect(checkPostedProgram(job, post("semicolon"), "P")).toEqual([]);
  });
  test("a program the preview draws differently is reported", () => {
    expect(checkPostedProgram(job, post("parentheses"), "P").map((f) => f.code)).toEqual(["post-preview-differs"]);
  });
});
