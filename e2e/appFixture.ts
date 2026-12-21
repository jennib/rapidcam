/**
 * Shared setup for the specs that drive the real app (as opposed to the WebGL
 * harness pages under fixtures/).
 *
 * It turns analytics OFF before the app boots. Analytics is on by default (there
 * is no banner), and a test run must not send events to PostHog when a key is
 * configured. It also pre-agrees the safety notice, so exports are not stopped by
 * it, and answers the first export's machine question (controller and tool changer).
 */
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { buildOpenUrl } from "../cli/open";
import { DISCLAIMER_VERSION } from "../src/core/disclaimer";
import { StorageKeys } from "../src/core/storageKeys";
import { ORIGIN_ENTITY_ID } from "../src/model/document";

export { expect };

/** Where the Playwright-managed Vite dev server listens (see playwright.config.ts). */
export const APP_URL = "http://127.0.0.1:5173/";

/**
 * Agree to the current safety notice before the app boots, as a person who has used it
 * before would have. Without this the notice (ui/disclaimerDialog.ts) comes up over the
 * first export or send in any spec that makes one. Only a spec that tests the notice
 * itself (e2e/disclaimer-gate.e2e.ts) should skip it.
 */
export async function acceptDisclaimer(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, version }) => {
      // Init scripts run in every frame, the plugin sandbox's opaque-origin iframe
      // too, where reading localStorage throws. Only the app's own page needs these.
      if (window !== window.top) return;
      localStorage.setItem(key, version);
    },
    { key: StorageKeys.disclaimerAccepted, version: DISCLAIMER_VERSION },
  );
}

/** `test`, with analytics off and the safety notice agreed. Use this for app-driving specs. */
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript((key) => {
      if (window === window.top) localStorage.setItem(key, "denied"); // see acceptDisclaimer
    }, StorageKeys.analyticsConsent);
    await acceptDisclaimer(page);
    // Machine Settings answered, as a person who has set the app up would have. Unset,
    // the export screen adds a note that the program's tool change is only an
    // assumption (see e2e/tool-changer-note.e2e.ts, which removes this on purpose);
    // every other spec is about something else and should not see it. "1" is the
    // value the default already behaves as, so no program changes.
    await page.addInitScript((key) => {
      if (window === window.top) localStorage.setItem(key, "1");
    }, StorageKeys.hasToolChanger);
    // The first export's machine question answered too (ui/machineSetupDialog.ts), with
    // the controllers the app would use anyway, so no program changes. Only
    // e2e/machine-setup.e2e.ts is about the question, and it removes these.
    await page.addInitScript(
      ({ mill, laser }) => {
        if (window !== window.top) return;
        localStorage.setItem(mill, "grbl");
        localStorage.setItem(laser, "grbl-dynamic");
      },
      { mill: StorageKeys.postMill, laser: StorageKeys.postLaser },
    );
    await use(page);
  },
});

/**
 * Resolve once main.ts has published its dev hook, i.e. the app is fully wired.
 *
 * The timeout is EXPLICIT because the default is not a decision. `expect.poll`
 * falls back to `expect.timeout`, which is 5s when the config sets none — and
 * this waits for a Vite dev server to compile and boot a WebGL CAM app, with
 * two workers and one shared server, which is not a 5s job on a loaded box.
 *
 * A poll ceiling is not a delay: this returns the moment `__app` appears, so
 * raising it costs a passing run nothing and only changes how long a genuine
 * failure to boot takes to report. That is why it is not the thing the repo
 * warns about — the 30s TEST timeout is still what catches a hang, and it has
 * not moved. Lifting this off its accidental default matters most on the
 * reload path, where the navigation now resolves at `domcontentloaded` and this
 * poll is the only thing left waiting for the app.
 */
/**
 * Hover File ▸ Import or File ▸ Export so its flyout is open. The flyout's rows
 * exist only while their row is hovered, so a spec that clicks one must hover the
 * row first. Call with the File menu already open.
 */
export async function hoverFileSubmenu(page: Page, label: "Import" | "Export"): Promise<void> {
  await page.locator(".fmenu-item:visible", { hasText: new RegExp(`^${label}`) }).hover();
}

export async function waitForApp(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => "__app" in window && Boolean((window as { __app?: unknown }).__app)),
      {
        message: "app never published window.__app — it threw during boot, or this is a prod build",
        timeout: 15_000,
      },
    )
    .toBe(true);
}

