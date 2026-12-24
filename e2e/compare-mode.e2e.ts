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

const PLATE = readFileSync(
  fileURLToPath(new URL("../examples/mounting-plate.rcam", import.meta.url)),
  "utf8",
);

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
  const d = JSON.parse(PLATE) as {
    entities: Record<string, unknown>[];
    layers?: { id: string }[];
  };
  // Drop one HOLE and add one circle, both chosen by shape rather than by id.
  // This used to name `ent6` and `layer-0` outright, and both evaporated the day
  // the example moved to a builder with semantic ids and real layer names —
  // failing as "Removed, 1" not appearing, which reads like a broken diff rather
  // than a stale fixture. Nothing here should care what the plate calls things.
  const holes = d.entities.filter((e) => e.type === "circle");
  if (holes.length < 2) throw new Error(`expected the plate to have holes, saw ${holes.length}`);
  const dropped = holes[holes.length - 1];
  d.entities = d.entities.filter((e) => e !== dropped);
  d.entities.push({
    type: "circle",
    center: { x: 85, y: 65 },
    radius: 7,
    id: "ent-new-1",
    isConstruction: false,
    layerId: (dropped.layerId as string) ?? d.layers?.[0]?.id ?? "layer-0",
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

/**
 * Draw one circle with the Circle tool: centre, then radius.
 *
 * The pointer MOVE between the two clicks is load-bearing — the tool tracks the
 * cursor to size the circle, and two clicks with no movement between them do not
 * make one circle.
 */
async function drawCircle(page: import("@playwright/test").Page): Promise<void> {
  await page.keyboard.press("c");
  const box = (await page.locator("#scene").boundingBox())!;
  await page.mouse.click(box.x + 300, box.y + 300);
  await page.mouse.move(box.x + 340, box.y + 300);
  await page.mouse.click(box.x + 340, box.y + 300);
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
    return {
      out,
      dofFree: [...(app.entityStatus as Map<string, string>).values()].filter(
        (s) => s === "under-defined",
      ).length,
    };
  });
  expect(classes.dofFree).toBeGreaterThan(0); // the hazard is real in this design
  expect(classes.out).toMatchObject({ added: 1 });
  // Solver noise must not manufacture changes: deleting one hole re-solves the
  // sketch, and every untouched entity shifts by ~1e-8 mm.
  expect(classes.out.changed ?? 0).toBe(0);
});

test("hiding a class removes it from the canvas, and Exit restores the editor", async ({
  page,
}) => {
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

  const bar = page.locator("#comparebar");
  await expect(bar.getByRole("button", { name: /^Added, 0/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Removed, 0/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: /^Changed, 0/ })).toBeVisible();

  // "Nothing changed" has to mean nothing AT ALL, not just nothing with a shape.
  // Checking only the three entity counts is what let a spurious document-name
  // row ship: the file's `name` is the filename it was saved under, so every
  // compare between two differently-named files opened with "1 change outside
  // the drawing" before the user had looked at anything real.
  await expect(bar).not.toContainText("outside the drawing");
  await expect(page.locator("#comparelist")).toContainText("No differences");
  await expect(page.locator("#comparelist").getByRole("listitem")).toHaveCount(0);
});

/** The reported case: a design and a renamed copy of it are the same design. */
test("a renamed copy of a design reports no differences at all", async ({ page }) => {
  const renamed = JSON.parse(PLATE) as Record<string, unknown>;
  renamed.name = "mergetest1";
  await openDoc(page, JSON.stringify({ ...JSON.parse(PLATE), name: "mergetest2" }));
  await stubPicker(page, JSON.stringify(renamed));
  await openCompare(page);

  await expect(page.locator("#comparelist")).toContainText("No differences");
  await expect(page.locator("#comparebar")).not.toContainText("outside the drawing");
});

