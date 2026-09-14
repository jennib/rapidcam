import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CAMOpType } from "../src/cam/types";

/**
 * Every toolpath type's badge is a badge.
 *
 * `.tp-badge-*` rules existed for four types — profile, engrave, score, drill —
 * and the other six inherited a base rule with no background at all. Measured
 * in the running app on the V-Carve Sign example:
 *
 *   VCV [tp-badge-vcarve]  background: rgba(0, 0, 0, 0)
 *   CHM [tp-badge-chamfer] background: rgba(0, 0, 0, 0)
 *   OUT [tp-badge-profile] background: rgb(47, 106, 168)
 *
 * so a three-toolpath job showed two grey words beside one blue pill, and the
 * pill encoded nothing but which types someone had got round to colouring.
 *
 * The base rule now paints a neutral chip, which makes a missing colour merely
 * plain instead of invisible — and this test is what stops the omission in the
 * first place, because a new op type otherwise ships with no rule and nothing
 * says so. `OP_BADGE`'s `Record<CAMOpType, string>` is the compiler's half of
 * the same job; CSS has no compiler.
 */

const ROOT = new URL("..", import.meta.url);
const CSS = readFileSync(fileURLToPath(new URL("src/style.css", ROOT)), "utf8");
const TYPES_SRC = readFileSync(fileURLToPath(new URL("src/cam/types.ts", ROOT)), "utf8");

/** The `CAMOpType` union, read from its declaration rather than re-listed here. */
function opTypes(): CAMOpType[] {
  const m = /export type CAMOpType =([\s\S]*?);/.exec(TYPES_SRC);
  if (!m) throw new Error("CAMOpType declaration not found");
  return [...m[1].matchAll(/"([a-z-]+)"/g)].map((x) => x[1] as CAMOpType);
}

describe("toolpath type badges", () => {
  // Control: the union is read, not assumed. A regex that stopped matching
  // would otherwise leave every assertion below iterating an empty list.
  it("reads the CAMOpType union", () => {
    const types = opTypes();
    expect(types.length).toBeGreaterThanOrEqual(10);
    expect(types).toContain("profile");
    expect(types).toContain("relief-rough");
    expect(types).toContain("face");
  });

  it("gives every op type a badge colour rule", () => {
    const missing = opTypes().filter((t) => !CSS.includes(`.tp-badge-${t} {`));
    expect(missing, `no .tp-badge-* rule for: ${missing.join(", ")}`).toEqual([]);
  });

  /**
   * Second control, on the detector: the check must actually fail for a type
   * that has no rule, or "every type has one" is satisfied by a `CSS` string
   * that happens to contain every substring.
   */
  it("would notice a type with no rule", () => {
    expect(CSS.includes(".tp-badge-nosuchtype {")).toBe(false);
  });

  /**
   * The base rule has to carry a visible chip, because it is what an unstyled
   * badge falls back to. Transparent is what caused the finding above.
   */
  it("gives the base badge a background of its own", () => {
    const base = /\.tp-badge \{([^}]*)\}/.exec(CSS);
    expect(base, ".tp-badge rule not found").toBeTruthy();
    expect(base?.[1]).toMatch(/background:/);
    expect(base?.[1]).not.toMatch(/background:\s*(transparent|none)/);
  });
});
