/**
 * Shift- and Ctrl-clicking in the design tree, driven by a real browser.
 *
 * `test/designTree.test.ts` runs selection under happy-dom with synthetic events, and that is
 * where the rules are pinned. What only a browser adds:
 *
 *  - a trusted Shift-click natively SELECTS TEXT between two points unless something stops it: a
 *    blue smear laid over the tree that no happy-dom assertion can see, because happy-dom does no
 *    text selection at all. Several rules each stop it today (`user-select: none` on `body`, on
 *    `.design-tree-panel` and on the labels, and the rows are `draggable`), so the test for it
 *    does not pin any ONE of them: it fails only if the tree ends up selectable, which is the
 *    outcome the operator would see. Its control forces every layer off and shows the same
 *    gesture DOES smear;
 *  - the click lands on the row the operator actually sees, with the modifier keys a real
 *    pointer event carries.
 *
 * How the smear is measured, and why not the obvious way. The obvious gesture is: click one row,
 * Shift-click another, read `getSelection()`. It is a race. The first click changes the document
 * selection, the tree redraws its rows on the next animation frame, and the redraw deletes the node
 * the browser was about to extend the selection from. Whether the Shift-click got in first depends on
 * how fast the machine is: measured, that control came back empty 1 run in 3 unthrottled and 9 of 9
 * at 4x to 16x CPU slowdown, so it passed on a fast desktop and failed on CI. (The assertions that
 * the tree does NOT smear shared the flaw the other way round: on a slow machine they passed with
 * every protection removed.) So the gesture here anchors on the panel's static title, which changes
 * nothing and so rebuilds nothing, and the selection is read at `mouseup` in the capture phase, before
 * the tree's own click handler can queue a redraw. 20 of 20 smears with the protections forced off,
 * 20 of 20 clean as shipped, at 1x, 4x, 8x and 16x.
 *
 * Until this file, no spec clicked the tree with a modifier key (the review of 2026-10 noted it:
 * the multi-select that shipped in 2.2.0 had no browser coverage at all).
 */
/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import type { Page } from "@playwright/test";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, LineEntity, RectEntity } from "../src/model/entities";
import { expect, openDoc, test } from "./appFixture";

/** Tree order: Alpha [p, q], Members [a, b, c], then the loose line and circle. */
function scene() {
  const doc = new CADDocument({ width: 200, height: 150 }, "mm");
  const line = doc.add(new LineEntity({ x: 20, y: 120 }, { x: 80, y: 120 }));
  const circle = doc.add(new CircleEntity({ x: 120, y: 120 }, 15));
  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    doc.add(new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 }));
  const p = rect(20, 20, 40, 40);
  const q = rect(50, 20, 75, 45);
  const a = rect(20, 60, 40, 80);
  const b = rect(50, 60, 80, 90);
  const c = rect(90, 60, 125, 95);
  doc.groups.push({ id: "grp-a", name: "Alpha", entityIds: [p.id, q.id] });
  doc.groups.push({ id: "grp-m", name: "Members", entityIds: [a.id, b.id, c.id] });
  const named = { line, circle, p, q, a, b, c };
  return {
    text: JSON.stringify(serializeDoc(doc, "tree-multiselect")),
    names: Object.fromEntries(Object.entries(named).map(([n, e]) => [e.id, n])) as Record<string, string>,
    ids: Object.fromEntries(Object.entries(named).map(([n, e]) => [n, e.id])) as Record<string, string>,
  };
}

/** Entity rows in tree order. */
const ROW = { p: 0, q: 1, a: 2, b: 3, c: 4, line: 5, circle: 6 };

/** Open the flyout and wait for it to STOP MOVING (it slides 0 -> 250px; see design-tree.e2e.ts). */
async function openTree(page: Page): Promise<void> {
  await page.locator("#design-tree-toggle").click();
  await expect
    .poll(async () => (await page.locator(".design-tree-panel").boundingBox())?.width ?? 0)
    .toBe(250);
}

const row = (page: Page, index: number) =>
  page.locator(".tree-row.tree-item").nth(index).locator(".tree-label-group");
const groupLabel = (page: Page, name: string) =>
  page.locator(".tree-row.tree-folder-row", { hasText: name }).locator(".tree-label-group").first();

const selected = (page: Page, names: Record<string, string>): Promise<string> =>
  page.evaluate(
    (n) =>
      (window as any).__app.doc.selected
        .map((e: any) => n[e.id] ?? e.type)
        .sort()
        .join(","),
    names,
  );

