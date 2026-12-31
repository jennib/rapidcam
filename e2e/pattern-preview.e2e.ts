/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
/**
 * The pattern dialogs' live ghost, driven in a real browser.
 *
 * Unit tests cannot reach any of this. happy-dom has no layout and no canvas, so
 * it can confirm the preview sink was CALLED but never that anything was drawn —
 * and "the sink fired" was true the whole time the mapper silently dropped text.
 * What matters to a user is three things this spec asserts against real pixels:
 * the canvas changes as you type, the dialog is in peek mode so you can SEE the
 * canvas it draws on, and nothing is committed until Apply.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";
import { createHash } from "node:crypto";
import { DEFAULTS } from "../src/cam/types";

/**
 * Spacing used by every pattern in this file, in mm.
 *
 * It has to keep the whole lattice INSIDE the visible world, which on the
 * default viewport is about 505mm x 331mm around a ~300mm motif. A pitch of 400
 * puts a 3x3 lattice entirely off-screen: the ghost renders perfectly and the
 * canvas does not change by a single pixel, so an ink assertion fails while the
 * feature works. That cost an afternoon — if you change this, check the delta is
 * still thousands of pixels and not tens.
 */
const PITCH = 120;

/** An ink change big enough that it cannot be an antialiasing edge effect. */
const CLEAR_MARGIN = 1000;

/**
 * Resolve once the canvas has finished changing on its own.
 *
 * Two parts, both learned the hard way.
 *
 * The renderer is rAF-scheduled, so reading the canvas straight after typing
 * can sample the frame BEFORE the redraw. Standalone that is almost always
 * invisible; under a loaded two-worker run it is not, which is how a green
 * spec failed only in the full suite.
 *
 * And the canvas now draws every toolpath's cutter path, posted in a worker on
 * a debounce. The generator this spec inserts SUGGESTS TOOLPATHS, so a second
 * after Apply the canvas gains lines that were not in the baseline — and the
 * hash comparison read that as "the ghost never cleared after Cancel". Waiting
 * for the paths to land is the honest fix: the canvas really does have an
 * asynchronous part, and a measurement taken across it is measuring the clock.
 */
async function settle(page: any): Promise<void> {
  await page.evaluate(async () => {
    const doc = (window as any).__app.doc;
    const deadline = performance.now() + 4000;
    // Bounded: an op whose generator throws never produces a path, and this
    // must not hang the spec on it.
    while (doc.toolpathBackplots.length !== doc.operations.length && performance.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}

const shot = async (page: any): Promise<string> => {
  await settle(page);
  return createHash("sha1")
    .update(await page.locator("#scene").screenshot())
    .digest("hex");
};

test("linear pattern dialog ghosts copies live, and clears them on cancel", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  // Something to pattern.
  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Finger-Joint Box/ });
  await expect(item).toBeVisible();
  await item.click();
  const genDialog = page.locator(".tp-dialog");
  await expect(genDialog).toBeVisible();
  await genDialog.locator(".tp-apply-btn").click();
  await expect(genDialog).toBeHidden();

  await page.keyboard.press("Control+a");
  const baseline = await shot(page);
  const entitiesBefore = await page.evaluate(() => (window as any).__app.doc.entities.length);

  // Edit ▸ Linear Pattern…
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const menuItem = page.locator(".fmenu-item", { hasText: /^Linear Pattern/ });
  await expect(menuItem).toBeVisible();
  await menuItem.click();

  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  // The dialog must be in peek mode, or it dims/covers the canvas it is
  // previewing onto and the whole feature is pointless.
  await expect(page.locator(".tp-backdrop--peek")).toHaveCount(1);

  const fields = dialog.locator("input.dim");
  await expect(fields).toHaveCount(4); // Count X, Spacing X, Count Y, Spacing Y
  await fields.nth(0).fill("4");
  await fields.nth(1).fill("120");
  await fields.nth(1).dispatchEvent("input");
  await expect(dialog).toContainText("4 total instances");

  const withGhost = await shot(page);
  const entitiesDuring = await page.evaluate(() => (window as any).__app.doc.entities.length);

  // The canvas must actually have changed — this is the whole feature.
  expect(withGhost).not.toBe(baseline);
  // ...and nothing may be committed while merely previewing.
  expect(entitiesDuring).toBe(entitiesBefore);

  // Cancel clears the ghost and restores the canvas exactly.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => await shot(page), { message: "ghost never cleared after Cancel" })
    .toBe(baseline);

  const entitiesAfter = await page.evaluate(() => (window as any).__app.doc.entities.length);
  expect(entitiesAfter).toBe(entitiesBefore);
});

