import { expect, openDoc, test } from "./appFixture";

/**
 * Edit Block as a MODE, driven through the real app (plan §14.7).
 *
 * Everything here is invisible to the unit suite by construction: happy-dom has
 * no layout engine, so it cannot tell whether the status row is on screen, and
 * it does not paint, so it cannot see the canvas dimming that marks the block
 * you are inside. Those two are the signals whose absence made the mid-edit save
 * bug silent — "deselect and nothing says you are in the mode".
 *
 * The document is loaded as a real `.rcam`, so this also exercises the file half
 * of the change: `parentGroupId` surviving a load, and the repair pass leaving a
 * well-formed nesting alone.
 */

/** A fixture block holding a line, with a nested "Holes" block holding a circle. */
const NESTED_RCAM = JSON.stringify({
  version: 3,
  name: "Nested",
  canvas: { width: 200, height: 150 },
  displayUnit: "mm",
  entities: [
    { type: "line", id: "ent-line", a: { x: 20, y: 20 }, b: { x: 60, y: 20 } },
    { type: "circle", id: "ent-circle", center: { x: 120, y: 90 }, radius: 10 },
    { type: "line", id: "ent-outside", a: { x: 10, y: 130 }, b: { x: 190, y: 130 } },
  ],
  constraints: [],
  dimensions: [],
  groups: [
    {
      id: "e2e-outer",
      name: "Fixture",
      entityIds: ["ent-line"],
      rigid: true,
      origin: { x: 40, y: 20 },
      angle: 0,
    },
    {
      id: "e2e-inner",
      name: "Holes",
      entityIds: ["ent-circle"],
      parentGroupId: "e2e-outer",
      rigid: true,
      origin: { x: 120, y: 90 },
      angle: 0,
    },
  ],
});

/** Select exactly the entities of one group, through the running document. */
async function selectGroup(page: import("@playwright/test").Page, groupId: string): Promise<void> {
  await page.evaluate((id) => {
    const doc = (window as unknown as { __app: { project: { doc: unknown } } }).__app.project
      .doc as {
      groups: { id: string; entityIds: string[] }[];
      entities: { id: string; selected: boolean }[];
      emitChange(): void;
    };
    const g = doc.groups.find((x) => x.id === id);
    if (!g) throw new Error(`no group ${id}`);
    for (const e of doc.entities) e.selected = g.entityIds.includes(e.id);
    doc.emitChange();
  }, groupId);
}

/** The live document's block state, as the app actually holds it. */
async function blockState(page: import("@playwright/test").Page): Promise<{
  path: string[];
  outer?: boolean;
  inner?: boolean;
  innerParent?: string;
}> {
  return page.evaluate(() => {
    const doc = (window as unknown as { __app: { project: { doc: unknown } } }).__app.project
      .doc as {
      groups: { id: string; rigid?: boolean; parentGroupId?: string }[];
      editingBlockPath: string[];
    };
    return {
      path: [...doc.editingBlockPath],
      outer: doc.groups.find((g) => g.id === "e2e-outer")?.rigid,
      inner: doc.groups.find((g) => g.id === "e2e-inner")?.rigid,
      innerParent: doc.groups.find((g) => g.id === "e2e-inner")?.parentGroupId,
    };
  });
}

test.describe("nested blocks / Edit Block mode", () => {
  test("a nested block survives a real file load", async ({ page }) => {
    await openDoc(page, NESTED_RCAM);
    const state = await blockState(page);
    // The parent pointer is not something the schema can enforce, so this is
    // the check that it round-trips through the loader AND that the repair pass
    // leaves a well-formed nesting alone.
    expect(state.innerParent).toBe("e2e-outer");
    const repairs = await page.evaluate(
      () =>
        (
          (window as unknown as { __app: { project: { doc: unknown } } }).__app.project.doc as {
            blockTreeRepairs: string[];
          }
        ).blockTreeRepairs,
    );
    expect(repairs).toEqual([]);
  });

  test("the mode is visible on screen, and Escape pops one level at a time", async ({ page }) => {
    await openDoc(page, NESTED_RCAM);
    const status = page.locator("#statusbar");

    // Outside the mode nothing claims a block is open.
    await expect(status).not.toContainText("Editing");

    await selectGroup(page, "e2e-outer");
    await page.keyboard.press("Control+e");

    // REACHABLE, not merely in the DOM: happy-dom reports a display:none control
    // as visible, so the size has to come from a real layout.
    await expect(status).toContainText("Editing Fixture");
    const box = await status.getByText("Editing Fixture").first().boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(0);

    // Descend into the nested block: the trail shows both levels.
    await selectGroup(page, "e2e-inner");
    await page.keyboard.press("Control+e");
    await expect(status).toContainText("Holes");
    expect((await blockState(page)).path).toEqual(["e2e-outer", "e2e-inner"]);

    // Escape pops ONE level.
    await page.keyboard.press("Escape");
    await expect(status).toContainText("Editing Fixture");
    await expect(status).not.toContainText("Holes");
    expect(await blockState(page)).toMatchObject({
      path: ["e2e-outer"],
      outer: false,
      inner: true,
    });

    // ...and again leaves the mode, re-freezing what it left.
    await page.keyboard.press("Escape");
    await expect(status).not.toContainText("Editing");
    expect(await blockState(page)).toMatchObject({ path: [], outer: true, inner: true });
  });

  test("double-click enters the block under the cursor, then its child", async ({ page }) => {
    await openDoc(page, NESTED_RCAM);
    const canvas = page.locator("canvas").first();
    const status = page.locator("#statusbar");

    // Where the nested circle's rim actually is on screen, asked of the app's
    // own viewport rather than guessed from world coordinates.
    const at = await page.evaluate(() => {
      const app = (
        window as unknown as {
          __app: { view: { worldToScreen(p: { x: number; y: number }): { x: number; y: number } } };
        }
      ).__app;
      return app.view.worldToScreen({ x: 120, y: 100 });
    });

    // From outside, the double-click enters the OUTER block: clicking any
    // nested part of a block picks the whole block, one level per double-click.
    await canvas.dblclick({ position: { x: at.x, y: at.y } });
    await expect(status).toContainText("Editing Fixture");
    await expect(status).not.toContainText("Holes");

    // Inside it, the same gesture enters the CHILD.
    await canvas.dblclick({ position: { x: at.x, y: at.y } });
    await expect(status).toContainText("Holes");
  });

  test("geometry outside the edited block is dimmed on the canvas", async ({ page }) => {
    await openDoc(page, NESTED_RCAM);
    const canvas = page.locator("canvas").first();

    const before = await canvas.screenshot();
    await selectGroup(page, "e2e-outer");
    await page.keyboard.press("Control+e");
    await expect(page.locator("#statusbar")).toContainText("Editing Fixture");
    const during = await canvas.screenshot();

    // The canvas must actually LOOK different — the renderer never read the edit
    // state before this, so there was no boundary on screen at all. Comparing
    // the painted bytes is the only way to see that from a test.
    expect(Buffer.compare(before, during)).not.toBe(0);
  });
});
