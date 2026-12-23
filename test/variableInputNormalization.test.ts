import { describe, it, expect } from "vitest";
import { parseLength, tidyNumbers } from "../src/core/units";
import { evalExpr } from "../src/core/expr";

describe("Variable and length input normalization", () => {
  it("parses numbers with decimal comma separators", () => {
    expect(parseLength("922,5", "mm")).toBeCloseTo(922.5);
    expect(parseLength("922,5mm", "mm")).toBeCloseTo(922.5);
    expect(parseLength("0922,5", "mm")).toBeCloseTo(922.5);
  });

  it("evaluates expressions with decimal comma separators", () => {
    const vars = new Map([["var1", 10]]);
    expect(evalExpr("922,5", vars)).toBeCloseTo(922.5);
    expect(evalExpr("0922,5 + var1", vars)).toBeCloseTo(932.5);
  });

  it("normalizes leading zeroes and commas", () => {
    expect(tidyNumbers("0922,5")).toBe("922.5");
    expect(tidyNumbers("0922.5")).toBe("922.5");
    expect(tidyNumbers("922,5")).toBe("922.5");
    expect(tidyNumbers("050")).toBe("50");
    expect(tidyNumbers("-007")).toBe("-7");
    expect(tidyNumbers("w*010 + 05")).toBe("w*10 + 5");
  });

  it("keeps a zero that is part of the number", () => {
    // 3.05 became 3.5: a word boundary also sits between the point and the zero.
    for (const s of ["0.5", "3.05", "10.005", "0.05", ".05", "100", "w * 1.05", "w_01", "0"])
      expect(tidyNumbers(s)).toBe(s);
    expect(tidyNumbers("3,05")).toBe("3.05");
    expect(tidyNumbers("03.05")).toBe("3.05");
  });
});