/**
 * Ink pixels, read once the count has stopped moving. Every measurement in this
 * file goes through here rather than through a bare read — see settle().
 */
async function settledInk(page: any): Promise<number> {
  let last = -1;
  for (let i = 0; i < 30; i++) {
    await settle(page);
    const now = await inkPixels(page);
    if (now === last) return now;
    last = now;
  }
  return last;
}

/**
 * Fit the view to the drawing (optionally leaving room for copies that are not
 * in the document yet) before measuring ink.
 *
 * Every ink assertion in this file compares two canvas readings, which only
 * means anything while the geometry it is counting is ON the canvas. Without
 * this the view is whatever the app happened to leave, so the measurements
 * silently depended on how wide the chrome either side of the canvas was.
 *
 * That is not hypothetical and not this spec's first brush with it: the mirror
 * test below already carries a comment about copies landing "off-screen, where
 * nothing can change". Measured on otherwise-untouched main, widening the tool
 * palette by nine pixels (88 → 97) drops the third copy off the canvas and
 * takes `committedInk - previewInk` from a clear pass to 13 — an assertion
 * about pattern geometry, decided by a toolbar.
 *
 * `padX`/`padY` are for the GHOST cases: a previewed copy is not in
 * `doc.bounds()`, so the room it needs has to be asked for explicitly.
 * Call this once, before the first reading — re-fitting between two readings
 * would change the scale and compare two different pictures.
 */
async function fitView(page: any, padX = 0, padY = 0): Promise<void> {
  await page.evaluate(
    ({ px, py }: { px: number; py: number }) => {
      const app = (window as any).__app;
      const b = app.doc.bounds();
      if (!b) return;
      app.view.fit(
        {
          min: { x: b.min.x - 20, y: b.min.y - py - 20 },
          max: { x: b.max.x + px + 20, y: b.max.y + py + 20 },
        },
        16,
      );
      app.requestRender();
    },
    { px: padX, py: padY },
  );
  await settle(page);
}

/** Ink pixels on the scene canvas — anything not the background colour. */
async function inkPixels(page: any): Promise<number> {
  return await page.evaluate(() => {
    const c = document.getElementById("scene") as HTMLCanvasElement;
    const ctx = c.getContext("2d")!;
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    const [br, bg, bb] = [data[0], data[1], data[2]]; // top-left = background
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - br) > 12 ||
        Math.abs(data[i + 1] - bg) > 12 ||
        Math.abs(data[i + 2] - bb) > 12
      )
        ink++;
    }
    return ink;
  });
}

/**
 * Keep a copy of the settled canvas under `key`, for {@link pixelsChangedSince}.
 * It stays in the page: a full-canvas readback is megabytes, and only the count
 * of what differs needs to cross to the test.
 */
async function rememberCanvas(page: any, key: string): Promise<void> {
  await settle(page);
  await page.evaluate((k: string) => {
    const c = document.getElementById("scene") as HTMLCanvasElement;
    const w = window as any;
    w.__e2eCanvas ??= {};
    w.__e2eCanvas[k] = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.slice();
  }, key);
}

