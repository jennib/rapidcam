/**
 * File ▸ Compare With… — the two-version diff on the canvas.
 *
 * The picker is stubbed at `showOpenFilePicker`, which is the real code path
 * (`openFile()` in io/fileio) rather than a shortcut past it: the bar, the mode
 * switch and the renderer all run exactly as they do for a user.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, openDoc, test } from "./appFixture";

const PLATE = readFileSync(fileURLToPath(new URL("../examples/mounting-plate.rcam", import.meta.url)), "utf8");

/**
 * The open design: the plate with one hole deleted and one added.
 *
 * Deliberately NOT "move a hole 0.2 mm". The plate's holes are driven by
 * dimensions, so editing their coordinates in the file is undone by the solve
 * on load — the probe measured the edit coming back as 7e-8 mm, which is the
 * parametric model working, not the diff failing. Additions and deletions are
 * the edits this design cannot argue with.
 */
function edited(): string {
  const d = JSON.parse(PLATE) as { entities: Record<string, unknown>[] };
  d.entities = d.entities.filter((e) => e.id !== "ent6");
  d.entities.push({
    type: "circle",
    center: { x: 85, y: 65 },
    radius: 7,
    id: "ent-new-1",
    isConstruction: false,
    layerId: "layer-0",
  });
  return JSON.stringify(d);
}

/** Make File ▸ Compare With… resolve to `text` without a native dialog. */
async function stubPicker(page: import("@playwright/test").Page, text: string): Promise<void> {
  await page.evaluate((rcam) => {
    (window as unknown as { showOpenFilePicker: unknown }).showOpenFilePicker = async () => [
      { getFile: async () => new File([rcam], "baseline.rcam", { type: "application/json" }) },
    ];
  }, text);
}

async function openCompare(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByText("Compare With…").click();
  await expect(page.locator("#comparebar")).toBeVisible();
}

test("compares the open design against a picked file and colours the canvas", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  await openCompare(page);

  // The counts are the diff's own answer, surfaced where the user reads it.
  const bar = page.locator("#comparebar");
  await expect(bar.getByRole("button", { name: /^Added, 1/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Removed, 1/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Changed, 0/ })).toBeVisible();
  await expect(bar).toContainText("vs baseline");

  // Every new control has to be REACHABLE, not merely present: happy-dom calls
  // a zero-width control visible, so the width is asserted here and nowhere else.
  for (const name of [/^Added/, /^Removed/, /^Changed/, /^Unchanged/, /Exit Compare/]) {
    const box = await bar.getByRole("button", { name }).boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(0);
  }

  // Compare hands the subbar over rather than sharing it.
  await expect(page.locator("#constraintbar")).toBeHidden();
  await expect(page.locator("#alignbar")).toBeHidden();
});

test("diff colour beats the under-defined blue", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  await openCompare(page);

  // The whole point: this design is almost entirely free, so every entity would
  // render blue if diff colour sat below constraint status in the cascade — the
  // first frame the legibility probe ever produced. Read the classes the
  // renderer is actually keyed on.
  const classes = await page.evaluate(() => {
    const app = (window as unknown as { __app: Record<string, any> }).__app;
    const diff = app.renderer.diff as { classOf: Map<string, string> } | null;
    const out: Record<string, number> = {};
    for (const v of diff?.classOf.values() ?? []) out[v] = (out[v] ?? 0) + 1;
    return { out, dofFree: [...(app.entityStatus as Map<string, string>).values()].filter((s) => s === "under-defined").length };
  });
  expect(classes.dofFree).toBeGreaterThan(0); // the hazard is real in this design
  expect(classes.out).toMatchObject({ added: 1 });
  // Solver noise must not manufacture changes: deleting one hole re-solves the
  // sketch, and every untouched entity shifts by ~1e-8 mm.
  expect(classes.out.changed ?? 0).toBe(0);
});

test("hiding a class removes it from the canvas, and Exit restores the editor", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  await openCompare(page);

  const removed = page.locator("#comparebar").getByRole("button", { name: /^Removed/ });
  await expect(removed).toHaveAttribute("aria-pressed", "true");
  await removed.click();
  await expect(removed).toHaveAttribute("aria-pressed", "false");
  expect(
    await page.evaluate(
      () => (window as unknown as { __app: Record<string, any> }).__app.renderer.diff.show.removed,
    ),
  ).toBe(false);

  await page.locator("#comparebar").getByRole("button", { name: "Exit Compare" }).click();
  await expect(page.locator("#comparebar")).toBeHidden();
  await expect(page.locator("#constraintbar")).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { __app: Record<string, any> }).__app.renderer.diff,
    ),
  ).toBeNull();
});

test("a design compared against itself reports nothing changed", async ({ page }) => {
  // The control for every assertion above: the same machinery, run on two files
  // that agree, must come back empty. Without it, a compare that had stopped
  // computing anything would satisfy a "no spurious changes" test perfectly.
  await openDoc(page, PLATE);
  await stubPicker(page, PLATE);
  await openCompare(page);

  const counts = await page.evaluate(
    () => (window as unknown as { __app: Record<string, any> }).__app.renderer.diff.classOf,
  );
  const bar = page.locator("#comparebar");
  await expect(bar.getByRole("button", { name: /^Added, 0/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Removed, 0/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Changed, 0/ })).toBeVisible();
  expect(counts).toBeTruthy();
});
