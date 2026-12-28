import { describe, it, expect } from "vitest";
import {
  parseLength,
  formatCanvasSize,
  formatFeed,
  formatInchFraction,
  formatLength,
  formatNativeLength,
  fromMM,
  toMM,
} from "../src/core/units";

describe("formatLength (mm -> display-unit rounding)", () => {
  it("never leaks a raw float when mm doesn't divide evenly into inches", () => {
    // Regression: the CAM Add-Toolpath dialog fix (camBar.ts) originally wired
    // several fields through raw `fromMM` with no rounding, reproducing the
    // exact "-19.049999999999997mm" bug the fix was meant to close — just in
    // the mm->in direction instead. 19.05mm = 0.75in exactly, but the raw JS
    // division is 0.7500000000000001 — formatLength must round that away.
    expect(formatLength(-19.05, "in")).toBe("-0.750");
    expect(formatLength(5, "in")).toBe("0.197"); // 3 decimals for inches
    expect(formatLength(6.35, "in")).toBe("0.250");
  });

  it("rounds mm to 2 decimals", () => {
    expect(formatLength(3, "mm")).toBe("3.00");
    expect(formatLength(19.05, "mm")).toBe("19.05");
  });

  it("round-trips through toMM without drift beyond its own rounding", () => {
    for (const mm of [3, -19.05, 6.35, 100, 0.1]) {
      const shown = formatLength(mm, "in");
      const back = toMM(parseFloat(shown), "in");
      expect(back).toBeCloseTo(mm, 2); // within the display's own precision
    }
  });
});

describe("formatFeed (mm/min -> display-unit/min rounding)", () => {
  it("rounds to whole mm/min and one decimal of in/min", () => {
    expect(formatFeed(1000, "mm")).toBe("1000");
    expect(formatFeed(1000, "in")).toBe(fromMM(1000, "in").toFixed(1));
    expect(formatFeed(1000, "in")).toBe("39.4");
  });

  it("never leaks a raw float in either unit", () => {
    expect(formatFeed(300, "in")).not.toMatch(/\d{5,}/); // no long decimal tail
    expect(formatFeed(300, "mm")).toBe("300");
  });
});

describe("formatInchFraction (nominal cutter sizes as fractions)", () => {
  it("names the common imperial cutter sizes", () => {
    expect(formatInchFraction(0.25)).toBe("1/4");
    expect(formatInchFraction(0.125)).toBe("1/8");
    expect(formatInchFraction(0.375)).toBe("3/8");
    expect(formatInchFraction(0.5)).toBe("1/2");
    expect(formatInchFraction(0.75)).toBe("3/4");
    expect(formatInchFraction(0.0625)).toBe("1/16");
    expect(formatInchFraction(0.9375)).toBe("15/16");
  });

  it("handles whole and mixed numbers", () => {
    expect(formatInchFraction(1)).toBe("1");
    expect(formatInchFraction(1.5)).toBe("1 1/2");
    expect(formatInchFraction(1.0625)).toBe("1 1/16");
  });

  it("returns null for non-nominal or invalid values", () => {
    expect(formatInchFraction(0.197)).toBeNull(); // 5mm — not a /64 fraction
    expect(formatInchFraction(-0.25)).toBeNull();
    expect(formatInchFraction(Number.NaN)).toBeNull();
  });
});

describe("formatNativeLength (tool identity: native unit + fraction)", () => {
  it("shows imperial tools as fractions with a quote", () => {
    expect(formatNativeLength(3.175, "in")).toBe('1/8"');
    expect(formatNativeLength(6.35, "in")).toBe('1/4"');
  });

  it("shows metric tools as mm", () => {
    expect(formatNativeLength(6, "mm")).toBe("6.00 mm");
    expect(formatNativeLength(3, "mm")).toBe("3.00 mm");
  });

  it("falls back to a decimal for a non-nominal imperial value", () => {
    expect(formatNativeLength(5, "in")).toBe("0.197 in");
  });
});

describe("formatCanvasSize (welcome-screen sheet summary)", () => {
  // Regression: welcomeScreen.ts interpolated `canvas.width`/`canvas.height`
  // straight into `${w} × ${h} ${unit}`. A canvas is stored in mm like all other
  // geometry, so a file whose displayUnit is "in" rendered raw millimetres
  // wearing an inch label — a 300×200 mm sheet read "300 × 200 in". No shipped
  // example uses inches, so only the user's own Recents could show it.
  it("converts to inches instead of labelling millimetres as inches", () => {
    expect(formatCanvasSize(300, 200, "in")).toBe("11.81 × 7.87 in");
  });

  // Positive control: the mm path must still render, so the assertion above
  // cannot pass by the formatter returning nothing.
  it("leaves a millimetre sheet at its stored size", () => {
    expect(formatCanvasSize(300, 200, "mm")).toBe("300 × 200 mm");
  });

  // The float that exposed the bug: examples/tumbler-wrap.rcam is 120 mm by
  // π×80 mm of wrap, and stored the full 251.32741228718345.
  it("rounds a wrapped rotary sheet to whole millimetres", () => {
    expect(formatCanvasSize(120, 251.32741228718345, "mm")).toBe("120 × 251 mm");
  });
});

describe("the sign of a mixed fraction whose whole part is zero", () => {
  it("is the one that was typed", () => {
    expect(parseLength("-0 1/4in", "mm")).toBeCloseTo(-6.35, 9);
    expect(parseLength("-0 3/8", "in")).toBeCloseTo(-9.525, 9);
  });
  it("leaves the others as they were", () => {
    expect(parseLength("0 1/4in", "mm")).toBeCloseTo(6.35, 9);
    expect(parseLength("-1 1/4in", "mm")).toBeCloseTo(-31.75, 9);
    expect(parseLength("1 1/4in", "mm")).toBeCloseTo(31.75, 9);
    expect(parseLength("-1/4in", "mm")).toBeCloseTo(-6.35, 9);
  });
});