/**
 * Canvas pixels whose colour now differs from the copy kept under `key`, by the
 * same per-channel threshold {@link inkPixels} uses for "not background".
 *
 * This is the question to ask when ink MOVES. {@link inkPixels} counts how much
 * is drawn, so a ghost that shifts its copies — a hex lattice changing its
 * stagger axis — redraws thousands of pixels while the total barely changes:
 * ink leaving one spot is netted against ink arriving at another. Counting
 * differences cannot cancel out that way.
 */
async function pixelsChangedSince(page: any, key: string): Promise<number> {
  await settle(page);
  return await page.evaluate((k: string) => {
    const c = document.getElementById("scene") as HTMLCanvasElement;
    const before = (window as any).__e2eCanvas[k] as Uint8ClampedArray;
    const now = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    // A resized canvas is a different picture, not a redrawn ghost: say so
    // loudly rather than count bytes that no longer line up.
    if (now.length !== before.length) return Number.NaN;
    let changed = 0;
    for (let i = 0; i < now.length; i += 4) {
      if (
        Math.abs(now[i] - before[i]) > 12 ||
        Math.abs(now[i + 1] - before[i + 1]) > 12 ||
        Math.abs(now[i + 2] - before[i + 2]) > 12
      )
        changed++;
    }
    return changed;
  }, key);
}

test("editing a pattern previews the new layout IN PLACE OF the old copies", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Finger-Joint Box/ });
  await expect(item).toBeVisible();
  await item.click();
  const genDialog = page.locator(".tp-dialog");
  await expect(genDialog).toBeVisible();
  await genDialog.locator(".tp-apply-btn").click();
  await expect(genDialog).toBeHidden();

  const openPatternDialog = async () => {
    await page.keyboard.press("Control+a");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const mi = page.locator(".fmenu-item", { hasText: /^Linear Pattern/ });
    await expect(mi).toBeVisible();
    await mi.click();
    const d = page.locator(".tp-dialog");
    await expect(d).toBeVisible();
    return d;
  };

  // Commit a 3-wide pattern.
  let dialog = await openPatternDialog();
  let fields = dialog.locator("input.dim");
  await fields.nth(0).fill("3");
  await fields.nth(1).fill(String(PITCH));
  await fields.nth(1).dispatchEvent("input");
  await dialog.locator(".tp-apply-btn").click();
  await expect(dialog).toBeHidden();

  // Measure with the same selection state the dialog helper leaves behind —
  // selected entities draw in a different colour, with handles, and comparing
  // across a selection change measures the highlight, not the geometry.
  await page.keyboard.press("Control+a");
  // All three copies are committed by now, so plain doc bounds cover them.
  await fitView(page);
  const committedInk = await settledInk(page);
  const entitiesCommitted = await page.evaluate(() => (window as any).__app.doc.entities.length);

  // Re-open it — the dialog must recognise the existing pattern — and wind the
  // count DOWN.
  dialog = await openPatternDialog();
  await expect(dialog).toContainText("Edit Linear Pattern");
  fields = dialog.locator("input.dim");
  await fields.nth(0).fill("2");
  await fields.nth(0).dispatchEvent("input");
  await expect(dialog).toContainText("2 total instances");

  const previewInk = await settledInk(page);

  // The point of the change: dropping a copy must SHOW a dropped copy. Ghosting
  // over the committed geometry could only ever add ink, never remove it, so
  // this assertion fails outright under the old behaviour.
  expect(committedInk - previewInk).toBeGreaterThan(CLEAR_MARGIN);
  // Still nothing committed while previewing.
  expect(await page.evaluate(() => (window as any).__app.doc.entities.length)).toBe(
    entitiesCommitted,
  );

  // Cancel restores the copies the ghost was standing in for.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  // Back within a fraction of a percent; a copy that failed to come back would
  // be a third of the geometry, nowhere near this tolerance.
  await expect
    .poll(async () => Math.abs((await settledInk(page)) - committedInk) < committedInk * 0.01, {
      message: "hidden copies never came back after Cancel",
    })
    .toBe(true);
});

