/**
 * Per-op run-time estimates, end to end in a real browser.
 *
 * This spec exists because the unit tests cannot reach the feature at all.
 * Every test in `test/opEstimate.test.ts` drives `OpEstimateManager` directly
 * with an injected estimator; none of them prove the toolpaths list ever ASKS
 * for an estimate. Deleting `this.estimateManager.scheduleOpEstimates()` from
 * `camBar.renderOps` — which kills the whole feature — leaves the full suite
 * green at 3190 tests. Nor can happy-dom close that gap: it has no `Worker`, so
 * the round-trip that actually fills a card is unreachable there, and the
 * placeholder assertion cannot tell "scheduled and pending" from "never
 * scheduled".
 *
 * So the chain under test here is the whole one: renderOps → the 150ms debounce
 * → `serializeDoc` → the G-code worker → `estimateOpSeconds` → the card. It is
 * the only place any of it runs for real.
 *
 * The three assertions after the first are the cache key ({@link
 * OpEstimateManager.opTimeKey}), whose failure mode is not a missing time but a
 * WRONG one that nothing corrects: an input the key misses leaves the card
 * looking settled forever, and it is read before cutting. Both inputs driven
 * below were live defects — the op's own JSON carries neither the geometry it
 * cuts nor, once `toolId` is set, the feeds it cuts at.
 */
import { readFileSync } from "node:fs";
import { expect, openDoc, test } from "./appFixture";

const rcam = readFileSync("e2e/fixtures/op-estimate.rcam", "utf8");

/** Seconds behind a card's "~1 min 12 s", or null while it still reads "…". */
function parseDuration(text: string | null): number | null {
  if (!text || text.includes("…")) return null;
  const h = /(\d+)\s*h/.exec(text);
  const m = /(\d+)\s*min/.exec(text);
  const s = /(\d+)\s*s\b/.exec(text);
  if (!h && !m && !s) return null;
  return Number(h?.[1] ?? 0) * 3600 + Number(m?.[1] ?? 0) * 60 + Number(s?.[1] ?? 0);
}

test("a toolpath card fills in its run time, and re-estimates when the cut changes", async ({
  page,
}) => {
  await openDoc(page, rcam);
  const camTab = page.locator(".rtab", { hasText: "Toolpaths" });
  await camTab.click();
  await expect(camTab).toHaveClass(/active/);

  const time = page.locator(".tp-op-time");
  await expect(time).toHaveCount(1);

  // The placeholder is what the list renders synchronously. Asserting it here
  // is not the point of the spec — it is the baseline the next assertion has to
  // move off, so that "a time appeared" cannot be satisfied by a card that was
  // never a placeholder in the first place.
  await expect(time).toHaveText("…");
  // The clock beside it is a drawn icon; the text check above would still
  // pass if it silently stopped being emitted.
  await expect(time.locator("svg")).toHaveCount(1);

  // --- the round trip actually happens ---------------------------------------
  // Nothing is clicked to make this happen: rendering the list is the trigger.
  const settled = async (): Promise<number> => {
    let seconds: number | null = null;
    await expect
      .poll(async () => (seconds = parseDuration(await time.textContent())), {
        message: "the card never left its … placeholder — the worker estimate never landed",
        timeout: 15_000,
      })
      .not.toBeNull();
    return seconds as unknown as number;
  };
  const first = await settled();
  expect(first).toBeGreaterThan(0);

  // --- the geometry is part of the cache key ---------------------------------
  // The op holds `entityIds`, not points, so a bigger rectangle is a longer cut
  // behind a byte-identical op. Mutate the live entity and emit the same change
  // the app's own drag does. (Never `await import("/src/…")` in a spec — that
  // loads a second module instance whose classes fail `instanceof`.)
  await page.evaluate(() => {
    const doc = (
      window as unknown as {
        __app: {
          project: {
            doc: {
              entities: { id: string; p1?: { x: number; y: number } }[];
              emitChange(): void;
            };
          };
        };
      }
    ).__app.project.doc;
    const rect = doc.entities.find((e) => e.id === "ent1");
    if (!rect?.p1) throw new Error("fixture entity ent1 is not a rectangle");
    rect.p1 = { x: 320, y: 240 }; // ~3x the perimeter
    doc.emitChange();
  });

  await expect
    .poll(async () => parseDuration(await time.textContent()), {
      message: "resizing the geometry the op cuts did not re-estimate it",
      timeout: 15_000,
    })
    .toBeGreaterThan(first * 2);
  const second = (await settled()) as number;

  // --- the resolved tool is part of the cache key ----------------------------
  // With `toolId` set the feeds come from `doc.tools`, not from the op, so this
  // changes the run time without touching the op at all.
  await page.evaluate(() => {
    const doc = (
      window as unknown as {
        __app: {
          project: { doc: { tools: { id: string; feedrate: number }[]; emitChange(): void } };
        };
      }
    ).__app.project.doc;
    const tool = doc.tools.find((t) => t.id === "tool1");
    if (!tool) throw new Error("fixture tool1 is missing from the library");
    tool.feedrate = 300; // a quarter of the fixture's 1200mm/min
    doc.emitChange();
  });

  await expect
    .poll(async () => parseDuration(await time.textContent()), {
      message: "editing the bound tool's feedrate did not re-estimate the op",
      timeout: 15_000,
    })
    .toBeGreaterThan(second * 2);
});