/** A 40-instance array, optionally nudged — the case the change list exists for. */
function array(nudgeMM = 0): string {
  const entities = Array.from({ length: 40 }, (_, i) => ({
    type: "circle",
    center: { x: 20 + (i % 8) * 18 + nudgeMM, y: 20 + Math.floor(i / 8) * 18 },
    radius: 5,
    id: `c${i}`,
    isConstruction: false,
    layerId: "layer-0",
  }));
  return JSON.stringify({
    version: 3,
    name: "Array",
    canvas: { width: 170, height: 110 },
    displayUnit: "mm",
    stockThickness: 12,
    origin: { x: "left", y: "bottom", z: "top" },
    groups: [],
    layers: [{ id: "layer-0", name: "Default", color: "#cdd2da", visible: true, locked: false }],
    activeLayerId: "layer-0",
    entities,
    constraints: [],
    dimensions: [],
  });
}

test("the change list names each change and takes over the right panel", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  // A panel moved out of the column gives way too, and comes back with the rest.
  await page.locator("#layersbar .dock-move").click();
  await page.locator(".ctxmenu .fmenu-item", { hasText: "Floating over the drawing" }).click();
  await expect(page.locator("#float-dock #layersbar")).toBeVisible();
  await openCompare(page);

  const list = page.locator("#comparelist");
  await expect(list).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(2); // one added, one removed
  await expect(list).toContainText("added");
  await expect(list).toContainText("removed");
  await expect(list).toContainText("Circle");

  // Reachable, not merely present.
  const box = await list.getByRole("listitem").first().boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(0);

  // Compare owns the panel while it is on, and gives it back on exit.
  await expect(page.locator("#right-tabs")).toBeHidden();
  await expect(page.locator("#layersbar")).toBeHidden();
  await page.locator("#comparebar").getByRole("button", { name: "Exit Compare" }).click();
  await expect(list).toBeHidden();
  await expect(page.locator("#right-tabs")).toBeVisible();
  await expect(page.locator("#layersbar")).toBeVisible();
});

/**
 * The frame the whole panel exists for. Forty amber circles are honest and say
 * nothing; one row saying "moved 0.20 mm ×40" is the answer, and it must be ONE
 * row — forty identical sentences would be no better than the circles.
 */
test("a whole array nudged 0.2 mm collapses to one row that states the distance", async ({
  page,
}) => {
  await openDoc(page, array(0.2));
  await stubPicker(page, array(0));
  await openCompare(page);

  const rows = page.locator("#comparelist").getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("moved 0.20 mm");
  await expect(rows.first()).toContainText("×40");
  await expect(
    page.locator("#comparebar").getByRole("button", { name: /^Changed, 40/ }),
  ).toBeVisible();
});

test("picking a change frames it and clouds it", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  await openCompare(page);

  const before = await page.evaluate(() => {
    const v = (window as unknown as { __app: Record<string, any> }).__app.view;
    return { scale: v.scale, tx: v.tx };
  });
  await page.locator("#comparelist").getByRole("listitem").first().click();
  const after = await page.evaluate(() => {
    const app = (window as unknown as { __app: Record<string, any> }).__app;
    return {
      scale: app.view.scale,
      tx: app.view.tx,
      focused: [...(app.renderer.diff.focused as Set<string>)],
      focusIndex: app.compare.focus,
    };
  });
  expect(after.focused.length).toBeGreaterThan(0);
  expect(after.focusIndex).toBe(0);
  // It actually went and looked — the view is not where it was.
  expect(after.scale !== before.scale || after.tx !== before.tx).toBe(true);
});

test("the navigator steps through every change and wraps", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  await openCompare(page);

  const bar = page.locator("#comparebar");
  const next = bar.getByRole("button", { name: "Next change" });
  const prev = bar.getByRole("button", { name: "Previous change" });

  await next.click();
  await expect(bar.locator(".cmp-pos")).toHaveText("1 / 2");
  await next.click();
  await expect(bar.locator(".cmp-pos")).toHaveText("2 / 2");
  await next.click(); // wraps
  await expect(bar.locator(".cmp-pos")).toHaveText("1 / 2");

  // Stepping back from the first change reaches the LAST one, not the one
  // before it — the wrap that arithmetic on an unset index gets wrong.
  await prev.click();
  await expect(bar.locator(".cmp-pos")).toHaveText("2 / 2");
});