test("the mirror checkboxes are reachable and change the ghost", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Finger-Joint Box/ });
  await expect(item).toBeVisible();
  await item.click();
  const genDialog = page.locator(".tp-dialog");
  await expect(genDialog).toBeVisible();
  await genDialog.locator(".tp-apply-btn").click();
  await expect(genDialog).toBeHidden();

  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const mi = page.locator(".fmenu-item", { hasText: /^Linear Pattern/ });
  await expect(mi).toBeVisible();
  await mi.click();
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  const boxes = dialog.getByRole("checkbox", {name: /^Mirror alternate/});
  await expect(boxes).toHaveCount(2);

  // happy-dom has no layout, so it calls a zero-width control visible. Only a
  // real browser can say whether these are actually reachable.
  for (let i = 0; i < 2; i++) {
    const box = await boxes.nth(i).boundingBox();
    expect(box, `checkbox ${i} has no box`).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
  }

  // Centre-to-centre explicitly: the spacing below is written as a step, and a
  // new pattern now opens in gap mode where the same number lands the copies a
  // motif-width further out — off-screen, where nothing can change.
  await dialog.locator("select:has(option[value=step])").selectOption("step");
  const fields = dialog.locator("input.dim");
  await fields.nth(0).fill("3");
  await fields.nth(1).fill(String(PITCH));
  await fields.nth(1).dispatchEvent("input");
  // Two further copies are ghosted to the +X side and are not in doc.bounds().
  await fitView(page, 2 * PITCH);
  const plain = await shot(page);

  /*
   * Ticking mirror must redraw the ghost.
   *
   * Compared as a PICTURE, not as an ink count. Reflecting a motif moves ink
   * around without changing how much of it there is, so the count barely
   * shifts even though the drawing plainly differs: measured on main, this
   * assertion's margin over CLEAR_MARGIN was 1137 vs 1000 — 13%, for a check
   * whose own file warns the delta should be "thousands of pixels and not
   * tens". Nine pixels of extra tool-palette width took it to 903 and the test
   * red, which is a toolbar deciding a question about mirroring.
   *
   * A screenshot hash asks the thing the test is actually named after — did
   * the ghost redraw — and it cannot be talked out of an answer by chrome
   * width, scale, or ink that happens to balance. It is also what the first
   * test in this file already uses for exactly this question.
   */
  await boxes.nth(0).check();
  await boxes.nth(0).dispatchEvent("input");
  await expect
    .poll(async () => await shot(page), { message: "ticking mirror did not change the ghost" })
    .not.toBe(plain);
});

