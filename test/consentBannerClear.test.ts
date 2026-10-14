// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BACKDROP_SELECTOR } from "../src/ui/modal";

/**
 * The analytics banner must not sit on a dialog's buttons.
 *
 * Found by driving the app as a first-time user: the banner is a top-layer popover, so it paints
 * above every dialog that is not itself top-layer. At 1366x768 (the commonest laptop screen) and
 * smaller it covered New Project's Cancel and Create Project, and a newcomer could not press the
 * button they had opened the dialog for. The end-to-end spec drives the real layout; this holds the
 * CSS rule to the app's own idea of "a dialog is open", which CSS cannot import.
 */

const css = readFileSync("src/style.css", "utf8");

/** The `:has(...)` argument of the rule that hides the banner, split into its selectors. */
function hiddenWhile(): string[] | null {
  const m = /body:has\(([^)]*)\)\s+#analytics-consent-banner\s*\{([^}]*)\}/.exec(css);
  if (!m || !/visibility:\s*hidden/.test(m[2])) return null;
  return m[1].split(",").map((s) => s.trim());
}

describe("the consent banner steps aside for dialogs", () => {
  it("has a rule that hides it while a dialog is open", () => {
    expect(hiddenWhile()).not.toBeNull();
  });

  it("hides it for exactly the backdrops modal.ts counts as a dialog", () => {
    const expected = BACKDROP_SELECTOR.split(",").map((s) => s.trim());
    expect(hiddenWhile()?.sort()).toEqual(expected.sort());
  });

  it("does not hide it with display or by taking it out of the DOM, which would drop its focus and state", () => {
    const m = /body:has\([^)]*\)\s+#analytics-consent-banner\s*\{([^}]*)\}/.exec(css);
    expect(m?.[1]).not.toMatch(/display\s*:/);
  });
});
