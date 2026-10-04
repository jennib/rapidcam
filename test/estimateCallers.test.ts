import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * Every place that times a program must say what it knows about the machine.
 *
 * `estimateGCodeTime(gcode, opts)` takes the machine's speeds as an OPTIONAL
 * second argument. That is the shape that goes wrong here: a caller that passes
 * nothing still compiles, still runs, and quietly times the job as if the machine
 * always moved at full speed — whatever Machine Settings says. Nothing reddens.
 * The op card, the export screen and the G-code header can then disagree with each
 * other by minutes, and the only symptom is a number that is wrong in a plausible
 * way. (The same trap as any widened signature; see the project notes on optional
 * params as silent migrations.)
 *
 * So the callers are walked rather than listed: a new one that forgets the second
 * argument fails here, naming the file and line, instead of shipping.
 *
 * Laser programs are the one deliberate exception, and they are exempt BY FILE:
 * `lasergcode.ts` has no mill speeds to pass (a laser is usually a different
 * machine — see `estimateOptsFromPrefs`).
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Files whose estimate is deliberately the plain one, and why. */
const EXEMPT: Record<string, string> = {
  "src/cam/lasergcode.ts": "a laser program is not timed with the mill's speeds",
};

const CALLEES = ["estimateGCodeTime", "insertTimeEstimateComment"];

function tsFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFilesUnder(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/**
 * How many top-level arguments the call opening at `open` (the index of its `(`)
 * has. Tracks nesting and skips string literals, so `f(a ?? "x, y", g(1, 2))` is
 * two arguments, not four.
 */
function argCount(src: string, open: number): number {
  let depth = 0;
  let args = 0;
  let sawToken = false;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      for (i++; i < src.length && src[i] !== quote; i++) if (src[i] === "\\") i++;
      sawToken = true;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      if (depth > 1) sawToken = true;
    } else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return sawToken ? args + 1 : 0;
    } else if (c === "," && depth === 1) {
      args++;
      sawToken = false;
    } else if (!/\s/.test(c) && depth >= 1) {
      sawToken = true;
    }
  }
  return -1; // unbalanced
}

interface Call {
  callee: string;
  line: number;
  args: number;
}

function findCalls(src: string): Call[] {
  const calls: Call[] = [];
  for (const callee of CALLEES) {
    const re = new RegExp(`\\b${callee}\\s*\\(`, "g");
    for (const m of src.matchAll(re)) {
      const before = src.slice(Math.max(0, m.index - 12), m.index);
      // The definition itself, and an `import { estimateGCodeTime }` which has no `(`.
      if (/function\s*$/.test(before)) continue;
      const open = m.index + m[0].length - 1;
      calls.push({
        callee,
        line: src.slice(0, m.index).split("\n").length,
        args: argCount(src, open),
      });
    }
  }
  return calls;
}

describe("every estimate says what it knows about the machine", () => {
  const files = tsFilesUnder(join(repoRoot, "src"));

  test("no caller passes the program and nothing else", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = file.slice(repoRoot.length + 1).replaceAll("\\", "/");
      if (rel in EXEMPT) continue;
      const src = readFileSync(file, "utf8");
      for (const c of findCalls(src)) {
        // estimateGCodeTime(gcode, opts) / insertTimeEstimateComment(lines, opts).
        if (c.args < 2) offenders.push(`${rel}:${c.line} ${c.callee}(…) passes ${c.args} argument(s)`);
      }
    }
    expect(
      offenders,
      `these time a program without the machine's speeds, so they ignore Machine Settings:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  /**
   * Positive controls. The assertion above is "this list is empty", which passes
   * just as happily when the walker found nothing or the counter miscounts.
   */
  test("the counter counts real calls correctly", () => {
    const n = (code: string) => findCalls(code)[0]?.args;
    expect(n("estimateGCodeTime(g)")).toBe(1);
    expect(n("estimateGCodeTime(g, opts)")).toBe(2);
    expect(n("estimateGCodeTime(opts.gcode ?? \"\", opts.estimateOpts)")).toBe(2);
    expect(n('estimateGCodeTime(f(a, b), { motion: { rapidXY: 1, accel: 2 } })')).toBe(2);
    expect(n('estimateGCodeTime("a, b")')).toBe(1);
    expect(n("insertTimeEstimateComment(lines)")).toBe(1);
    expect(n("insertTimeEstimateComment(lines, { motion: opts.motion })")).toBe(2);
    // The definition is not a call, and an import has no argument list.
    expect(findCalls("export function estimateGCodeTime(gcode: string, o = {}) {}")).toEqual([]);
    expect(findCalls('import { estimateGCodeTime } from "./timeEstimate";')).toEqual([]);
  });

  test("the walker reaches the real callers, including the exempt file", () => {
    const callers = new Map<string, number>();
    for (const file of files) {
      const rel = file.slice(repoRoot.length + 1).replaceAll("\\", "/");
      const n = findCalls(readFileSync(file, "utf8")).length;
      if (n > 0) callers.set(rel, n);
    }
    // The ones this guard exists for. If one disappears from this list the scan
    // has quietly stopped covering it (or it was deleted — update this line).
    for (const f of [
      "src/cam/gcode.ts",
      "src/ui/camBar/camExportService.ts",
      "src/ui/exportPreviewDialog.ts",
    ]) {
      expect(callers.has(f), `${f} should contain an estimate call`).toBe(true);
    }
    // The exemption must name a file that still makes such a call, or it is
    // exempting nothing and hiding that it is stale.
    for (const f of Object.keys(EXEMPT)) {
      expect(callers.has(f), `${f} is exempt but makes no estimate call`).toBe(true);
    }
  });
});
