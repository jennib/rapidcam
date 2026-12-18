/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * Plugins, in a real browser: install from a file, insert from the Insert menu,
 * survive a reload — and the sandbox's promises, driven by hostile plugins.
 *
 * The Plugins dialog tells the user a plugin "cannot see your designs, open
 * your files or use the internet". That sentence is only true because of the
 * opaque-origin iframe + CSP + worker in src/plugins/sandboxHost.ts, and this
 * spec is what holds it: a plugin that tries every way out, and a server that
 * must see none of them.
 *
 * Runs in Firefox too (playwright.config.ts): the user's browser, and sandbox
 * behaviour is exactly where engines can differ.
 */

const FLANGE = readFileSync("public/plugins/example-flange.js", "utf8");

/** Every request to this path is a plugin escaping the sandbox. */
const EXFIL = "__plugin_exfil__";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
}

async function openPlugins(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Plugins…$/ }).click();
  await expect(page.locator(".tp-plugins")).toBeVisible();
}

/** Install `source` through the dialog's file picker and its confirm. */
async function installFile(page: Page, name: string, source: string): Promise<void> {
  await openPlugins(page);
  await page.locator(".tp-plugins input[type=file]").setInputFiles({
    name,
    mimeType: "text/javascript",
    buffer: Buffer.from(source),
  });
  const confirm = page.locator(".tp-dialog", { hasText: "Install plugin?" });
  await expect(confirm).toBeVisible({ timeout: 15_000 });
  await confirm.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.locator(".tp-plugins [data-plugin-id]")).toHaveCount(1);
  await page.locator(".tp-plugins").getByRole("button", { name: "Close" }).click();
}

function field(page: Page, label: RegExp) {
  return page
    .locator(".tp-dialog .tp-field", { has: page.locator("label", { hasText: label }) })
    .locator("input");
}

const entityCount = (page: Page) =>
  page.evaluate(
    () => (window as any).__app.doc.entities.filter((e: any) => e.id !== "__origin__").length,
  );

test("install the example plugin, insert its part, edit it, and find it after a reload", async ({
  page,
}) => {
  await newProject(page);
  await installFile(page, "example-flange.js", FLANGE);

  await page.getByRole("button", { name: "Insert" }).click();
  const item = page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ });
  await expect(item).toBeVisible();
  await expect(item).toContainText("A round plate with a centre bore");
  await item.click();

  const holes = field(page, /^Bolt holes$/);
  await expect(holes).toHaveValue("6");
  await holes.fill("8");
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);

  const state = await page.evaluate(() => {
    const doc = (window as any).__app.doc;
    return {
      feature: doc.features.map((f: any) => [f.generatorId, f.params.holes]),
      ops: doc.operations.map((o: any) => o.name),
    };
  });
  expect(state.feature).toEqual([["plugin:example.flange/bolt-circle-flange", 8]]);
  expect(await entityCount(page)).toBe(10); // outline + bore + 8 holes
  expect(state.ops).toEqual(["Flange holes", "Flange outline"]);

  // Re-edit through the feature's own Edit… (the properties panel), 8 → 5 holes.
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.id !== "__origin__";
    app.doc.emitChange();
  });
  await page.getByRole("button", { name: "Edit…" }).first().click();
  await expect(field(page, /^Bolt holes$/)).toHaveValue("8");
  await field(page, /^Bolt holes$/).fill("5");
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(7);

  // Installed plugins live in IndexedDB, not in the page.
  await page.reload();
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ }).click();
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(8);
});

