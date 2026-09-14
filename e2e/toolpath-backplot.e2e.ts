/**
 * The job's cutter paths reach the drawing, through the real worker.
 *
 * The unit tests hold the shape of this — which paths exist, which one is
 * emphasised, how each is stroked — against an injected backplot source. What
 * they cannot show is that a real posted program, generated in a real Worker
 * from a real document, comes back and lands on the canvas in the right place.
 * Every one of those steps was wrong at some point during this change.
 *
 * The claim under test is the one the user actually made: "I don't know where
 * to look for toolpath visualization if you did that." So the first assertion
 * is that opening a document with toolpaths puts their paths on the drawing
 * with nothing clicked.
 */
import type { Page } from "@playwright/test";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/** Pixels that differ from the canvas background by more than this are "painted". */
const PAINTED = 24;

async function openCamExample(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  const card = page.locator(".welcome-example-card", { hasText: "Mounting Plate + CAM" });
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await expect(page.locator(".welcome-backdrop")).toHaveCount(0);
  // The Toolpaths panel is behind a tab, and its rows have to be reachable.
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
}

/** Wait for the debounced worker batch to land every operation's path. */
async function waitForPaths(page: Page, n: number): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as unknown as { __app: { doc: { toolpathBackplots: unknown[] } } }).__app.doc
              .toolpathBackplots.length,
        ),
      { timeout: 15000 },
    )
    .toBe(n);
}

/**
 * A cheap fingerprint of what is painted: how many canvas pixels are not the
 * flat background.
 *
 * Colour-free on purpose. A path drawn at 40% opacity is not its palette colour
 * any more, and asserting the blended value would pin the blend rather than the
 * drawing.
 */
async function paintedPixels(page: Page): Promise<number> {
  return page.evaluate(async (threshold) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const canvas = document.querySelector("canvas#scene") as HTMLCanvasElement;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    // The background, sampled from a corner the drawing never reaches.
    const [br, bg, bb] = [data[0], data[1], data[2]];
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      const d = Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb);
      if (d > threshold) n++;
    }
    return n;
  }, PAINTED);
}

test("a document's toolpaths draw their cutter paths with nothing selected", async ({ page }) => {
  await openCamExample(page);
  await waitForPaths(page, 2);

  const state = await page.evaluate(() => {
    const doc = (
      window as unknown as {
        __app: {
          doc: {
            operations: unknown[];
            toolpathBackplotFocusId: string | null;
            toolpathBackplots: { color: string; segments: { pts: unknown[] }[] }[];
          };
        };
      }
    ).__app.doc;
    return {
      ops: doc.operations.length,
      drawn: doc.toolpathBackplots.length,
      focus: doc.toolpathBackplotFocusId,
      colors: doc.toolpathBackplots.map((l) => l.color),
      points: doc.toolpathBackplots.map((l) => l.segments.reduce((n, s) => n + s.pts.length, 0)),
    };
  });

  // Every operation, not one, and not because anything was clicked.
  expect(state.drawn).toBe(state.ops);
  expect(state.focus, "something was already selected").toBeNull();
  expect(new Set(state.colors).size, "two operations share a colour").toBe(2);
  for (const n of state.points) expect(n, "an operation backplotted to nothing").toBeGreaterThan(4);
});

test("the paths are really painted, and the selected one is painted differently", async ({
  page,
}) => {
  await openCamExample(page);
  await waitForPaths(page, 2);

  const withPaths = await paintedPixels(page);

  // The control. Without it, "many pixels are not the background" is a claim
  // about the drawing, which is on screen either way.
  //
  // The operations go, not the layers. Emptying `toolpathBackplots` directly
  // does nothing you can measure: the panel re-renders on the change, the
  // manager still has the paths cached, and it puts them straight back — which
  // is correct, and which made the first version of this control silently
  // compare two identical frames.
  const withoutPaths = await page.evaluate(async (threshold) => {
    const doc = (
      window as unknown as {
        __app: {
          doc: { operations: unknown[]; toolpathBackplots: unknown[]; emitChange(): void };
        };
      }
    ).__app.doc;
    const kept = doc.operations;
    doc.operations = [];
    doc.emitChange();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const canvas = document.querySelector("canvas#scene") as HTMLCanvasElement;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    const [br, bg, bb] = [data[0], data[1], data[2]];
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      const d = Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb);
      if (d > threshold) n++;
    }
    const cleared = doc.toolpathBackplots.length;
    doc.operations = kept;
    doc.emitChange();
    return { n, cleared };
  }, PAINTED);

  // The control has to have actually taken the paths off the canvas.
  expect(withoutPaths.cleared, "the control did not clear the paths").toBe(0);
  expect(withPaths, "the cutter paths painted nothing").toBeGreaterThan(withoutPaths.n);

  // Putting the operations back costs a re-post: the manager prunes cache
  // entries for keys the document no longer has, so an op that was briefly
  // deleted comes back pending.
  await waitForPaths(page, 2);

  // Emphasis is visible: the same two paths look different depending on which
  // one is in front.
  const focus = (i: number) =>
    page.evaluate((idx) => {
      const doc = (
        window as unknown as {
          __app: {
            doc: {
              toolpathBackplots: { opId: string }[];
              toolpathBackplotFocusId: string | null;
              emitViewChange(): void;
            };
          };
        }
      ).__app.doc;
      doc.toolpathBackplotFocusId = doc.toolpathBackplots[idx].opId;
      doc.emitViewChange();
    }, i);

  await focus(0);
  const emphasisedFirst = await paintedPixels(page);
  await focus(1);
  const emphasisedSecond = await paintedPixels(page);

  expect(emphasisedFirst, "emphasising a different operation changed nothing on screen").not.toBe(
    emphasisedSecond,
  );
});

test("clicking a toolpath row emphasises it without hiding the others", async ({ page }) => {
  await openCamExample(page);
  await waitForPaths(page, 2);

  const read = () =>
    page.evaluate(() => {
      const doc = (
        window as unknown as {
          __app: {
            doc: {
              operations: { id: string }[];
              toolpathBackplots: unknown[];
              toolpathBackplotFocusId: string | null;
            };
          };
        }
      ).__app.doc;
      return {
        focus: doc.toolpathBackplotFocusId,
        drawn: doc.toolpathBackplots.length,
        firstOpId: doc.operations[0].id,
      };
    });

  const rows = page.locator(".tp-op-item");
  await expect(rows).toHaveCount(2);
  await rows.first().click();

  await expect(rows.first()).toHaveClass(/tp-op-active/);
  const after = await read();
  expect(after.focus).toBe(after.firstOpId);
  expect(after.drawn, "selecting one path took the others off the drawing").toBe(2);

  // ...and letting go of it leaves every path where it was.
  await rows.first().click();
  const cleared = await read();
  expect(cleared.focus).toBeNull();
  expect(cleared.drawn).toBe(2);
});
