/**
 * The Construction Mode toggle has to *look* different when it is armed, because
 * arming it silently changes what the next shape you draw IS. Twice now it
 * stopped looking different and nothing reddened:
 *
 *  - 7c3ca5a swapped the checkbox for a `<span class="cm-led">` dot and, since
 *    the dot carried the state, flattened `.props-construction-btn.active` to be
 *    byte-identical to the inactive rule.
 *  - 531f80d ("UX chagnes") swapped the LED back to a checkbox but left BOTH the
 *    now-orphaned `.cm-led` rules and that flattened `.active` rule. The button
 *    was left with no on-appearance at all.
 *
 * On top of that the app never declared `color-scheme`, so Chrome painted native
 * controls light: an UNCHECKED checkbox is a solid white box, the brightest
 * element in the properties panel. "Construction Mode [ ]" therefore read as
 * switched ON, and was reported as the per-item Construction property turning
 * the general toggle on. It never did — it only looked that way. `accent-color`
 * was already set and does not help: it colours the CHECKED state only.
 *
 * These are text assertions over the stylesheet, not pixels; they cannot see
 * that two colours are *perceptibly* different, only that the app still draws
 * the distinction it claims to. The pixel check is e2e's job.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const propertiesBar = readFileSync(join(repoRoot, "src/ui/propertiesBar.ts"), "utf8");

/**
 * Comments are stripped before anything is parsed, and both reasons are real
 * failures this file hit while being written: a `/* ... *\/` block inside a rule
 * puts a stray `:` ahead of the first declaration, so the property split reads
 * the prose instead of the property; and the `.cm-*` scan below otherwise
 * matches a class merely *named* in a comment — including the ones in this
 * file's own header, which would make the drift guard fire on its own docs.
 */
const css = readFileSync(join(repoRoot, "src/style.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/**
 * Body of the last rule whose selector list is exactly `selector`.
 *
 * Scanned by splitting on braces rather than by building a regex out of the
 * selector: a selector is full of regex metacharacters, and hand-escaping it
 * is how this file failed the first time it was written.
 */
function ruleBody(selector: string): string | null {
  let body: string | null = null;
  let cursor = 0;
  while (cursor < css.length) {
    const open = css.indexOf("{", cursor);
    if (open === -1) break;
    const close = css.indexOf("}", open);
    if (close === -1) break;
    const prelude = css.slice(cursor, open);
    // The selector is whatever follows the previous rule's closing brace.
    const sel = prelude.slice(prelude.lastIndexOf("}") + 1).trim();
    if (sel === selector) body = css.slice(open + 1, close);
    cursor = close + 1;
  }
  return body;
}

/** Value of `prop` in a rule body, or null if the rule does not set it. */
function declaration(body: string, prop: string): string | null {
  for (const decl of body.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    if (decl.slice(0, colon).trim() === prop) return decl.slice(colon + 1).trim();
  }
  return null;
}

describe("Construction Mode toggle appearance", () => {
  it("declares color-scheme: dark, so an unchecked box is not painted white", () => {
    const root = ruleBody(":root");
    expect(root, "no :root block in style.css").toBeTruthy();
    expect(declaration(root as string, "color-scheme")).toBe("dark");
  });

  it("the armed button does not look identical to the idle one", () => {
    const idle = ruleBody(".props-content .props-construction-btn");
    const armed = ruleBody(".props-content .props-construction-btn.active");
    expect(idle, "idle rule missing").toBeTruthy();
    expect(armed, "armed rule missing").toBeTruthy();
    const idleBg = declaration(idle as string, "background");
    const armedBg = declaration(armed as string, "background");
    expect(armedBg, ".active must set a background").toBeTruthy();
    expect(
      armedBg,
      "`.active` repeats the idle background — the armed state is invisible",
    ).not.toBe(idleBg);
  });

  /**
   * The drift guard for 531f80d's actual failure mode. `refresh()` updates the
   * indicator through `querySelector(".cm-…")` and skips silently when that
   * returns null (`if (cb)`), so renaming the indicator in the markup without
   * renaming it in the query leaves a toggle that never shows its own state —
   * no error, no red test, just a control that has stopped reporting. Both
   * halves live in this one file, which is the only reason it can be checked
   * cheaply; the stylesheet's `.cm-led` rules were the same drift one layer out.
   */
  it("the indicator the panel builds is the one refresh() looks up", () => {
    const built = propertiesBar.match(/<input[^>]*class="(cm-[\w-]+)"/);
    const queried = propertiesBar.match(/querySelector\("\.(cm-[\w-]+)"\)/);
    expect(built, "no cm-* indicator found in the button markup").toBeTruthy();
    expect(queried, "no cm-* indicator looked up in refresh()").toBeTruthy();
    expect(
      (queried as RegExpMatchArray)[1],
      "the built indicator and the queried one have drifted — the lookup returns " +
        "null and the toggle silently stops showing whether it is armed",
    ).toBe((built as RegExpMatchArray)[1]);
  });
});
