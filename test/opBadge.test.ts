// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CAMOperation, CAMOpType } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { TP_PALETTE } from "../src/ui/camBar/opColors";
import { mountCamBar } from "./support/camBar";

/**
 * Every toolpath's badge is a badge: a code, on the colour of its path on the drawing.
 *
 * The badges used to have a colour per TYPE, one CSS rule each, and six of the ten types
 * had none: a V-carve job showed two grey words beside one blue pill. A path's colour
 * needs no list to be complete, so what is left to hold is that every type has a code of
 * its own and that the code can be read on every colour a path can have.
 */

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const CSS = read("src/style.css");

/** The `CAMOpType` union, read from its declaration rather than re-listed here. */
function opTypes(): CAMOpType[] {
  const m = /export type CAMOpType =([\s\S]*?);/.exec(read("src/cam/types.ts"));
  if (!m) throw new Error("CAMOpType declaration not found");
  return [...m[1].matchAll(/"([a-z-]+)"/g)].map((x) => x[1] as CAMOpType);
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("toolpath badges", () => {
  it("gives every type a code of its own", () => {
    const types = opTypes();
    // Control: the union was read, not an empty list.
    expect(types).toContain("relief-rough");
    expect(types.length).toBeGreaterThanOrEqual(10);

    const doc = new CADDocument({ width: 100, height: 100 }, "mm");
    doc.operations = types.map(
      (type, i) =>
        ({
          id: `op${i}`,
          name: type,
          type,
          side: "outside",
          entityIds: [],
          toolType: "end-mill",
          toolNumber: 1,
          diameter: 6,
          feedrate: 800,
          plungeRate: 300,
          spindleSpeed: 18000,
          safeZ: 5,
          depth: -5,
          stepdown: 1,
          stepover: 0.4,
        }) as CAMOperation,
    );
    const host = document.createElement("div");
    mountCamBar(host, doc);
    const badges = [...host.querySelectorAll(".tp-op-item .tp-badge-path")];
    expect(badges).toHaveLength(types.length);
    const codes = badges.map((b) => b.textContent);
    for (const c of codes) expect(c).toMatch(/^[A-Z]{3}$/);
    expect(new Set(codes).size, codes.join(" ")).toBe(types.length);
  });

  it("can be read on every path colour", () => {
    const rule = /\.tp-badge-path \{([^}]*)\}/.exec(CSS)?.[1] ?? "";
    expect(rule).toMatch(/background: var\(--tp-color/);
    const text = /[^-]color: (#[0-9a-f]{6})/.exec(rule)?.[1];
    expect(text, "no text colour in the rule").toBeTruthy();
    // Control: the maths, and that it can fail.
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast(TP_PALETTE[0], "#ffffff")).toBeLessThan(4.5);
    for (const c of TP_PALETTE) expect(contrast(c, text as string), c).toBeGreaterThanOrEqual(4.5);
  });
});
