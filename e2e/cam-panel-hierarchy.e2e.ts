/**
 * The Toolpaths panel's action buttons, measured as they actually paint.
 *
 * `test/camBarActionState.test.ts` covers which button is disabled and which
 * carries the primary class — that is DOM state, and happy-dom can see it.
 * What it cannot see is the result, because it performs no layout and resolves
 * no stylesheet: whether a disabled label is still READABLE.
 *
 * That distinction is the reason this file exists. The first version of the
 * disabled style was `opacity: 0.45`, which looked right and measured 4.39:1
 * for the label against the panel behind it — under WCAG AA, and under the bar
 * every other piece of text in this app is held to by
 * `test/paletteContrast.test.ts`. No unit test could have caught it: opacity
 * composites the whole control against whatever is behind it, so the number
 * only exists once something has painted.
 *
 * `paletteContrast.test.ts` checks the TOKENS. This checks the pixels.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import type { Page } from "@playwright/test";

/** WCAG AA for normal-size text. */
const AA = 4.5;

interface LabelReading {
  label: string;
  disabled: boolean;
  primary: boolean;
  contrast: number;
}

/**
 * Read every visible action button in the Toolpaths panel, with its label
 * colour composited against the first opaque background behind it.
 *
 * Walking up for the background is what makes this honest: a button with
 * `background: transparent` takes the panel's colour, and a rule that faded the
 * control would otherwise be measured against a fill that is not there.
 */
async function readPanel(page: Page): Promise<{ readings: LabelReading[]; control: number }> {
  return page.evaluate(() => {
    const chan = (v: number): number => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    const lum = (c: number[]): number =>
      0.2126 * chan(c[0]) + 0.7152 * chan(c[1]) + 0.0722 * chan(c[2]);
    const ratio = (a: number[], b: number[]): number => {
      const x = lum(a);
      const y = lum(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const parse = (s: string): number[] => (s.match(/[\d.]+/g) ?? []).map(Number);

    // Composite through any translucent ancestor rather than assuming the
    // button's own background is what the eye sees.
    const backdrop = (el: Element): number[] => {
      let e: Element | null = el;
      while (e) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c.length < 4 || c[3] > 0.5) return c.slice(0, 3);
        e = e.parentElement;
      }
      return [30, 31, 36];
    };

    const readings = [...document.querySelectorAll<HTMLButtonElement>(".cam-add-btn, .cam-gen-btn")]
      .filter((b) => b.getBoundingClientRect().height > 0)
      .map((b) => {
        const cs = getComputedStyle(b);
        const op = Number.parseFloat(cs.opacity);
        const fg = parse(cs.color).slice(0, 3);
        const own = parse(cs.backgroundColor);
        const behind = backdrop(b.parentElement ?? document.body);
        const base = own.length >= 4 && own[3] < 0.5 ? behind : own.slice(0, 3);
        // An opacity on the control fades text AND fill toward what is behind.
        const eff = fg.map((v, i) => op * v + (1 - op) * base[i]);
        const effBg = base.map((v, i) => op * v + (1 - op) * behind[i]);
        return {
          label: (b.textContent ?? "").trim(),
          disabled: b.disabled,
          primary: b.classList.contains("cam-btn-primary"),
          contrast: Math.round(ratio(eff, effBg) * 100) / 100,
        };
      });

    return { readings, control: Math.round(ratio([0, 0, 0], [255, 255, 255]) * 100) / 100 };
  });
}

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
}

test("every action label clears AA, disabled ones included", async ({ page }) => {
  await newProject(page);

  const { readings, control } = await readPanel(page);

  // Two controls before believing any number below. The first says the maths
  // is real; the second says we actually found the panel, because an empty
  // list of readings satisfies every assertion in the loop.
  expect(control, "black on white must be 21:1 or the contrast maths is broken").toBeCloseTo(21, 1);
  expect(readings.length, "no action buttons found — did the panel render?").toBeGreaterThanOrEqual(
    4,
  );

  // The state under test: with no toolpaths, most of these are disabled. If
  // they were all enabled this spec would be measuring the wrong thing.
  expect(
    readings.some((r) => r.disabled),
    "expected some disabled buttons here",
  ).toBe(true);

  for (const r of readings) {
    expect(
      r.contrast,
      `"${r.label}"${r.disabled ? " (disabled)" : ""} is ${r.contrast}:1 — under AA`,
    ).toBeGreaterThanOrEqual(AA);
  }
});

test("exactly one action is the primary, and it moves when a toolpath exists", async ({ page }) => {
  await newProject(page);

  const empty = await readPanel(page);
  const emptyPrimary = empty.readings.filter((r) => r.primary);
  expect(emptyPrimary.map((r) => r.label)).toHaveLength(1);
  expect(emptyPrimary[0].label).toContain("Add Toolpath");
  expect(
    empty.readings.find((r) => r.label.includes("Generate"))?.disabled,
    "Generate cannot run with an empty list",
  ).toBe(true);

  // Add an operation through the document, the way the app's own code does.
  await page.evaluate(() => {
    const app = (window as any).__app;
    app.doc.operations.push({
      id: "e2e-op",
      name: "Profile e2e-op",
      type: "profile",
      entityIds: [],
      side: "outside",
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 800,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -5,
      stepdown: 1,
      stepover: 0.4,
    });
    app.doc.emitChange();
  });

  await expect(page.locator(".cam-gen-btn")).toBeEnabled();

  const filled = await readPanel(page);
  const filledPrimary = filled.readings.filter((r) => r.primary);
  expect(filledPrimary.map((r) => r.label)).toHaveLength(1);
  expect(filledPrimary[0].label).toContain("Generate");

  // And the labels still clear AA in the state where the fills changed.
  for (const r of filled.readings) {
    expect(r.contrast, `"${r.label}" is ${r.contrast}:1 — under AA`).toBeGreaterThanOrEqual(AA);
  }
});