test("the hexagonal pattern dialog is reachable and ghosts a staggered lattice", async ({
  page,
}) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Finger-Joint Box/ });
  await expect(item).toBeVisible();
  await item.click();
  const genDialog = page.locator(".tp-dialog");
  await expect(genDialog).toBeVisible();
  await genDialog.locator(".tp-apply-btn").click();
  await expect(genDialog).toBeHidden();

  await page.keyboard.press("Control+a");
  // A 3x3 lattice is ghosted below; leave room for it before the baseline, so
  // both readings are taken at one scale.
  await fitView(page, 2 * PITCH, 2 * PITCH);
  const baseline = await settledInk(page);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const mi = page.locator(".fmenu-item", { hasText: /^Hexagonal Pattern/ });
  await expect(mi).toBeVisible();
  await mi.click();

  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Hexagonal Pattern");
  await expect(page.locator(".tp-backdrop--peek")).toHaveCount(1);

  // The stagger select must be a real, reachable control.
  const sel = dialog.locator("select");
  await expect(sel).toHaveCount(1);
  const box = await sel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);

  const fields = dialog.locator("input.dim");
  await fields.nth(0).fill("3"); // columns
  await fields.nth(1).fill("3"); // rows
  await fields.nth(2).fill(String(PITCH)); // spacing — see PITCH
  await fields.nth(2).dispatchEvent("input");
  await expect(dialog).toContainText("9 total instances");
  await expect(dialog).toContainText("60° staggered");

  // Poll rather than read once: the assertion is what must become true, and
  // waiting for it is not the same as waiting a fixed time and hoping.
  await expect
    .poll(async () => (await settledInk(page)) - baseline > CLEAR_MARGIN, {
      message: "the hex lattice never appeared on the canvas",
    })
    .toBe(true);
  await rememberCanvas(page, "row");

  /*
   * Switching the stagger axis must redraw it differently.
   *
   * Counted as pixels CHANGED, not as a change in ink. Row and column stagger
   * draw the same nine overlapping copies in different places, so the ink a
   * column stagger adds in one spot it mostly takes away in another. This
   * assertion used to read the ink total and went red with the ghost redrawing
   * perfectly. Bisected to #553, which moved the grid and the red/green axis
   * lines to count from the work origin, 50mm over from the sheet corner. Ink
   * counts grid lines too, so the ghost landing on different grid lines took
   * the delta from 1387 to 622, under CLEAR_MARGIN. Same canvas size, same
   * scale, and the ghost's shapes byte-identical on both sides of that commit:
   * the grid decided a question about the lattice, the way the toolbar once
   * decided the mirror test above.
   */
  await sel.selectOption("column");
  await expect
    .poll(async () => await pixelsChangedSince(page, "row"), {
      message: "changing the stagger axis did not redraw the ghost",
    })
    .toBeGreaterThan(CLEAR_MARGIN);

  // The control: the same measurement reads nothing when nothing should have
  // changed. Back to a row stagger must give back the row picture — which also
  // proves the count above came from the stagger, not from something else on
  // the canvas landing late.
  await sel.selectOption("row");
  await expect
    .poll(async () => await pixelsChangedSince(page, "row"), {
      message: "a row stagger again did not redraw the row lattice",
    })
    .toBe(0);

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("applying a hex pattern commits the lattice the ghost promised", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Finger-Joint Box/ });
  await expect(item).toBeVisible();
  await item.click();
  const genDialog = page.locator(".tp-dialog");
  await expect(genDialog).toBeVisible();
  await genDialog.locator(".tp-apply-btn").click();
  await expect(genDialog).toBeHidden();

  const sourceCount = await page.evaluate(
    () => (window as any).__app.doc.entities.length as number,
  );

  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: /^Hexagonal Pattern/ }).click();
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  const fields = dialog.locator("input.dim");
  await fields.nth(0).fill("3");
  await fields.nth(1).fill("2");
  await fields.nth(2).fill(String(PITCH));
  await fields.nth(2).dispatchEvent("input");
  await dialog.locator("select").selectOption("column");
  await dialog.locator(".tp-apply-btn").click();
  await expect(dialog).toBeHidden();

  // Committing is the half a preview cannot prove: the copies must actually land
  // in the document, recorded as a hex pattern with the params that were typed.
  const state = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const pat = doc.patterns[doc.patterns.length - 1];
    return {
      entities: doc.entities.length as number,
      kind: pat.kind as string,
      params: pat.params as Record<string, unknown>,
      steps: pat.instanceIds.length as number,
      copies: pat.instanceIds.flat().length as number,
      allPresent: pat.instanceIds
        .flat()
        .every((id: string) => doc.entities.some((e: any) => e.id === id)),
    };
  });

  expect(state.kind).toBe("hex");
  expect(state.params.orientation).toBe("column"); // the select is wired to the commit
  expect(state.params.spacing).toBe(PITCH);
  expect(state.steps).toBe(5); // 3x2 cells, less the source's own
  expect(state.allPresent).toBe(true);
  // Every step copies the whole motif, so the document grew by steps x motif.
  const motif = sourceCount - 1; // less the implicit origin point
  expect(state.entities - sourceCount).toBe(state.steps * motif);
  expect(state.copies).toBe(state.steps * motif);
});