test("a change with no geometry is listed but cannot be stepped onto", async ({ page }) => {
  // Same design, different stock thickness: nothing to draw, everything to say.
  const thicker = JSON.parse(PLATE) as Record<string, unknown>;
  thicker.stockThickness = 25;
  await openDoc(page, JSON.stringify(thicker));
  await stubPicker(page, PLATE);
  await openCompare(page);

  const list = page.locator("#comparelist");
  await expect(list).toContainText("Not on the canvas");
  await expect(list).toContainText("stockThickness");
  const row = list.getByRole("listitem").first();
  await expect(row).toBeDisabled();
  // No geometry changed, so there is nowhere to fly to and the navigator is not
  // offered at all — arrows that do nothing when clicked read as broken.
  await expect(page.locator("#comparebar").locator(".cmp-nav")).toHaveCount(0);
});

/**
 * Editing is not blocked while comparing — spotting a mistake and fixing it on
 * the spot is the natural thing to do with a diff on screen. So the diff has to
 * follow the document. Before this was wired, a shape drawn during a compare
 * carried no diff class at all and fell through to the ORDINARY colours: an
 * under-defined blue outline in the middle of a diff, while the change list
 * still said nothing had happened.
 */
test("a shape drawn during a compare joins the diff instead of falling out of it", async ({
  page,
}) => {
  await openDoc(page, PLATE);
  await stubPicker(page, PLATE);
  await openCompare(page);

  // Identical files: the compare starts empty, which is the control.
  await expect(page.locator("#comparelist")).toContainText("No differences");

  await drawCircle(page);

  // The list catches up. Only the ON-CANVAS rows are counted: drawing near
  // existing geometry may also add an auto-constraint, which is a real change
  // and is correctly listed under "Not on the canvas" — but whether the snap
  // fires depends on where the click lands, and that is not what this pins.
  const drawn = page.locator("#comparelist .cmpl-row:not(.off)");
  await expect(drawn).toHaveCount(1);
  await expect(drawn).toContainText("added");
  await expect(
    page.locator("#comparebar").getByRole("button", { name: /^Added, 1/ }),
  ).toBeVisible();

  // ...and every entity is classified, so nothing is drawn in the ordinary
  // colours in the middle of a diff.
  const unclassified = await page.evaluate(() => {
    const app = (window as unknown as { __app: Record<string, any> }).__app;
    return app.project.doc.entities.filter(
      (e: { id: string }) => e.id !== "__origin__" && !app.renderer.diff.classOf.has(e.id),
    ).length;
  });
  expect(unclassified).toBe(0);
});

test("a refresh keeps the class toggles the user set", async ({ page }) => {
  await openDoc(page, edited());
  await stubPicker(page, PLATE);
  await openCompare(page);

  const removed = page.locator("#comparebar").getByRole("button", { name: /^Removed/ });
  await removed.click();
  await expect(removed).toHaveAttribute("aria-pressed", "false");

  // Draw something, forcing the bar to be rebuilt. The count must MOVE from 1
  // to 2: this design already had one addition, so asserting "Added, 1" here
  // would pass whether the bar was rebuilt or not, and the toggle check below
  // would then be guarding nothing.
  await drawCircle(page);
  await expect(
    page.locator("#comparebar").getByRole("button", { name: /^Added, 2/ }),
  ).toBeVisible();

  // The hidden class must stay hidden — a rebuild is not a reset.
  await expect(
    page.locator("#comparebar").getByRole("button", { name: /^Removed/ }),
  ).toHaveAttribute("aria-pressed", "false");
  expect(
    await page.evaluate(
      () => (window as unknown as { __app: Record<string, any> }).__app.renderer.diff.show.removed,
    ),
  ).toBe(false);
});
