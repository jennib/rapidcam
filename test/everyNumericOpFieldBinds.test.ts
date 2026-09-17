/**
 * Every numeric `CAMOperation` field can be driven by a formula.
 *
 * `public/llms.txt` and `docs/rcam-format-v3.md` both tell authors — human and
 * machine — that `paramExprs` takes "an expression per numeric op field". That
 * was not true: `reliefWhiteThreshold` and `reliefBoundaryOffset` were missing
 * from `OP_PARAMS`, so a file binding either was **ignored in silence**. Nothing
 * failed, nothing warned, and the operation quietly kept its plain number.
 *
 * Silence is what makes this worth a guard rather than a fix alone. A rejected
 * key would have been found the first time anyone used one; a dropped key is
 * found when the part is wrong.
 *
 * The check reads the interface rather than a hand-kept list, for the reason
 * `persistedSchemaCoverage.test.ts` gives: types are erased at runtime, and any
 * runtime stand-in is itself a list somebody has to remember to update — which
 * is the failure being guarded against.
 *
 * Deliberately NOT extended to non-numeric fields. `paramExprs` evaluates to a
 * number, so a boolean, an id array or a union has nothing to bind; the promise
 * in both documents is about numbers and this holds it to exactly that.
 *
 * It also stays at the top level of `CAMOperation`. Nested numeric members
 * (`tabs.count`, `leadIn.length`, `leadOut.length`) are equally bindable but are
 * mapped by the `inside(...)` specs rather than a plain `name: number` member, so
 * they fall outside this walk; `cam-parametric.test.ts` pins the dialog's keys as
 * a subset of `OP_PARAM_KEYS` instead.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CADDocument } from "../src/model/document";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { evaluateOperations, OP_PARAM_KEYS } from "../src/model/variables";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

/** `name: number` members of `CAMOperation`, read from the interface itself. */
function numericOpFields(): string[] {
  const src = readFileSync(join(repoRoot, "src", "cam", "types.ts"), "utf8");
  const start = src.indexOf("export interface CAMOperation");
  if (start < 0) throw new Error("CAMOperation not found — renamed?");

  const i = src.indexOf("{", start);
  let depth = 0;
  let j = i;
  for (; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) break;
  }
  const body = src
    .slice(i + 1, j)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

  // Depth-counted, not indent-matched: an inline comment in front of a member
  // shifts its indent and would drop it from the set silently. That exact
  // mistake let a mutant survive in `persistedSchemaCoverage.test.ts`.
  const out: string[] = [];
  let d = 0;
  for (const line of body.split("\n")) {
    if (d === 0) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\??\s*:\s*number\s*;?\s*$/.exec(line);
      if (m) out.push(m[1]);
    }
    for (const ch of line) {
      if (ch === "{" || ch === "(" || ch === "[") d++;
      else if (ch === "}" || ch === ")" || ch === "]") d--;
    }
  }
  return out.sort();
}

describe("paramExprs can bind every numeric operation field", () => {
  it("finds a plausible number of numeric fields", () => {
    // The control. A brace walk that drifts leaves the list empty and the
    // assertion below trivially true — the vacuous green this repo keeps meeting.
    expect(numericOpFields().length).toBeGreaterThan(30);
  });

  it("leaves none of them unbindable", () => {
    const unbound = numericOpFields().filter((f) => !OP_PARAM_KEYS.includes(f));
    expect(
      unbound,
      `numeric CAMOperation fields missing from OP_PARAMS. A paramExprs entry for ` +
        `one of these is DROPPED WITHOUT ERROR, while llms.txt and ` +
        `docs/rcam-format-v3.md both promise an expression per numeric op field. ` +
        `Add a spec in src/model/variables.ts — the clamp belongs to the field's ` +
        `documented range, not to whatever the dialog row happens to do.`,
    ).toEqual([]);
  });
});

describe("a file's binding reaches the field it names", () => {
  it("resolves and clamps the relief threshold and boundary offset from a file", () => {
    // `displayUnit: "in"` is the point: an expression in `paramExprs` is millimetres
    // whatever the document's unit, so `"0.5*2"` is 1 mm and `"2"` clamps to the
    // threshold's schema maximum of 1. Loaded through a real file so the key has to
    // survive parse + apply, not just an in-memory operation.
    const doc = new CADDocument({ width: 100, height: 60 });
    doc.displayUnit = "in";
    doc.operations.push({
      id: "op1",
      name: "Relief",
      type: "engrave",
      entityIds: [],
      side: "outside",
      toolType: "ball-nose",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1500,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -3,
      stepdown: 3,
      stepover: 0.4,
      reliefWhiteThreshold: 0.96,
      reliefBoundaryOffset: 0,
      paramExprs: {
        reliefWhiteThreshold: "2",
        reliefBoundaryOffset: "0.5*2",
      },
    });

    const serialized = serializeDoc(doc, "test-relief-binding");
    const reloaded = new CADDocument({ width: 10, height: 10 });
    applyFile(reloaded, parseRcam(JSON.stringify(serialized)));

    const op = reloaded.operations.find((o) => o.id === "op1");
    expect(op, "the relief op must round-trip").toBeDefined();
    expect(op?.paramExprs).toEqual({
      reliefWhiteThreshold: "2",
      reliefBoundaryOffset: "0.5*2",
    });

    evaluateOperations(reloaded.operations, reloaded.variables, reloaded.stockThickness);
    expect(op?.reliefWhiteThreshold, "the threshold clamps to its documented maximum").toBe(1);
    expect(op?.reliefBoundaryOffset, "the offset resolves in millimetres whatever the unit").toBe(
      1,
    );
  });
});
