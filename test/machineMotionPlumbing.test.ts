import { beforeEach, describe, expect, test, vi } from "vitest";
import { estimateOpSeconds, generateGCode } from "../src/cam/gcode";
import { estimateGCodeTime, formatDuration, type MachineMotion } from "../src/cam/timeEstimate";
import type { CAMOperation } from "../src/cam/types";
import { setMotion } from "../src/core/prefs";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { estimateOptsFromPrefs, gcodeOptionsFromPrefs } from "../src/ui/camBar/gcodeOptions";

/**
 * The machine's speeds reaching every place a time is produced.
 *
 * `timeEstimateMotion.test.ts` proves the maths; `estimateCallers.test.ts` proves
 * every caller passes SOMETHING. This proves the something is right: that what is
 * saved in Machine Settings is what each surface times with, that a laser is never
 * timed with the mill's numbers, and that the printed header and the on-screen
 * figure agree.
 */

function fakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as unknown as Storage;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", fakeLocalStorage());
});

function millDoc(): { doc: CADDocument; op: CAMOperation } {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 100, y: 100 }));
  const op: CAMOperation = {
    id: "op0",
    name: "profile 0",
    type: "profile",
    side: "outside",
    entityIds: [rect.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
  };
  doc.operations.push(op);
  return { doc, op };
}

const SPEEDS: MachineMotion = { rapidXY: 6000, rapidZ: 1500, accel: 150 };

describe("what is saved is what the options carry", () => {
  test("a mill is timed with the saved speeds", () => {
    const { doc } = millDoc();
    setMotion(SPEEDS);
    expect(estimateOptsFromPrefs(doc).motion).toEqual(SPEEDS);
    expect(gcodeOptionsFromPrefs(doc).motion).toEqual(SPEEDS);
  });

  test("unset stays unset — nothing is filled in", () => {
    const { doc } = millDoc();
    expect(estimateOptsFromPrefs(doc).motion).toBeNull();
    expect(gcodeOptionsFromPrefs(doc).motion).toBeNull();
  });

  test.each(["laser", "laser-rotary"] as const)(
    "a %s program is never timed with the mill's speeds",
    (kind) => {
      setMotion(SPEEDS);
      const doc = new CADDocument({ width: 200, height: 200 });
      // Positive control first: the same speeds ARE offered to a mill, so the
      // null below is the laser exclusion and not an empty profile.
      expect(estimateOptsFromPrefs(doc).motion).toEqual(SPEEDS);
      doc.machineKind = kind;
      expect(estimateOptsFromPrefs(doc).motion).toBeNull();
      expect(gcodeOptionsFromPrefs(doc).motion).toBeNull();
    },
  );
});

describe("the machine's speeds reach the times that are shown", () => {
  test("the header comment is the estimate under those speeds", () => {
    const { doc, op } = millDoc();
    const plain = generateGCode([op], doc, {});
    const timed = generateGCode([op], doc, { motion: SPEEDS });
    const hdr = (g: string) => g.match(/^; Estimated run time: .+$/m)?.[0];
    expect(hdr(plain), "no speeds → a header all the same").toBeTruthy();
    // It differs — the speeds changed the printed number, not just a hidden one.
    expect(hdr(timed)).not.toBe(hdr(plain));
    // And it is exactly what a fresh estimate of that program says (the comment
    // itself is inert, so it does not feed back into its own estimate).
    const est = estimateGCodeTime(timed, { motion: SPEEDS });
    expect(hdr(timed)).toContain(`${formatDuration(est.seconds)} (cut`);
  });

  test("a program never changes because of the speeds — only its time does", () => {
    const { doc, op } = millDoc();
    const strip = (g: string) => g.replace(/^; Estimated run time:[^\n]*\n/m, "");
    expect(strip(generateGCode([op], doc, { motion: SPEEDS }))).toBe(
      strip(generateGCode([op], doc, {})),
    );
  });

  test("the per-op estimate uses them", () => {
    const { doc, op } = millDoc();
    const plain = estimateOpSeconds(op, doc, {});
    const timed = estimateOpSeconds(op, doc, { motion: SPEEDS });
    // A rectangle has four corners and a ramp: accounting for acceleration can
    // only add time to a cut that is otherwise at constant feed.
    expect(timed).toBeGreaterThan(plain);
  });

  test("a stronger machine finishes sooner", () => {
    const { doc, op } = millDoc();
    const weak = estimateOpSeconds(op, doc, { motion: { ...SPEEDS, accel: 50 } });
    const strong = estimateOpSeconds(op, doc, { motion: { ...SPEEDS, accel: 800 } });
    expect(strong).toBeLessThan(weak);
  });
});
