// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateGCode, type GCodeOptions } from "../src/cam/gcode";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * A job with two tools and no automatic tool changer makes the program stop at each
 * tool change. The stop is an active M0 line after the manual-change marker, unless
 * Machine Settings has turned it off. The built-in sender already pauses at its own
 * marker, so it must not send that M0 a second time.
 */

function twoToolDoc(): { doc: CADDocument; ops: CAMOperation[] } {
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
  const ops = [base, { ...base, id: "o2", name: "two", toolNumber: 2, diameter: 3 }];
  doc.operations = ops;
  return { doc, ops };
}

function lines(opts: GCodeOptions): string[] {
  const { doc, ops } = twoToolDoc();
  return generateGCode(ops, doc, opts).split("\n");
}

describe("a manual tool change pauses by default", () => {
  it("writes an active M0 on the line after the manual-change marker", () => {
    const l = lines({});
    const i = l.findIndex((x) => x.startsWith("; *** Manual tool change"));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(l[i + 1]).toMatch(/^M0\b/);
    expect(l[i + 1]).not.toMatch(/^;/);
  });

  it("control: with the setting off, the M0 is a comment again, and no active M0 is written", () => {
    const l = lines({ pauseAtManualToolChange: false });
    const i = l.findIndex((x) => x.startsWith("; *** Manual tool change"));
    expect(l[i + 1]).toMatch(/^; M0 ; uncomment/);
    expect(l.some((x) => /^M0\b/.test(x))).toBe(false);
  });

  it("a machine with an automatic tool changer never gets the manual M0", () => {
    const l = lines({ hasToolChanger: true });
    expect(l.some((x) => /^M0\b/.test(x))).toBe(false);
    expect(l.some((x) => /^T\d+ M6\b/.test(x))).toBe(true);
  });
});

describe("the Machine Settings switch", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("is on until someone turns it off", async () => {
    const prefs = await import("../src/core/prefs");
    expect(prefs.getPauseAtManualToolChange()).toBe(true);
    prefs.setPauseAtManualToolChange(false);
    expect(prefs.getPauseAtManualToolChange()).toBe(false);
    prefs.setPauseAtManualToolChange(true);
    expect(prefs.getPauseAtManualToolChange()).toBe(true);
  });
});

describe("the built-in sender pauses once at a manual tool change", () => {
  it("does not send the M0 that follows its own marker", async () => {
    const { WebSerialEngine } = await import("../src/io/webserial");
    const engine = new WebSerialEngine();
    const sent: string[] = [];
    vi.spyOn(engine, "sendCommand").mockImplementation(async (cmd: string) => {
      sent.push(cmd);
      return "ok";
    });
    const gcode = [
      "; *** Manual tool change to T2 (⌀3.00mm) ***",
      "M0 ; pause for manual tool change",
      "G1 X10 F500",
    ].join("\n");

    const progress = engine.streamProgram(gcode, {
      hasToolChanger: false,
      onToolChange: () => setTimeout(() => engine.resumeToolChange(), 0),
    });
    expect((await progress).status).toBe("completed");
    expect(sent.some((c) => /^M0\b/.test(c))).toBe(false);
    expect(sent).toContain("G1 X10 F500");
  });

  it("control: an M0 that is not right after a marker is still sent", async () => {
    const { WebSerialEngine } = await import("../src/io/webserial");
    const engine = new WebSerialEngine();
    const sent: string[] = [];
    vi.spyOn(engine, "sendCommand").mockImplementation(async (cmd: string) => {
      sent.push(cmd);
      return "ok";
    });
    const gcode = ["G0 X1 Y1", "M0 ; a pause the program asked for", "G1 X10 F500"].join("\n");

    const progress = await engine.streamProgram(gcode, { hasToolChanger: false });
    expect(progress.status).toBe("completed");
    expect(sent.some((c) => /^M0\b/.test(c))).toBe(true);
  });
});