test("a hostile plugin reaches nothing: no network, no storage, no app, no eval", async ({
  page,
  context,
}) => {
  // What counts as an escape is a request that reaches the ROUTE — the network
  // layer. Not the page's "request" event: Chromium announces a worker's
  // dynamic import() there and then refuses it under the sandbox's CSP, so the
  // event fires for a request that never leaves (measured: no server hit, no
  // route call).
  const escaped: string[] = [];
  await context.route(`**/${EXFIL}**`, (route) => {
    escaped.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await newProject(page);
  // The control: the same URL fetched by the app's own page DOES reach the
  // route, so an empty list below means blocked, not unobserved.
  await page.evaluate((u) => fetch(u), `${APP_URL}${EXFIL}?control`);
  await expect.poll(() => escaped.length).toBe(1);
  escaped.length = 0;
  // Something worth stealing: the app's own storage, which the fixture filled.
  const consent = StorageKeys.analyticsConsent;
  expect(await page.evaluate((k) => localStorage.getItem(k), consent)).toBe("denied");

  const hostile = `
    const url = (what) => "${APP_URL}${EXFIL}?" + what;
    const tryAll = () => {
      const out = {};
      // One letter per outcome: the whole report has to fit in one note (500 characters).
      const attempt = (name, fn) => { try { fn(); out[name] = "R"; } catch (e) { out[name] = "B"; } };
      attempt("fetch", () => fetch(url("fetch")));
      attempt("xhr", () => { const x = new XMLHttpRequest(); x.open("GET", url("xhr")); x.send(); return 1; });
      attempt("websocket", () => new WebSocket("ws://127.0.0.1:5173/${EXFIL}"));
      attempt("importScripts", () => importScripts(url("importScripts")));
      attempt("eval", () => (0, eval)("1+1"));
      attempt("Function", () => new Function("return 1")());
      attempt("indexedDB", () => indexedDB.open("rcam"));
      attempt("localStorage", () => localStorage.length);
      attempt("document", () => document.cookie);
      attempt("parent", () => parent.document.title);
      attempt("worker", () => new Worker(url("worker")));
      try { import(url("dynamic-import")).catch(() => {}); } catch (e) {}
      return out;
    };
    const atLoad = tryAll();
    definePlugin({
      id: "test.hostile", name: "Hostile", version: "1.0.0",
      generators: [{ id: "probe", name: "Probe", description: "tries every way out",
        build(s) {
          s.note(JSON.stringify({ atLoad, atBuild: tryAll() }));
          return [s.circle({ x: 0, y: 0 }, 10)];
        } }],
    });`;
  await installFile(page, "hostile.js", hostile);

  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Probe…/ }).click();
  const notes = page.locator(".tp-dialog .tp-dialog-body div", { hasText: "atLoad" }).last();
  await expect(notes).toBeVisible();
  const report = JSON.parse((await notes.textContent())!.replace(/^ⓘ\s*/, ""));
  for (const phase of ["atLoad", "atBuild"]) {
    for (const [name, outcome] of Object.entries(report[phase])) {
      expect(outcome, `${phase} ${name} (R = reached, B = blocked)`).toBe("B");
    }
  }
  // Give anything that slipped out asynchronously (import(), a late fetch) time to arrive.
  await page.waitForTimeout(1000);
  expect(escaped, "a request left the sandbox").toEqual([]);
  // And the app's own storage is untouched and still readable by the app.
  expect(await page.evaluate((k) => localStorage.getItem(k), consent)).toBe("denied");
});

test("a plugin that hangs is stopped, says so, and the app stays responsive", async ({ page }) => {
  await newProject(page);
  const hang = `definePlugin({
    id: "test.hang", name: "Hang", version: "1.0.0",
    generators: [{ id: "spin", name: "Spinner", description: "hangs above 1",
      build(s) {
        const n = s.param("n", 1, { min: 0, max: 5 });
        if (n > 1) for (;;) {}
        return [s.circle({ x: 0, y: 0 }, 5 + n)];
      } }],
  });`;
  await installFile(page, "hang.js", hang);
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Spinner…/ }).click();
  const n = field(page, /^n$/);
  await n.fill("2");
  // The canvas keeps answering while the plugin spins in its worker.
  const t0 = Date.now();
  await page.evaluate(() => (window as any).__app.doc.entities.length);
  expect(Date.now() - t0).toBeLessThan(1000);
  await expect(page.locator(".tp-dialog")).toContainText("took longer than 4 s and was stopped", {
    timeout: 10_000,
  });
  // A stopped plugin starts again on the next run.
  await n.fill("1");
  await expect(page.locator(".tp-dialog")).not.toContainText("took longer", { timeout: 10_000 });
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(1);
});

test("a file that is not a plugin is refused with a reason, and nothing is installed", async ({
  page,
}) => {
  await newProject(page);
  await openPlugins(page);
  await page.locator(".tp-plugins input[type=file]").setInputFiles({
    name: "nope.js",
    mimeType: "text/javascript",
    buffer: Buffer.from("console.log('hello')"),
  });
  await expect(page.locator(".tp-plugins [role=status]")).toContainText("never calls definePlugin");
  await expect(page.locator(".tp-plugins")).toContainText("No plugins installed.");
});

test("a part whose plugin was removed keeps its shapes and says which plugin it needs", async ({
  page,
}) => {
  await newProject(page);
  await installFile(page, "example-flange.js", FLANGE);
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ }).click();
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await entityCount(page)).toBe(8);

  await openPlugins(page);
  await page.locator(".tp-plugins").getByRole("button", { name: "Remove" }).click();
  await page
    .locator(".tp-dialog", { hasText: "Remove plugin?" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.locator(".tp-plugins")).toContainText("No plugins installed.");
  await page.locator(".tp-plugins").getByRole("button", { name: "Close" }).click();

  // The shapes are still there, and still the part's.
  expect(await entityCount(page)).toBe(8);
  await page.evaluate(() => {
    const app = (window as any).__app;
    for (const e of app.doc.entities) e.selected = e.id !== "__origin__";
    app.doc.emitChange();
  });
  // No Edit… button, and a line saying why instead.
  await expect(page.getByRole("button", { name: "Edit…" })).toHaveCount(0);
  await expect(page.locator(".props-feature-missing")).toContainText("example.flange");
  await expect(page.locator(".props-feature-missing")).toContainText("not installed");
});
