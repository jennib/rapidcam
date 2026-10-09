/**
 * The Properties panel's sentence about a selection that spans several groups must fit its
 * section, in every language.
 *
 * "The selection reaches into 2 groups. Select just one group to ungroup it." was a `<span>` in a
 * `.props-row`, and `.props-row span` is `flex-shrink: 0` (so labels are never squeezed). The
 * sentence therefore stayed on ONE line and ran off the right edge of the panel: 135 px past it in
 * English, 158 in French, with the part that said what to do clipped away.
 *
 * `test/propertiesMixedSelection.test.ts` asserts the words and stayed green throughout. happy-dom
 * has no layout engine, so it cannot tell a sentence that wraps from one that is cut off. Same lesson
 * as `props-title-overlap.e2e.ts`, and it is why this is a browser spec. It also runs in Firefox
 * (playwright.config.ts): the two engines lay out a flex row differently, and the user works in Firefox.
 *
 * The check is geometry, not the one string that broke: it measures how far the sentence's box ends
 * past its own section's edge, so a longer translation tomorrow is covered too.
 */
/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { StorageKeys } from "../src/core/storageKeys";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/** Alpha = c0 c1; Members = c2 c3 c4. */
function design(): string {
  const doc = new CADDocument({ width: 300, height: 250 }, "mm");
  const c = [0, 1, 2, 3, 4].map((i) => doc.add(new CircleEntity({ x: 40 + i * 40, y: 100 }, 10)));
  doc.groups.push({ id: "alpha", name: "Alpha", entityIds: [c[0].id, c[1].id] });
  doc.groups.push({ id: "members", name: "Members", entityIds: [c[2].id, c[3].id, c[4].id] });
  return JSON.stringify(serializeDoc(doc, "mixed-selection"));
}

const LANGUAGES: [locale: string, sentence: RegExp][] = [
  ["en", /reaches into 2 groups/],
  ["fr", /touche 2 groupes/],
  ["es", /incluye 2 grupos/],
  ["zh-CN", /涉及 2 个组/],
];

for (const [locale, sentence] of LANGUAGES) {
  test(`the mixed-selection sentence fits its section (${locale})`, async ({ page }) => {
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
      StorageKeys.locale,
      locale,
    ]);
    await page.setViewportSize({ width: 1400, height: 900 });
    await openDoc(page, design());

    // One member of Alpha plus all of Members: four entities, two groups.
    await page.evaluate(() => {
      const doc = (window as any).__app.doc;
      const members = (id: string): string[] => doc.groups.find((g: any) => g.id === id).entityIds;
      const picked = new Set([members("alpha")[0], ...members("members")]);
      for (const e of doc.entities) e.selected = picked.has(e.id);
      doc.emitChange();
    });

    const note = page.getByText(sentence);
    await expect(note).toBeVisible(); // the sentence is there: the geometry below measures something

    const fit = await note.evaluate((el) => {
      const section = el.closest(".props-section") as HTMLElement;
      const box = el.getBoundingClientRect();
      return {
        pastEdge: Math.round(box.right - section.getBoundingClientRect().right),
        lines: Math.round(box.height / Number.parseFloat(getComputedStyle(el).lineHeight)),
      };
    });

    expect(fit.pastEdge, `the sentence ends ${fit.pastEdge}px past its section's edge`).toBeLessThanOrEqual(0);
    // English is long enough that fitting REQUIRES wrapping: if it reports one line, nothing here
    // exercised the wrap, and the spec has gone vacuous.
    if (locale === "en") expect(fit.lines).toBeGreaterThan(1);
  });
}
