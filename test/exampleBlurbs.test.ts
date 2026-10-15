import { describe, expect, it } from "vitest";
import { en } from "../src/i18n/locales/en";

/**
 * The first screen a new visitor reads: the welcome paragraph and the example
 * cards. These were written for people who already know CAM ("fully constrained",
 * "survives reflow", "kerf-compensated"). A card is a promise about what the
 * example shows, so each term that stayed is either a plain word or a gloss.
 *
 * This guards the words, not the meaning. It is a list of terms that read as
 * jargon to a newcomer, checked against the English that ships. Rewording a card
 * is free; bringing one of these terms back is what fails.
 */

const JARGON = [
  "reflow",
  "binding",
  "kerf",
  "bezier",
  "fully constrained",
  "fully-constrained",
  "driven to",
  "H/V",
  "boundary loop",
  "height map",
  "adaptively",
  "bisector",
  "construction geometry",
  "constraint",
];

const FREE_PRICE = /\bfree\b/i;

function blurbs(): [string, string][] {
  const ex = en.examples as Record<string, { description?: string }>;
  return Object.entries(ex)
    .filter(([, v]) => typeof v?.description === "string")
    .map(([k, v]) => [k, v.description as string]);
}

describe("example cards read in plain language", () => {
  it("control: there are example cards to check", () => {
    expect(blurbs().length).toBeGreaterThanOrEqual(20);
  });

  for (const [key, text] of blurbs()) {
    it(`${key}: no CAM jargon on the card`, () => {
      const hit = JARGON.filter((term) => text.toLowerCase().includes(term.toLowerCase()));
      expect(hit, `"${text}"`).toEqual([]);
    });
  }
});

describe("the welcome and About copy", () => {
  const surfaces = {
    "welcome.welcomeDesc": en.welcome.welcomeDesc,
    "about.desc": en.about.desc,
  };

  for (const [name, text] of Object.entries(surfaces)) {
    it(`${name}: no CAM jargon`, () => {
      const hit = JARGON.filter((term) => text.toLowerCase().includes(term.toLowerCase()));
      expect(hit, `"${text}"`).toEqual([]);
    });

    it(`${name}: makes no price claim (see positioningClaims)`, () => {
      expect(FREE_PRICE.test(text), `"${text}"`).toBe(false);
    });
  }

  it("control: the guard does catch the old welcome sentence", () => {
    const old = "Draw with fully constrained geometry and variables";
    expect(JARGON.some((term) => old.toLowerCase().includes(term.toLowerCase()))).toBe(true);
  });
});
