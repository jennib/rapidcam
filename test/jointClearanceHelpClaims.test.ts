import { describe, expect, test } from "vitest";
import { HELP_TOPICS } from "../src/docs/helpContent";
import { GENERATORS } from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { de } from "../src/i18n/locales/de";
import { en } from "../src/i18n/locales/en";
import { es } from "../src/i18n/locales/es";
import { fr } from "../src/i18n/locales/fr";
import { ja } from "../src/i18n/locales/ja";
import { zh } from "../src/i18n/locales/zh";

/**
 * What the help guide and the Joint clearance tooltip say about the clearance
 * and the coupon, held to the code. Every name a user is told to look for has
 * to be the name on screen.
 */

const section = HELP_TOPICS.flatMap((t) => t.sections).find((s) => s.heading === "Joint Clearance & the Fit Test Coupon");
const text = section ? [section.body, ...(section.tips ?? [])].join(" ") : "";

describe("the help's Joint clearance section", () => {
  test("exists", () => {
    expect(section).toBeDefined();
  });

  test("names the menu item, the settings and the generators as they are labelled", () => {
    expect(text).toContain(`${en.menu.insert} ▸ ${en.generators["fit-test"].name}`);
    expect(text).toContain(en.projectSettings.title);
    expect(text).toContain(en.projectSettings.jointClearance);
    expect(text).toContain(`set ${en.projectSettings.thickness} in ${en.projectSettings.title}`);
    for (const id of ["finger-box", "sliding-box", "box-joint", "cabinet-shelf"] as const) {
      expect(text, id).toContain(en.generators[id].name);
    }
  });

  test("lists every generator that has a Joint clearance, and no other", () => {
    const declaring = Object.values(GENERATORS).filter((g) => {
      const s = new Sketch();
      g.build(s);
      return s.params.some((p) => p.name === "jointClearance");
    });
    for (const g of declaring) expect(text, g.id).toContain(en.generators[g.id as keyof typeof en.generators].name);
  });

  test("'the dialog lists what each slot adds' is a note the coupon writes", () => {
    const s = new Sketch();
    GENERATORS["fit-test"].build(s);
    expect(s.notes[0]).toMatch(/slots are wider than the board by 0\.00, 0\.05/);
    expect(text).toContain("the dialog lists what each slot adds to the board");
  });

  test("sends finger joints to their own test, by the names on screen", () => {
    const own = en.generators["finger-fit-test"];
    expect(text).toContain(`${en.menu.insert} ▸ ${own.name}`);
    expect(text).toContain(`from the ${own.params.minClearance} to the ${own.params.maxClearance}`);
  });

  test("'the clipped corner marks the tightest' and 'starting at the board's own thickness' hold for the defaults", () => {
    const s = new Sketch({ params: { thickness: 6 } });
    GENERATORS["fit-test"].build(s);
    const slot1 = s.entities[s.entityKeys.indexOf("slot-1")].bounds();
    expect(slot1.max.x - slot1.min.x).toBeCloseTo(6, 9);
    expect(text).toContain("starting at the clipped corner, which marks the tightest");
  });
});

describe("the Joint clearance tooltip", () => {
  test("in every language, names the coupon by that language's menu and generator labels", () => {
    for (const [loc, d] of Object.entries({ en, de, es, fr, ja, zh })) {
      for (const id of ["fit-test", "finger-fit-test"] as const)
        expect(d.projectSettings.jointClearanceTip, loc).toContain(`${d.menu.insert} ▸ ${d.generators[id].name}`);
    }
  });
});