/**
 * Open a serialized .rcam document through the share-URL path and wait until
 * its geometry has landed.
 *
 * The readiness check ignores the implicit WCS origin point that CADDocument
 * keeps at `entities[0]`, so it means "the design loaded" rather than "the
 * document has some entities" — which is true even of an empty one.
 */
/**
 * A toolpath-dialog field row on the FINISHING/shared side — i.e. every row that
 * is not part of the Roughing stage.
 *
 * A 3-D Relief job puts two tools in one dialog, so "Tool Type", "Diameter",
 * "Stepdown" and "Stepover" each label two rows. The roughing rows are built even
 * while the stage is hidden, so a bare `.tp-field` filter is ambiguous in EVERY
 * document, relief or not — which is how a relief change broke `cam-units` and
 * `cam-parametric-fields`. `cam-units` had already papered over one case with
 * `.first()`, which reads as "whichever comes first" rather than "the one the
 * user means".
 *
 * Say which stage instead. `[data-stage="rough"]` is set in `reliefRoughSection`;
 * a spec that wants a roughing row asks for it by that attribute directly.
 *
 * `:visible` carries the other half, and it is not belt-and-braces: the LASER
 * section builds a second "Feed (…/min)" row that sits hidden in every mill
 * document, so that label was already ambiguous long before relief added a second
 * tool. `cam-units` pinned it with `.first()`, which happened to be right and says
 * nothing about why. Between them the two clauses state the actual predicate —
 * *the row the user is looking at* — rather than a DOM position.
 */
export const FINISH_FIELD = '.tp-field:visible:not([data-stage="rough"] *)';

/**
 * Put the toolpath dialog into its long form: every section's advanced rows
 * shown, and the Tool section expanded.
 *
 * The dialog opens in a SHORT form — rows marked `data-adv` sit behind their
 * own section's "Show N more" link, and the seven tool rows behind the collapsed
 * Tool section, which is why nine of the ten op types no longer scroll. Both
 * hide real, working fields, and `FINISH_FIELD` matches only `:visible` rows, so
 * a spec that asserts on Start depth, Feed or Diameter finds nothing at all and
 * fails with a timeout that says nothing about why.
 *
 * Call this in any spec that drives a field the short form hides. It is
 * deliberately NOT folded into the dialog-opening helper: a spec that works on
 * the fields the short form shows should keep exercising the short form, since
 * that is what a user meets.
 *
 * Each link's state is sticky in localStorage, so this reads the label before
 * clicking rather than toggling blind — a second call in the same browser
 * context would otherwise close what the first opened. A link is only present
 * when the current op type HAS advanced rows, so finding none is a valid state,
 * not a failure.
 */
export async function revealAllToolpathFields(dialog: Locator): Promise<void> {
  // `dispatchEvent`, not `click`, throughout this helper.
  //
  // Some specs drive the app entirely from `page.evaluate` and never dismiss the
  // welcome overlay — a `<dialog open>` in the TOP LAYER, which intercepts every
  // real pointer event no matter what is underneath it. Those specs sweep the
  // toolpath dialog's layout perfectly happily (layout is computed regardless of
  // stacking) but cannot receive a hit-tested click.
  //
  // Nothing is lost by bypassing the hit test here: this helper exists to put
  // the dialog into its long form, and whether a control can actually be
  // reached is `unreachable-controls.e2e.ts`'s own subject, asserted by its
  // layout sweep rather than by this.
  // `[data-disclosure]`, not `.tp-disclosure`: the geometry section's "Show all
  // N shapes in the drawing" link borrows the same class for its styling, and it
  // discloses a different axis entirely — the whole document, not this section's
  // advanced rows. Only the per-section links carry the attribute.
  const links = dialog.locator("[data-disclosure]:visible");
  for (let i = 0; i < (await links.count()); i++) {
    const link = links.nth(i);
    if (/more/.test((await link.textContent()) ?? "")) await link.dispatchEvent("click");
  }
  // Expand EVERY collapsed tool section, not just the first. A 3-D Relief
  // dialog carries two — the finish tool and the Roughing Tool — and they
  // collapse independently, so a single click leaves half the tool fields
  // hidden while the assertion that they are gone matches the other section's
  // summary and never passes.
  //
  // Each summary is present exactly when its section is collapsed, so it is
  // both the thing to click past and the signal that the click worked. Bounded
  // rather than `while`, so a summary that refuses to go fails as an assertion
  // instead of hanging the spec.
  // Indexed over a fixed set, NOT chained off `.first()`. Playwright locators
  // are lazy: `visibleSummaries.first().locator("..")` re-resolves AFTER the
  // click that hid the first one, so it then points at the OTHER tool section
  // and the assertion waits forever on a summary nothing collapsed. The set of
  // sections does not change when one expands, so nth(i) is stable.
  // `:has(> …)`, a DIRECT child. A 3-D Relief nests its Roughing Tool section
  // inside the Roughing section, so a descendant `:has()` matches the outer
  // Roughing section too — and clicking THAT title collapses nothing, because
  // only a tool section has a collapse handler. The click then succeeds, the
  // summary stays visible, and the failure points at the wrong element.
  const toolSections = dialog.locator(".tp-dialog-section:has(> [data-testid='tool-summary'])");
  const count = await toolSections.count();
  for (let i = 0; i < count; i++) {
    const section = toolSections.nth(i);
    const summary = section.locator("[data-testid='tool-summary']");
    if (!(await summary.isVisible())) continue;
    await section.locator(".tp-dialog-section-title").first().dispatchEvent("click");
    await expect(summary).toBeHidden();
  }
}

