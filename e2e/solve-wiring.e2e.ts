/**
 * The solve path, end to end, through the real app.
 *
 * `test/solveCoordinator.test.ts` covers the orchestration in isolation. This
 * covers the half that unit tests structurally cannot: that the coordinator is
 * actually CONSTRUCTED and WIRED — that its verdict reaches the status bar. A
 * green suite once coexisted with stock-thickness changes re-driving nothing,
 * because every assertion stopped at the model and none looked at the screen.
 *
 * Assertions read user-visible text rather than the App's fields. The status bar
 * is the contract; the wiring behind it is free to move.
 *
 * NB on fixtures: do NOT reach for a `fixed` constraint to build a
 * "fully constrained" case. Fixed geometry contributes no solver variables, so
 * `solveStatusLabel` returns null and the status bar goes BLANK — an assertion
 * that the bar does not say "Under-constrained" then passes against an app
 * rendering nothing at all. The cases below compare DOF *counts* instead, which
 * cannot pass on a blank bar.
 */
import { expect, openDoc, test } from "./appFixture";
import type { Page } from "@playwright/test";
import { CADDocument } from "../src/model/document";
import { LineEntity, RectEntity } from "../src/model/entities";
import { makeConstraint } from "../src/model/constraints";
import { serializeDoc } from "../src/io/fileio";

/** Two unconstrained lines: 8 solver variables, none removed → 8 DOF. */
function looseSketch(): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.add(new LineEntity({ x: 20, y: 20 }, { x: 120, y: 20 }));
  doc.add(new LineEntity({ x: 120, y: 20 }, { x: 120, y: 90 }));
  return JSON.stringify(serializeDoc(doc, "solve-wiring-loose"));
}

/** The same two lines, pinned down to 4 DOF by three constraints. */
function constrainedSketch(): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const a = doc.add(new LineEntity({ x: 20, y: 20 }, { x: 120, y: 20 }));
  const b = doc.add(new LineEntity({ x: 120, y: 20 }, { x: 120, y: 90 }));
  doc.addConstraint(makeConstraint("horizontal", { entities: [a.id] }));
  doc.addConstraint(makeConstraint("vertical", { entities: [b.id] }));
  doc.addConstraint(
    makeConstraint("coincident", {
      points: [
        { entityId: a.id, key: "b" },
        { entityId: b.id, key: "a" },
      ],
    }),
  );
  return JSON.stringify(serializeDoc(doc, "solve-wiring-constrained"));
}

const statusText = async (page: Page): Promise<string> =>
  (await page.locator(".status-item").allTextContents()).join(" | ");

test("the status bar reports the loose sketch's real DOF count", async ({ page }) => {
  await openDoc(page, looseSketch());
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/Under-constrained/i);
  await expect.poll(() => statusText(page)).toMatch(/\b8\s*free/i);
});

test("adding constraints lowers the reported DOF", async ({ page }) => {
  // The positive control for the test above: 8 and 4 come from the same code
  // path on different documents, so neither can be a hardcoded label.
  await openDoc(page, constrainedSketch());
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/\b4\s*free/i);
});

test("changing stock thickness re-drives the solve without throwing", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await openDoc(page, looseSketch());
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/\b8\s*free/i);

  await page.evaluate(() => {
    const app = (
      window as unknown as {
        __app: { project: { doc: { stockThickness: number; emitChange(): void } } };
      }
    ).__app;
    app.project.doc.stockThickness = 25;
    app.project.doc.emitChange();
  });

  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/\b8\s*free/i);
  expect(errors, "changing stock thickness threw").toEqual([]);
});

/**
 * A 40x20 rectangle whose width dimension names `bl`/`br`.
 *
 * `detached` produces the state a user reaches by rotating it off-axis: the
 * Rotate tool cannot hold an axis-aligned RectEntity at 45 degrees, so it
 * rebuilds the shape as a polyline REUSING THE SAME ID, and a polyline has no
 * `bl`. Built here as a saved file rather than by driving the handle, which
 * also pins the part that matters most — the broken state SURVIVES a save and
 * reload, so it is not a transient the next open would clear.
 */
function dimensionedRect(detached: boolean): string {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 40 }));
  doc.dimensions.push({
    id: "d1",
    type: "horizontal",
    points: [
      { entityId: r.id, key: detached ? "no-such-corner" : "bl" },
      { entityId: r.id, key: detached ? "gone-too" : "br" },
    ],
    entities: [],
    value: 40,
    driving: true,
    offset: -12,
  });
  return JSON.stringify(serializeDoc(doc, detached ? "detached" : "attached"));
}

/**
 * The tallest status item against the bar that holds it.
 *
 * Not the bar's own height: `#statusbar` is a fixed 26px and does NOT grow when
 * its contents wrap — measured, after a first attempt at this guard compared
 * bar heights and could not fail. What actually happens when the row is too
 * crowded is that the ITEMS wrap internally and are clipped: every item goes
 * from ~13px to ~27px while the bar stays 26. So an item as tall as its own
 * container is the signal, and it needs no magic number.
 */
const tallestItemVsBar = (page: Page): Promise<{ item: number; bar: number }> =>
  page.evaluate(() => {
    const bar = document.querySelector("#statusbar") as HTMLElement;
    const items = [...document.querySelectorAll(".status-item")] as HTMLElement[];
    return {
      item: Math.max(...items.map((e) => e.getBoundingClientRect().height)),
      bar: bar.getBoundingClientRect().height,
    };
  });

test("a dimension that lost its anchor is named in the status bar", async ({ page }) => {
  await openDoc(page, dimensionedRect(true));
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/dimension detached/i);
});

test("an attached dimension says nothing — the control for the warning above", async ({ page }) => {
  // Same geometry, same dimension, resolvable keys. Without this the test above
  // passes just as well against a bar that shows the warning permanently.
  await openDoc(page, dimensionedRect(false));
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/Under-constrained|Fully/i);
  expect(await statusText(page)).not.toMatch(/detached/i);
});

test("the warning does not wrap the status bar's items onto a second line", async ({ page }) => {
  // The first version of this message was a full sentence, and in the app it
  // wrapped every readout in the bar onto two clipped lines — "Under-constrained
  // · N free" and the snap toggles included. Nothing in a DOM test can see
  // that, since happy-dom has no layout.
  //
  // The Rotate tool is activated first on purpose: its hint shares the bar, and
  // the crowding is what makes the row overflow at all. Without it there is
  // slack and this test passes against a message of any length — which is
  // exactly how the first attempt at this guard came to be unfailable.
  await openDoc(page, dimensionedRect(false));
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/Under-constrained|Fully/i);

  await page.keyboard.press("q");
  await page.evaluate(() => {
    // Detach the dimension and re-drive the solve, which is what the Rotate
    // tool does after it swaps the entity (`ctx.solve()`); `emitChange` alone
    // repaints without re-publishing a verdict.
    const app = (
      window as unknown as {
        __app: {
          solver: { run(): void };
          project: { doc: { dimensions: { points: { key: string }[] }[] } };
        };
      }
    ).__app;
    for (const p of app.project.doc.dimensions[0].points) p.key = "no-such-corner";
    app.solver.run();
  });
  await expect.poll(() => statusText(page), { timeout: 8000 }).toMatch(/dimension detached/i);

  const { item, bar } = await tallestItemVsBar(page);
  expect(bar, "control: the bar has a height to compare against").toBeGreaterThan(0);
  expect(
    item,
    `a status item is ${item}px inside a ${bar}px bar — the row has wrapped`,
  ).toBeLessThan(bar);
});
