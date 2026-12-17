/**
 * Characterization + guard for the tool palette strip.
 *
 * The palette renders from `ToolManager.list()`, which is insertion order, so
 * the order tools are registered in IS the palette's visual order. That fact
 * was invisible to every unit test: the registration list lived in app.ts and
 * nothing imported it, so the "covers every registered tool" guard in
 * test/toolReference.test.ts compared a copy in shortcuts.ts against a copy in
 * the test file and never saw the app at all.
 *
 * This spec is the half that a unit test cannot cover. A unit test of the
 * registry tests the registry; only reading the rendered strip proves the
 * *app* builds its palette from it. Same lesson as the propertiesBar
 * `this.content` reassignment, where every unit test passed with seven
 * sections parented to the wrong node.
 *
 * The separators are part of the pin on purpose: they are group boundaries,
 * and a group boundary is exactly the kind of positional fact that goes wrong
 * silently when the order changes underneath it. They used to come from
 * `SEP_AFTER = new Set(["select", "bezier"])` in toolPalette.ts, which names a
 * boundary by whichever tool happens to sit last in it — so it meant something
 * different the moment the table was reordered, without that file changing.
 * They now derive from each row's `group`, which moved two dividers:
 *
 *  - Text joins the drawing tools, where app.ts's `// drawing` comment had
 *    always filed it, instead of sitting below the divider with dimension and
 *    modify. It creates geometry; it belongs there.
 *  - A third divider appears between Measure and Offset, so the dimension and
 *    modify bands are no longer run together.
 *
 * No tool changed position. That was checked by running this spec against the
 * old expectation after the move: the only diff was the two dividers.
 */
import { test, expect, waitForApp, APP_URL } from "./appFixture";

/**
 * The palette strip as a flat token list in DOM order: a button contributes its
 * tooltip ("Line (L)", or just "Text" for a tool with no key), a divider
 * contributes "|". Reading the tooltip rather than a data attribute keeps this
 * honest about what the user actually sees on hover.
 */
async function paletteStrip(page: import("@playwright/test").Page): Promise<string[]> {
  return page.evaluate(() => {
    const host = document.querySelector("#toolpalette");
    if (!host) throw new Error("#toolpalette is not in the DOM");
    return [...host.children].map((el) =>
      el.classList.contains("tool-sep") ? "|" : (el.getAttribute("data-tip") ?? "??"),
    );
  });
}

test("the palette renders every tool, in registration order, with its group dividers", async ({
  page,
}) => {
  await page.goto(APP_URL);
  await waitForApp(page);

  // One button per slot. A flyout shows its default; the rest are one click (or
  // a long press) away on its corner mark, so Ellipse, Arc, Polyline and the
  // others are not in the strip until opened. Each group is still bounded by a
  // divider, and a slot sits where its first member is registered.
  expect(await paletteStrip(page)).toEqual([
    "Design Tree (Ctrl+B)",
    "Select (V)",
    "|",
    "Line (L)",
    "Rectangle (R)",
    "Circle (C)",
    "Point (G)",
    "Text",
    "|",
    "Dimension (D)",
    "|",
    "Offset (O)",
    "Fillet (F)",
    "Trim (T)",
    "Mirror (M)",
    "Finger Joint",
  ]);
});