/**
 * Open the 3-D preview and wait for it to have actually rendered once.
 *
 * `#webgl-host` un-hides on the click, which is why two specs used it as the
 * gate — but nothing the preview *shows* exists yet at that moment. The stock
 * and the silent-toolpath notice are written at the end of `update3DPreview`,
 * after an AWAITED worker rasterisation, and the call into it is debounced
 * before that. So the host being visible says only that the panel opened.
 *
 * Under one worker the rasterisation beat the next assertion and both specs
 * passed for months. With a second spec running beside them it does not, and
 * the failure reads `expect(.webgl-silent-notice).toBeVisible()` — a notice
 * that looks broken when the truth is that nothing has been computed yet.
 *
 * The gate is the pass itself, in two halves that cannot be observed apart:
 * `previewGen` ticks at the TOP of a pass (so the debounce has fired), and the
 * busy stack drains at the END of one. Both are existing state — this adds no
 * test-only seam to the app.
 *
 * The ceiling is explicit because the default is not a decision: this is a
 * WebGL app rasterising stock in a worker under two Playwright workers, which
 * is not a 5s job on a loaded box. It returns the moment the pass lands, so a
 * passing run pays nothing for the headroom; it only changes how long a preview
 * that genuinely never renders takes to report — and it reports that, rather
 * than blaming whatever the test looked at next.
 */
export async function openPreview3D(page: Page): Promise<void> {
  await page.locator("#floating-3d-btn").click();
  await expect(page.locator("#webgl-host")).not.toHaveClass(/hidden/);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const app = (window as unknown as { __app?: { previewGen?: number } }).__app;
          const started = (app?.previewGen ?? 0) > 0;
          const busy = document.querySelector(".app-busy") as HTMLElement | null;
          const idle = !busy || busy.style.display === "none";
          return started && idle;
        }),
      {
        message: "the 3-D preview never completed a rasterisation pass",
        timeout: 30_000,
      },
    )
    .toBe(true);
}

/**
 * A tool library with no end mill, so a new toolpath starts on the built-in ⌀6 mm
 * cutter in millimetres, as every new toolpath did before they started on a
 * library tool. For specs whose numbers were worked out against that cutter;
 * `test/support/library.ts` is the unit-test twin.
 *
 * Writes storage only, after the app is up: the toolpath dialog reads the
 * library each time it opens. An empty saved library with the end mills marked
 * deleted loads as every other built-in and no end mill (`loadLibrary`).
 */
export async function libraryWithoutEndMills(page: Page): Promise<void> {
  await page.evaluate(
    ({ lib, removed }) => {
      localStorage.setItem(lib, "[]");
      localStorage.setItem(
        removed,
        JSON.stringify(["builtin-em-3175", "builtin-em-635", "builtin-em-3", "builtin-em-6"]),
      );
    },
    { lib: StorageKeys.toolLibrary, removed: StorageKeys.toolLibraryRemovedBuiltins },
  );
}

export async function openDoc(page: Page, rcamText: string): Promise<void> {
  await page.goto(await buildOpenUrl(rcamText, APP_URL));
  await waitForApp(page);
  await expect
    .poll(
      () =>
        page.evaluate((originId) => {
          const doc = (
            window as unknown as { __app?: { project?: { doc?: { entities?: { id: string }[] } } } }
          ).__app?.project?.doc;
          return doc?.entities?.filter((e) => e.id !== originId).length ?? 0;
        }, ORIGIN_ENTITY_ID),
      { message: "the design never loaded from the share URL (0 entities beyond the WCS origin)" },
    )
    .toBeGreaterThan(0);
}