/** Model millimetres → viewport pixels, through the app's own viewport. */
async function toPx(page: any, mm: [number, number]): Promise<{ x: number; y: number }> {
  return page.evaluate(([x, y]: [number, number]) => {
    const app = (window as any).__app;
    const p = app.view.worldToScreen({ x, y });
    const r = app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, mm);
}

async function pickTool(page: any, label: string): Promise<void> {
  await page.locator(`button.tool-btn[data-tip^="${label}"]`).click();
}

async function dragShape(page: any, a: [number, number], b: [number, number]): Promise<void> {
  const p = await toPx(page, a);
  const q = await toPx(page, b);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2);
  await page.mouse.move(q.x, q.y);
  await page.mouse.up();
}

for (const kind of ["Linear", "Circular"]) {
  test(`${kind} links master changes, respects CAM opt-out and allows suppression`, async ({page}) => {
    await page.goto(APP_URL);
    await waitForApp(page);
    await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
    await page.locator("#npd-backdrop .tp-apply-btn").click();
    await pickTool(page, "Circle");
    await dragShape(page, [40, 60], [45, 60]);
    await pickTool(page, "Select");
    await page.evaluate(defaults => {
      const doc = (window as any).__app.doc;
      const circle = doc.entities.find((e:any) => e.type === "circle");
      doc.operations.push({...defaults, name:"Pilot", type:"drill", id:"pilot", side:"outside", entityIds:[circle.id]});
      doc.emitChange();
    }, DEFAULTS);
    await page.keyboard.press("Control+a");
    await page.getByRole("button", {name:"Edit", exact:true}).click();
    await page.locator(".fmenu-item", {hasText: new RegExp(`^${kind} Pattern`)}).click();
    const dialog = page.locator(".tp-dialog");
    await dialog.locator("input.dim").nth(1).fill(kind === "Circular" ? "80" : "20");
    await dialog.locator(".tp-field", {hasText:"Pilot"}).locator("input").uncheck();
    await dialog.locator(".tp-apply-btn").click();
    await expect(dialog).toBeHidden();
    await page.evaluate(() => {
      const doc = (window as any).__app.doc;
      doc.entities.find((e:any) => e.id === doc.patterns[0].sourceIds[0]).radius = 6;
      doc.emitChange();
    });
    const pos = await page.evaluate(() => {
      const doc = (window as any).__app.doc;
      const pat = doc.patterns[0];
      const copy = doc.entities.find((e:any) => e.id === pat.instanceIds[0][0]);
      return { excluded: pat.excludedOpIds, radius: copy.radius, center: copy.center };
    });
    expect(pos.excluded).toEqual(["pilot"]);
    expect(pos.radius).toBe(6);
    const pt = await toPx(page, [pos.center.x + 6, pos.center.y]);
    await page.mouse.click(pt.x, pt.y);
    const link = page.locator(".pattern-link-bar");
    await expect(link).toContainText("Linked copy");
    await link.getByRole("button",{name:"Edit Master"}).click();
    await expect(link).toContainText("New shapes repeat");
    await pickTool(page, "Circle");
    await dragShape(page,[40,90],[50,90]);
    await expect.poll(() => page.evaluate(() => (window as any).__app.doc.patterns[0].sourceIds.length)).toBe(2);
    await link.getByRole("button",{name:"Done"}).click();
    await pickTool(page, "Select");
    const sizes = await page.evaluate(() => {
      const pat = (window as any).__app.doc.patterns[0];
      return [pat.sourceIds,...pat.instanceIds].map(row => row.length);
    });
    expect(new Set(sizes)).toEqual(new Set([2]));
    const revised = await page.evaluate(() => {
      const doc = (window as any).__app.doc;
      return doc.entities.find((e:any) => e.id === doc.patterns[0].instanceIds[0][0]).center;
    });
    const updated = await toPx(page,[revised.x + 6, revised.y]);
    await page.mouse.click(updated.x, updated.y, {button:"right"});
    await page.locator(".ctxmenu .fmenu-item", {hasText:"Suppress Instance"}).click();
    expect(await page.evaluate(() => (window as any).__app.doc.patterns[0].suppressedKeys)).toHaveLength(1);
  });
}

