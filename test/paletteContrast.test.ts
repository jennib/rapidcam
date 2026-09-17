import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { COLORS, TOKEN_MIRRORS } from "../src/view/colors";

/**
 * The palette's contrast guard.
 *
 * Three greys — --text-dim (#8b909c), --text-muted (#888) and --muted (#9aa4b2) —
 * had drifted apart with nothing making them agree, and two of them failed WCAG AA
 * on the elevated --panel-2 surface (4.06:1 and 3.66:1). They are now one token.
 * This is what stops the next grey from regressing it: a comment in style.css
 * claiming "this clears AA" is a TODO until something drives it.
 *
 * The token lists are curated deliberately. A naive sweep of every :root token
 * would drag in --border, --accent-dim and --warn, none of which is text on a
 * surface, and the guard would fail on day one for the wrong reason.
 */

const CSS = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");

/** Tokens that render TEXT. Each must clear AA against every surface below. */
const TEXT_TOKENS = ["--text", "--text-dim"] as const;

/** Tokens used as the BACKGROUND behind that text. */
const SURFACE_TOKENS = ["--bg", "--panel", "--panel-2", "--surface"] as const;

/** Folded into --text-dim. Redefining either one re-opens the drift. */
const RETIRED_TOKENS = ["--text-muted", "--muted"] as const;

/** WCAG AA for body text. --canvas-dim is exempt: it paints canvas geometry. */
const AA_NORMAL_TEXT = 4.5;

function parseRootHexTokens(css: string): Map<string, string> {
  const block = /:root\s*\{([\s\S]*?)\n\}/.exec(css);
  if (!block) throw new Error("no :root block in style.css");
  const found = new Map<string, string>();
  for (const m of block[1].matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/g)) {
    found.set(m[1], m[2]);
  }
  return found;
}

const TOKENS = parseRootHexTokens(CSS);

function relativeLuminance(hex: string): number {
  const h = hex.slice(1);
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const channel = (i: number): number => {
    const v = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("palette contrast", () => {
  // Positive control. Without it, a parser that silently matched nothing would
  // make every contrast assertion below vacuous and the suite would stay green.
  it("parses the tokens it is about to check out of style.css", () => {
    for (const name of [...TEXT_TOKENS, ...SURFACE_TOKENS, "--canvas-dim"]) {
      expect(TOKENS.get(name), `${name} missing from :root`).toMatch(/^#[0-9a-f]{3,6}$/i);
    }
  });

  // Sanity check on the maths itself, so a broken luminance function cannot pass
  // the suite by returning a large number for everything.
  it("computes the known contrast of black on white", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });

  for (const text of TEXT_TOKENS) {
    for (const surface of SURFACE_TOKENS) {
      it(`${text} clears AA on ${surface}`, () => {
        const fg = TOKENS.get(text);
        const bg = TOKENS.get(surface);
        expect(fg).toBeDefined();
        expect(bg).toBeDefined();
        const ratio = contrastRatio(fg as string, bg as string);
        expect(
          ratio,
          `${text} (${fg}) on ${surface} (${bg}) is ${ratio.toFixed(2)}:1, below ${AA_NORMAL_TEXT}`,
        ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      });
    }
  }

  it("keeps the retired greys retired", () => {
    for (const name of RETIRED_TOKENS) {
      expect(TOKENS.has(name), `${name} was folded into --text-dim; do not redefine it`).toBe(
        false,
      );
    }
  });

  // syncColorsFromTheme() is a documented no-op for a token that does not
  // resolve, so renaming one here would silently revert the canvas to its
  // built-in defaults with nothing failing. This is that missing failure.
  it("resolves every token the canvas palette mirrors", () => {
    const mirrored = Object.values(TOKEN_MIRRORS).filter((v): v is string => Boolean(v));
    expect(mirrored.length).toBeGreaterThan(0);
    for (const name of mirrored) {
      expect(
        TOKENS.has(name),
        `${name} is mirrored by view/colors.ts but not defined in :root`,
      ).toBe(true);
    }
  });

  /**
   * colors.ts says of its mirrored entries: "the defaults above must equal the
   * token's value so behavior is identical before the first sync". That was
   * prose with nothing driving it.
   *
   * It matters for a real window. `syncColorsFromTheme()` runs at boot, so
   * every frame drawn before it — and every code path that reads COLORS without
   * a DOM at all, which is most of the unit suite — uses the literal in
   * colors.ts. If the two drift, the canvas renders one colour in tests and
   * another in the app, and nothing says so.
   */
  it("every mirrored default equals the token it mirrors", () => {
    const entries = Object.entries(TOKEN_MIRRORS).filter(([, v]) => Boolean(v));
    expect(entries.length, "no mirrors to check — the guard would be vacuous").toBeGreaterThan(0);
    for (const [key, cssVar] of entries) {
      const token = TOKENS.get(cssVar as string);
      expect(token, `${cssVar} missing from :root`).toBeTruthy();
      const fallback = (COLORS as Record<string, string>)[key];
      expect(
        fallback.toLowerCase(),
        `COLORS.${key} is ${fallback} but ${cssVar} is ${token} — they must match, ` +
          `or the canvas draws one colour before syncColorsFromTheme() and another after`,
      ).toBe((token as string).toLowerCase());
    }
  });
});
