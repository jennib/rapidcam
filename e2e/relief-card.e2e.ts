/**
 * The relief card's tool labels, measured as they actually paint.
 *
 * `test/reliefCardParity.test.ts` holds everything about the card that is
 * structure — the checkbox, the swatch, the export button, the matching action
 * sets. This holds the one thing happy-dom cannot see: whether the text fits.
 *
 * It did not. Measured in the running panel at 225px wide, the roughing pass's
 * tool line had 16 of the 109 pixels its text needed and rendered as "T…" — the
 * label was the flexible element on a row that also held a stage name, a run
 * time and two buttons, and it lost every time. That is a whole column of the
 * card saying nothing.
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

async function openRelief(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const card = page.locator(".welcome-example-card", { hasText: "Relief Medallion" });
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await expect(page.locator(".tp-op-item.tp-op-group")).toHaveCount(1);
}

test("both passes show their whole tool line", async ({ page }) => {
  await openRelief(page);

  const rows = await page.evaluate(() =>
    [...document.querySelectorAll(".tp-op-group-child")].map((r) => {
      const t = r.querySelector(".tp-op-group-tool") as HTMLElement;
      return {
        text: t.textContent ?? "",
        clientW: t.clientWidth,
        scrollW: t.scrollWidth,
        // The label is its own line: as wide as the row, not what is left of it.
        rowW: (r as HTMLElement).clientWidth,
      };
    }),
  );

  expect(rows.length, "the relief pair did not render as a grouped card").toBe(2);
  for (const r of rows) {
    // Control: there is text to fit. A zero-width label trivially "fits".
    expect(r.text, "a pass row has no tool line").toMatch(/T\d/);
    expect(r.scrollW, "the tool line measured as empty").toBeGreaterThan(40);
    expect(
      r.scrollW,
      `"${r.text}" needs ${r.scrollW}px and has ${r.clientW}px`,
    ).toBeLessThanOrEqual(r.clientW);
  }
});

/**
 * The panel is resizable, and the two-line row is what makes the label survive
 * it. At the narrowest the splitter allows, the text may finally clip — but it
 * must still be getting the row's full width rather than a leftover slice, and
 * the title attribute has to carry the whole string.
 */
test("the tool line gets the whole row, however narrow the panel", async ({ page }) => {
  await openRelief(page);

  const m = await page.evaluate(() => {
    const row = document.querySelector(".tp-op-group-child") as HTMLElement;
    const tool = row.querySelector(".tp-op-group-tool") as HTMLElement;
    const top = row.querySelector(".tp-op-group-child-top") as HTMLElement;
    // The row is indented (padding-left 18px) so the passes read as children of
    // the job; the label gets the CONTENT width, not the border box.
    const pad = getComputedStyle(row);
    return {
      toolW: tool.clientWidth,
      topW: top.clientWidth,
      rowW:
        row.clientWidth - Number.parseFloat(pad.paddingLeft) - Number.parseFloat(pad.paddingRight),
      title: tool.title,
      text: tool.textContent ?? "",
      // The label must not be inside the row's top line any more.
      insideTop: top.contains(tool),
    };
  });

  expect(m.insideTop, "the tool label is still sharing a line with the buttons").toBe(false);
  expect(m.toolW, "the tool label is not getting the row's width").toBe(m.rowW);
  expect(m.title).toBe(m.text);
});
