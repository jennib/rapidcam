// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { lintGCode, type LintContext, type LintFinding } from "../src/cam/lint";
import { setLocaleSetting } from "../src/i18n";
import { lintMessage } from "../src/ui/lintMessages";

/**
 * A move-stream finding (out-of-bounds, rapid-through-stock) knows only a G-code
 * line. The toolpath header above that line is what tells the user which toolpath
 * to fix, so the message names it, and says where the fix is.
 */

const CTX: LintContext = {
  bounds: { xMin: 0, xMax: 100, yMin: 0, yMax: 80 },
  zTop: 0,
  zBottom: -10,
  machineKind: "mill",
};
const HEADER = `; --- Profile (outside) "Outline"  T1 ⌀3mm flat  depth:-3mm ---`;

function finding(g: string, code: string): LintFinding {
  const f = lintGCode(g, CTX).find((x) => x.code === code);
  if (!f) throw new Error(`no ${code} finding in fixture`);
  return f;
}

afterEach(() => setLocaleSetting("en"));

describe("move-stream findings name the toolpath", () => {
  const OUT = [HEADER, "G0 X10 Y10", "G1 Z-3 F300", "G1 X120 Y10 F300", "G0 Z5"].join("\n");
  const RAPID = [HEADER, "G0 X10 Y10", "G1 Z-3 F300", "G0 X50 Y50", "G0 Z5"].join("\n");

  it("out-of-bounds says which toolpath, and where the fix is", () => {
    const f = finding(OUT, "out-of-bounds");
    expect(f.params?.opName).toBe("Outline");
    expect(f.message).toContain(`in toolpath "Outline"`);
    expect(f.message).toContain("Settings");
    expect(f.message).not.toContain("Check the toolpath fits");
  });

  it("rapid-through-stock says which toolpath", () => {
    const f = finding(RAPID, "rapid-through-stock");
    expect(f.params?.opName).toBe("Outline");
    expect(f.message).toContain(`in toolpath "Outline"`);
  });

  it("over-deep says which toolpath cuts through the stock bottom", () => {
    const g = [HEADER, "G0 X10 Y10", "G1 Z-3 F300", "G1 X20 Y10 Z-12 F300", "G0 Z5"].join("\n");
    const f = finding(g, "over-deep");
    expect(f.params?.opName).toBe("Outline");
    expect(f.message).toContain(`in toolpath "Outline"`);
  });

  it("fast-plunge says which toolpath plunges too fast", () => {
    const g = [HEADER, "G1 X10 Y10 F300", "G1 Z-3 F300", "G0 Z5"].join("\n");
    const f = finding(g, "fast-plunge");
    expect(f.params?.opName).toBe("Outline");
    expect(f.message).toContain(`in toolpath "Outline"`);
  });

  it("the localized over-deep and fast-plunge sentences carry the toolpath name", () => {
    const over = finding([HEADER, "G0 X10 Y10", "G1 Z-3 F300", "G1 X20 Y10 Z-12 F300"].join("\n"), "over-deep");
    const plunge = finding([HEADER, "G1 X10 Y10 F300", "G1 Z-3 F300"].join("\n"), "fast-plunge");
    setLocaleSetting("fr");
    expect(lintMessage(over)).toContain("dans la trajectoire « Outline »");
    expect(lintMessage(plunge)).toContain("dans la trajectoire « Outline »");
    setLocaleSetting("es");
    expect(lintMessage(plunge)).toContain(`en la trayectoria "Outline"`);
    setLocaleSetting("zh-CN");
    expect(lintMessage(over)).toContain("刀路“Outline”");
  });

  it("control: with no header the message names no toolpath and keeps its shape", () => {
    const g = ["G0 X10 Y10", "G1 Z-3 F300", "G1 X120 Y10 F300", "G0 Z5"].join("\n");
    const f = finding(g, "out-of-bounds");
    expect(f.params?.opName).toBeUndefined();
    expect(f.message).not.toContain("in toolpath");
    expect(f.message).toContain("first at line 3");
  });

  it("the localized sentence names the toolpath in its own phrasing", () => {
    const f = finding(OUT, "out-of-bounds");
    setLocaleSetting("fr");
    expect(lintMessage(f)).toContain("dans la trajectoire « Outline »");
    setLocaleSetting("es");
    expect(lintMessage(f)).toContain(`en la trayectoria "Outline"`);
    setLocaleSetting("zh-CN");
    expect(lintMessage(f)).toContain("刀路“Outline”");
  });
});