/**
 * Note any native text selection at every mouseup, in the capture phase: before the tree's click
 * handler runs, so the redraw it queues cannot change what is recorded. See the header.
 */
async function recordNativeSelections(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as any).__nativeSelections = [];
    document.addEventListener(
      "mouseup",
      () => {
        const text = window.getSelection()?.toString() ?? "";
        if (text) (window as any).__nativeSelections.push(text);
      },
      true,
    );
  });
}
const nativeSelections = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).__nativeSelections);

/** Click the panel's title (an anchor that rebuilds nothing), then Shift-click a row's label. */
async function shiftClickAcrossTree(page: Page): Promise<void> {
  await page.locator(".design-tree-title").click();
  await page.locator(".tree-row.tree-item").nth(ROW.c).locator(".tree-label").click({ modifiers: ["Shift"] });
}

async function setup(page: Page) {
  const s = scene();
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDoc(page, s.text);
  await openTree(page);
  await expect(page.locator(".tree-row.tree-item")).toHaveCount(7);
  return s;
}

test("Shift-click on a group's label, with nothing selected, selects the whole group", async ({ page }) => {
  const { names } = await setup(page);
  expect(await selected(page, names), "precondition: nothing selected").toBe("");

  await groupLabel(page, "Members").click({ modifiers: ["Shift"] });

  expect(await selected(page, names)).toBe("a,b,c");
});

test("a Shift range between two rows selects the rows between them", async ({ page }) => {
  const { names } = await setup(page);

  await row(page, ROW.p).click();
  await row(page, ROW.c).click({ modifiers: ["Shift"] });

  expect(await selected(page, names)).toBe("a,b,c,p,q");
});

test("a Shift-click across the tree smears no native text", async ({ page }) => {
  await setup(page);
  await recordNativeSelections(page);

  await shiftClickAcrossTree(page);

  expect(await nativeSelections(page), "text the browser selected under the Shift-click").toEqual([]);
});

test("control: with every protection forced off, the same Shift-click DOES smear text", async ({ page }) => {
  await setup(page);
  // Everything selectable, nothing draggable: the page as it would be if nothing stopped a smear.
  // In CSS, not by editing today's rows: the tree redraws rows and would undo the edit.
  await page.addStyleTag({
    content:
      "*, *::before, *::after { user-select: text !important; -webkit-user-select: text !important; -webkit-user-drag: none !important; }",
  });
  await recordNativeSelections(page);

  await shiftClickAcrossTree(page);

  // If this came back empty, the test above could not have failed either.
  expect((await nativeSelections(page)).join("")).toContain("Rectangle");
});

test("a Shift range leaves out a hidden entity, but keeps one at either end", async ({ page }) => {
  const { names, ids } = await setup(page);

  // Control: with nothing hidden, the same range takes all three.
  await row(page, ROW.a).click();
  await row(page, ROW.c).click({ modifiers: ["Shift"] });
  expect(await selected(page, names)).toBe("a,b,c");

  await page.evaluate((id) => {
    const doc = (window as any).__app.doc;
    doc.entities.find((e: any) => e.id === id).visible = false;
    doc.emitChange();
  }, ids.b);

  await row(page, ROW.a).click();
  await row(page, ROW.c).click({ modifiers: ["Shift"] });
  expect(await selected(page, names), "b is hidden, so it is not in the range").toBe("a,c");

  await row(page, ROW.b).click();
  expect(await selected(page, names), "a plain click still selects a hidden row").toBe("b");
  await row(page, ROW.c).click({ modifiers: ["Shift"] });
  expect(await selected(page, names), "a hidden END of the range stays selected").toBe("b,c");
});

test("Ctrl-click on a group's label adds the whole group, completes a partly selected one, and removes it", async ({
  page,
}) => {
  const { names } = await setup(page);

  await row(page, ROW.line).click();
  await groupLabel(page, "Members").click({ modifiers: ["Control"] });
  expect(await selected(page, names)).toBe("a,b,c,line");

  await groupLabel(page, "Members").click({ modifiers: ["Control"] });
  expect(await selected(page, names), "a second Ctrl-click removes just that group").toBe("line");

  await row(page, ROW.a).click();
  await groupLabel(page, "Members").click({ modifiers: ["Control"] });
  expect(await selected(page, names), "one member selected: Ctrl-click completes the group").toBe("a,b,c");
});