test("the panel checkbox is a real control, and confines the ghost", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  // A small motif, and a panel drawn around it.
  await pickTool(page, "Circle");
  await dragShape(page, [30, 60], [40, 60]);
  await pickTool(page, "Rectangle");
  await dragShape(page, [10, 20], [200, 100]);

  await pickTool(page, "Select");
  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: /^Linear Pattern/ }).click();
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  // The panel row appears only when the selection encloses a motif, so it is
  // conditional layout — happy-dom would call a zero-width control visible, and
  // only a real browser can say whether it can be reached and ticked.
  const panelBox = dialog.locator('input[type="checkbox"]').last();
  await expect(panelBox).toBeVisible();
  const box = await panelBox.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);
  await expect(dialog).toContainText(/enclosing/i); // "Fill the enclosing rectangle only"

  // Centre-to-centre explicitly: the spacing below is written as a step, and a
  // new pattern now opens in gap mode where the same number lands the copies a
  // motif-width further out — off-screen, where nothing can change.
  await dialog.locator("select").selectOption("step");
  const fields = dialog.locator("input.dim");
  await fields.nth(0).fill("8"); // more columns than the panel can hold
  await fields.nth(1).fill("30");
  await fields.nth(1).dispatchEvent("input");
  const unbounded = await settledInk(page);

  await panelBox.check();
  await panelBox.dispatchEvent("input");
  // Confining it must REMOVE ink: the copies past the panel edge stop being drawn.
  await expect
    .poll(async () => unbounded - (await settledInk(page)) > CLEAR_MARGIN, {
      message: "ticking the panel did not drop the copies outside it",
    })
    .toBe(true);

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("Match item size sets the spacing to the shape's own size, in both modes", async ({
  page,
}) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await pickTool(page, "Rectangle");
  await dragShape(page, [20, 20], [90, 60]);
  await pickTool(page, "Select");
  await page.keyboard.press("Control+a");

  // Measure the shape the way the dialog will, rather than assuming the drag
  // landed on exact world coordinates — the assertion is "spacing equals the
  // shape's width", which is the actual promise.
  const size = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    const sel = doc.selected;
    const bs = sel.map((e: any) => e.bounds());
    const minx = Math.min(...bs.map((b: any) => b.min.x));
    const maxx = Math.max(...bs.map((b: any) => b.max.x));
    const miny = Math.min(...bs.map((b: any) => b.min.y));
    const maxy = Math.max(...bs.map((b: any) => b.max.y));
    return { w: maxx - minx, h: maxy - miny };
  });
  expect(size.w).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: /^Linear Pattern/ }).click();
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  // Both new controls must be reachable, not merely present. happy-dom has no
  // layout and calls a zero-width control visible.
  const modeSel = dialog.locator("select");
  const btn = dialog.getByRole("button", { name: "Match item size" });
  for (const loc of [modeSel, btn]) {
    const box = await loc.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
  }

  const fields = dialog.locator("input.dim");
  const spacingX = fields.nth(1);
  const spacingY = fields.nth(3);

  // Centre-to-centre: the button fills in the shape's own width and height.
  // Set the mode explicitly — a new pattern now opens in gap mode, where the
  // same button means 0.
  await modeSel.selectOption("step");
  await btn.click();
  expect(Number(await spacingX.inputValue())).toBeCloseTo(size.w, 3);
  expect(Number(await spacingY.inputValue())).toBeCloseTo(size.h, 3);

  // Gap mode: edge to edge is a gap of zero, not the width.
  await modeSel.selectOption("gap");
  await btn.click();
  expect(await spacingX.inputValue()).toBe("0");
  expect(await spacingY.inputValue()).toBe("0");

  // The dialog opens in gap mode, so a new pattern is seamless with no typing.
  // And the two routes agree on the canvas.
  await fields.nth(0).fill("3");
  await fields.nth(0).dispatchEvent("input");
  await rememberCanvas(page, "gap");

  /*
   * Agree means the SAME picture, pixel for pixel — not the same amount of ink.
   * This used to compare ink totals within CLEAR_MARGIN, which cannot see copies
   * that land in the wrong place. Mutation-checked: with gap mode stepping 2mm
   * too far, so the rectangles stand apart instead of touching, the ink check
   * passed while 1775 pixels had changed. Counting changed pixels catches any
   * copy that moved.
   */
  await modeSel.selectOption("step");
  await btn.click();
  await expect
    .poll(async () => await pixelsChangedSince(page, "gap"), {
      message: "seamless via gap-0 and via match-size drew different things",
    })
    .toBe(0);

  /*
   * The control: a zero above is only worth something if this measurement sees
   * copies move at all — two routes that both drew nothing would agree too.
   * Open the spacing up and the same count must find the copies elsewhere.
   *
   * The bar is "anything changed", not CLEAR_MARGIN. A ghost that draws nothing
   * reads exactly 0 here (mutation-checked), and the zero just above shows this
   * canvas has no noise of its own to clear. A margin would only add fragility:
   * three thin outlines moving read 1124 when this was written, too near 1000
   * for a narrower canvas not to tip it — the way the grid tipped the hex test.
   */
  await spacingX.fill(String(size.w * 2));
  await spacingX.dispatchEvent("input");
  await expect
    .poll(async () => await pixelsChangedSince(page, "gap"), {
      message: "a wider spacing did not redraw the ghost, so a zero above proves nothing",
    })
    .toBeGreaterThan(0);
});

