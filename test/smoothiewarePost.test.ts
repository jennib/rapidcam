// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { generateGCode, type GCodeOptions, getPostProcessor } from "../src/cam/gcode";
import { generateLaserGCode } from "../src/cam/lasergcode";
import { lintGCode } from "../src/cam/lint";
import { Smoothieware } from "../src/cam/postprocessors/smoothie";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * The Smoothieware mill post. Every difference from GRBL here is one where the GRBL
 * line would be ACKNOWLEDGED and do the wrong thing, read from the firmware source
 * (Smoothieware `edge`: GcodeDispatch.cpp, Robot.cpp, Player.cpp):
 *  - `M0` is a no-op (its case is commented out; unknown codes answer `ok`), so a
 *    tool-change pause must be `M600`;
 *  - there is no `M6`, so `T2 M6` would cut on with T1: tool changes are manual;
 *  - `M30` deletes an SD file unless grbl_mode is on, so the program ends `M2`;
 *  - a bare `S` never reaches the spindle module, so a speed change is `M3 S`.
 * Each is asserted against the GRBL post as a control, so a test that passes
 * because the generator wrote nothing at all cannot pass here.
 */

function job(): { doc: CADDocument; ops: CAMOperation[] } {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 50 }));
  const base: CAMOperation = {
    id: "o1",
    name: "one",
    type: "profile",
    entityIds: [r.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -2,
    stepdown: 1,
    stepover: 0.4,
  };
  const ops = [
    base,
    // Same tool, new speed: a speed change without a tool change.
    { ...base, id: "o2", name: "two", spindleSpeed: 12000 },
    // A new tool: a tool change.
    { ...base, id: "o3", name: "three", toolNumber: 2, diameter: 3 },
  ];
  doc.operations = ops;
  return { doc, ops };
}

function lines(postProcessor: string, opts: GCodeOptions = {}): string[] {
  const { doc, ops } = job();
  return generateGCode(ops, doc, { postProcessor, ...opts }).split("\n");
}

/** The code part of each line: what the controller acts on. */
const active = (l: string[]) => l.map((x) => x.split(";")[0].trim()).filter(Boolean);

describe("Smoothieware mill post", () => {
  it("is what the 'smoothie' id resolves to, and names itself in the header", () => {
    expect(getPostProcessor("smoothie")).toBeInstanceOf(Smoothieware);
    expect(lines("smoothie")).toContain("; Post-processor: smoothie");
  });

  it("pauses a manual tool change with M600, never the M0 it would ignore", () => {
    const l = lines("smoothie");
    const i = l.findIndex((x) => x.startsWith("; *** Manual tool change to T2"));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(l[i + 1]).toMatch(/^M600\b/);
    expect(active(l).some((c) => /^M0\b/.test(c))).toBe(false);
    // Control: GRBL writes M0 at the same place.
    const g = lines("grbl");
    expect(g[g.findIndex((x) => x.startsWith("; *** Manual tool change to T2")) + 1]).toMatch(/^M0\b/);
  });

  it("with pausing turned off, writes the M600 commented out", () => {
    const l = lines("smoothie", { pauseAtManualToolChange: false });
    const i = l.findIndex((x) => x.startsWith("; *** Manual tool change to T2"));
    expect(l[i + 1]).toMatch(/^; M600 ; uncomment/);
    expect(active(l).some((c) => /^M600\b/.test(c))).toBe(false);
  });

  it("never writes M6, even with an automatic tool changer ticked", () => {
    const l = lines("smoothie", { hasToolChanger: true });
    expect(active(l).some((c) => /\bM0?6\b/.test(c))).toBe(false);
    expect(l.some((x) => x.startsWith("; *** Manual tool change to T2"))).toBe(true);
    expect(active(l)).toContain("M600");
    // Control: the GRBL post honours the changer.
    expect(active(lines("grbl", { hasToolChanger: true }))).toContain("T2 M6");
  });

  it("ends the program with M2, not the M30 that can mean 'delete from SD'", () => {
    const a = active(lines("smoothie"));
    expect(a[a.length - 1]).toBe("M2");
    expect(a).not.toContain("M30");
    const g = active(lines("grbl"));
    expect(g[g.length - 1]).toBe("M30");
  });

  it("changes spindle speed with M3 S, not a bare S word", () => {
    const a = active(lines("smoothie"));
    expect(a).toContain("M3 S12000");
    expect(a.some((c) => /^S\d/.test(c))).toBe(false);
    expect(active(lines("grbl"))).toContain("S12000");
  });

  it("flattens beziers rather than writing LinuxCNC's G5", () => {
    expect(new Smoothieware().engraveBezier).toBe(getPostProcessor("grbl").engraveBezier);
  });

  it("an empty program still ends with M2", () => {
    const doc = new CADDocument({ width: 10, height: 10 });
    expect(generateGCode([], doc, { postProcessor: "smoothie" })).toBe("; No toolpaths\nM2\n");
    expect(generateGCode([], doc, { postProcessor: "grbl" })).toBe("; No toolpaths\nM30\n");
  });
});

describe("pre-flight reads M600 as a real pause", () => {
  const ctx = { bounds: { xMin: -1000, xMax: 1000, yMin: -1000, yMax: 1000 }, zTop: 0, zBottom: -10 };
  const missing = (g: string[]) =>
    lintGCode(g.join("\n"), ctx as never).some((f) => f.code === "missing-tool-change");

  it("does not warn when the M600 is active", () => {
    expect(missing(lines("smoothie"))).toBe(false);
  });
  it("control: warns when it is commented out", () => {
    expect(missing(lines("smoothie", { pauseAtManualToolChange: false }))).toBe(true);
  });
});

describe("the built-in sender pauses once at a Smoothieware tool change", () => {
  it("does not send the M600 that follows its own marker", async () => {
    const { WebSerialEngine } = await import("../src/io/webserial");
    const engine = new WebSerialEngine();
    const sent: string[] = [];
    vi.spyOn(engine, "sendCommand").mockImplementation(async (cmd: string) => {
      sent.push(cmd);
      return "ok";
    });
    const gcode = [
      "; *** Manual tool change to T2 (dia 3mm) ***",
      "M600 ; pause for manual tool change - resume to continue",
      "G1 X10 F500",
    ].join("\n");
    const progress = engine.streamProgram(gcode, {
      hasToolChanger: false,
      onToolChange: () => setTimeout(() => engine.resumeToolChange(), 0),
    });
    expect((await progress).status).toBe("completed");
    expect(sent.some((c) => /^M600\b/.test(c))).toBe(false);
    expect(sent).toContain("G1 X10 F500");
  });
});

describe("Smoothieware laser post", () => {
  it("also ends with M2", () => {
    const doc = new CADDocument({ width: 100, height: 100 });
    doc.machineKind = "laser";
    const c = doc.add(new CircleEntity({ x: 50, y: 50 }, 10));
    const op = { ...job().ops[0], entityIds: [c.id] };
    const end = (postProcessor: string) => {
      const a = generateLaserGCode([op], doc, { postProcessor })
        .split("\n")
        .map((x) => x.split(";")[0].trim())
        .filter(Boolean);
      return a[a.length - 1];
    };
    expect(end("smoothie")).toBe("M2");
    expect(end("grbl-dynamic")).toBe("M30");
  });
});
