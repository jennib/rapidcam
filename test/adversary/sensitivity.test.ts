/**
 * Does the check catch the faults it claims to? Known faults are injected into the
 * program text of every judged example operation, and each must be reported.
 *
 * What is pinned, and at what size, was measured on the shipped examples:
 *  - a 1 mm shift, a cut 0.1 mm shallow, a cutter 2 mm wider, and a tab cut through
 *    are each caught on every judged operation;
 *  - smaller shifts are NOT claimed. A 0.5 mm shift was caught on 17 of 20, and a
 *    0.2 mm shift on about 1 in 3. The edge band is 0.4 mm because the grid and the
 *    stamped disc quantise edges to about 0.2 mm: a narrower band reports the
 *    grid's own error on the unmodified examples (measured, then reverted).
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import { checkProgram, isFinding } from "../../src/cam/drawingCheck";
import { applyFile, parseRcam } from "../../src/io/fileio";
import { CADDocument } from "../../src/model/document";

const examplesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples");

/** Index of the header line for `opName`, and the index just past its block. */
function blockBounds(lines: string[], opName: string): [number, number] {
  const i = lines.findIndex((l) => l.startsWith("; --- ") && l.includes(`"${opName}"`));
  if (i < 0) throw new Error(`no header for ${opName}`);
  let j = i + 1;
  while (j < lines.length && !lines[j].startsWith("; --- ")) j++;
  return [i, j];
}

/** Apply `fn` to each motion line of one operation's block. */
function mutateMotion(program: string, opName: string, fn: (line: string) => string): string {
  const lines = program.split("\n");
  const [i, j] = blockBounds(lines, opName);
  for (let k = i + 1; k < j; k++) lines[k] = fn(lines[k]);
  return lines.join("\n");
}

/** Change the cutter diameter in one operation's header line only. */
function mutateHeaderDia(program: string, opName: string, from: number, to: number): string {
  const lines = program.split("\n");
  const [i] = blockBounds(lines, opName);
  lines[i] = lines[i].replace(`dia ${from}mm`, `dia ${to}mm`);
  return lines.join("\n");
}

const fmt = (v: number): string => v.toFixed(3).replace(/\.?0+$/, "");

const shiftX1 = (line: string): string =>
  /^G[0-3]/.test(line) ? line.replace(/X(-?\d+(?:\.\d+)?)/, (_m, n) => `X${fmt(Number(n) + 1)}`) : line;

const raiseZ01 = (line: string): string =>
  /^G[0-3]/.test(line)
    ? line.replace(/Z(-?\d+(?:\.\d+)?)/, (_m, n) => {
        const z = Number(n);
        return z < -0.001 && z + 0.1 <= 0 ? `Z${fmt(z + 0.1)}` : `Z${n}`;
      })
    : line;

/** Tab bridges are the cut moves at the tab top: send them down to the floor. */
const tabsThrough = (tabTop: number, floor: number) => (line: string): string =>
  /^G[0-3]/.test(line)
    ? line.replace(/Z(-?\d+(?:\.\d+)?)/, (_m, n) => (Math.abs(Number(n) - tabTop) < 0.01 ? `Z${fmt(floor)}` : `Z${n}`))
    : line;

type Kind = "shift" | "shallow" | "tool" | "tabs";

describe("the check catches the faults it claims to", () => {
  it("every judged operation fails when shifted 1 mm, cut 0.1 mm shallow, given a cutter 2 mm wider, or with its tabs cut through", () => {
    const files = readdirSync(examplesDir)
      .filter((f) => f.endsWith(".rcam"))
      .sort();
    // Assert the instrument first: an empty directory would pass every check below.
    expect(files.length).toBeGreaterThan(10);

    const ran: Record<Kind, number> = { shift: 0, shallow: 0, tool: 0, tabs: 0 };
    const missed: string[] = [];
    for (const f of files) {
      const doc = new CADDocument({ width: 10, height: 10 });
      applyFile(doc, parseRcam(readFileSync(join(examplesDir, f), "utf8")));
      if (doc.operations.length === 0) continue;
      const program = generateGCode(doc.operations, doc, { postProcessor: "grbl" });
      for (const r of checkProgram(doc, program)) {
        if (r.status !== "checked" || isFinding(r)) continue;
        const op = doc.operations.find((o) => o.name === r.name);
        if (!op) continue;
        const cases: { kind: Kind; text: string; program: string }[] = [
          { kind: "shift", text: "shifted 1 mm", program: mutateMotion(program, r.name, shiftX1) },
          { kind: "shallow", text: "cut 0.1 mm shallow", program: mutateMotion(program, r.name, raiseZ01) },
          {
            kind: "tool",
            text: "cutter 2 mm wider",
            program: mutateHeaderDia(program, r.name, op.diameter, op.diameter + 2),
          },
        ];
        if (op.tabs?.enabled) {
          const tabTop = Math.max(op.depth, -doc.stockThickness) + op.tabs.height;
          cases.push({
            kind: "tabs",
            text: "tabs cut through",
            program: mutateMotion(program, r.name, tabsThrough(tabTop, op.depth)),
          });
        }
        for (const c of cases) {
          ran[c.kind]++;
          const rep = checkProgram(doc, c.program).find((x) => x.name === r.name);
          if (!rep || !isFinding(rep)) missed.push(`${f} "${r.name}": ${c.text}`);
        }
      }
    }

    // Non-vacuous: every fault kind ran on the judged operations the examples have.
    expect(ran.shift).toBeGreaterThanOrEqual(15);
    expect(ran.shallow).toBeGreaterThanOrEqual(15);
    expect(ran.tool).toBeGreaterThanOrEqual(15);
    expect(ran.tabs).toBeGreaterThanOrEqual(5);
    expect(missed, "faults the check did not report").toEqual([]);
  }, 180_000);
});