test("sweeping the canvas sizes the grid, and releases the canvas afterwards", async ({ page }) => {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();

  await pickTool(page, "Rectangle");
  await dragShape(page, [20, 20], [40, 40]); // a 20mm motif
  await pickTool(page, "Select");
  await page.keyboard.press("Control+a");

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".fmenu-item", { hasText: /^Linear Pattern/ }).click();
  const dialog = page.locator(".tp-dialog");
  await expect(dialog).toBeVisible();

  const sizeBtn = dialog.getByRole("button", { name: /Size on canvas/ });
  const box = await sizeBtn.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);

  const countX = dialog.locator("input.dim").nth(0);
  await sizeBtn.click();
  // Armed: the button says so, rather than looking identical to its idle state.
  await expect(dialog.getByRole("button", { name: /Sweeping/ })).toBeVisible();

  // Sweep out to x=200mm. The motif is 20 wide and the dialog opens seamless
  // (gap 0 → step 20), so ~9 columns should fill it. The exact number depends on
  // where the drag actually landed, so assert it GREW rather than pinning it.
  const far = await toPx(page, [200, 30]);
  await page.mouse.move(far.x, far.y);
  await expect.poll(async () => Number(await countX.inputValue())).toBeGreaterThan(3);

  const swept = Number(await countX.inputValue());
  await page.mouse.click(far.x, far.y);
  await expect(sizeBtn).toBeVisible(); // back to idle
  expect(Number(await countX.inputValue())).toBe(swept); // the click kept it

  // Closing must hand the canvas back. A handler left armed would swallow every
  // click on the drawing, with nothing on screen to explain why.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  const handlers = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    return { pick: doc.regionPickHandler, hover: doc.regionHoverHandler };
  });
  expect(handlers.pick).toBeNull();
  expect(handlers.hover).toBeNull();
});
