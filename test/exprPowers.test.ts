import { describe, expect, it } from "vitest";
import { evalExpr, validateExpr } from "../src/core/expr";

const NONE = new Map<string, number>();
const both = (s: string) => ({ value: evalExpr(s, NONE), ok: validateExpr(s, NONE) === null });

describe("a chain of powers", () => {
  it("groups from the right, as the evaluator says it does", () => {
    expect(both("2^3^2")).toEqual({ value: 512, ok: true });
    expect(both("2 ^ 3 ^ 2")).toEqual({ value: 512, ok: true });
    expect(both("2^(3^2)").value).toBe(512);
    expect(both("(2^3)^2").value).toBe(64);
    expect(both("2^2^-1").value).toBeCloseTo(Math.SQRT2, 12);
    expect(both("2^-2^2").value).toBeCloseTo(1 / 16, 12);
  });

  it("changes nothing that was read before", () => {
    expect(both("2^-1").value).toBe(0.5);
    expect(both("2^+3").value).toBe(8);
    expect(both("2*3^2").value).toBe(18);
    expect(both("10-2^3").value).toBe(2);
    // As a spreadsheet reads it, and as saved designs have it.
    expect(both("-2^2").value).toBe(4);
    for (const s of ["2^", "2^^3", "^2"]) expect(both(s)).toEqual({ value: null, ok: false });
  });
});

describe("the check and the calculation agree", () => {
  it("that a result too large to hold is not a value", () => {
    for (const s of ["10^400", "-(10^400)", "10^400 - 10^400", "1/0", "0/0", "(0-8)^0.5"]) {
      expect(both(s), s).toEqual({ value: null, ok: false });
    }
    expect(both("10^300").ok).toBe(true);
  });
});
