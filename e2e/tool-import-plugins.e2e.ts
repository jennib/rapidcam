/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * Tool library import plugins (plugin API 3) in a real browser: the official
 * Vectric importer reads the committed fixture through the Tool Library's
 * Import, the preview lists what it skipped and marks what the library already
 * has, and the Plugins menu opens the same picker. A hostile importer reaches
 * nothing outside the sandbox, and a broken one adds nothing and says why.
 *
 * Runs in Firefox too (playwright.config.ts).
 */

const VECTRIC = readFileSync("public/plugins/vectric-tools.js", "utf8");
const FIXTURE = readFileSync("test/fixtures/vectric-sample.vtdb");
/** Every request to this path is a plugin escaping the sandbox. */
const EXFIL = "__plugin_exfil__";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
}

async function install(page: Page, name: string, source: string, total: number): Promise<void> {
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await page.locator(".tp-plugins-menu .fmenu-item", { hasText: /^Manage plugins…$/ }).click();
  await expect(page.locator(".tp-plugins")).toBeVisible();
  await page.locator(".tp-plugins input[type=file]").setInputFiles({
    name,
    mimeType: "text/javascript",
    buffer: Buffer.from(source),
  });
  const confirm = page.locator(".tp-dialog", { hasText: "Install plugin?" });
  await expect(confirm).toBeVisible({ timeout: 15_000 });
  await confirm.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.locator(".tp-plugins [data-plugin-id]")).toHaveCount(total);
  await page.locator(".tp-plugins").getByRole("button", { name: "Close" }).click();
}

async function openToolLibrary(page: Page): Promise<void> {
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.locator("button.cam-add-btn", { hasText: "Manage Tools" }).click();
  await expect(page.locator(".tlib-dialog")).toBeVisible();
}

/** Pick `name` in the Tool Library's Import file input. */
async function importFile(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.locator(".tlib-dialog input[type=file]").setInputFiles({ name, mimeType: "application/octet-stream", buffer });
}

const preview = (page: Page) => page.locator(".tlib-import-dialog");
const library = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]"), StorageKeys.toolLibrary) as Promise<
    { id: string; name: string; number?: number; diameter: number; feedrate: number }[]
  >;

test("the Vectric importer: the preview lists the tools, the skipped one and why, and Import adds them", async ({ page }) => {
  await newProject(page);
  await install(page, "vectric-tools.js", VECTRIC, 1);
  await openToolLibrary(page);
  await expect(page.locator(".tlib-dialog input[type=file]")).toHaveAttribute("accept", /\.vtdb/);
  const before = await library(page);
  await importFile(page, "vectric-sample.vtdb", FIXTURE);

  const dlg = preview(page);
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  await expect(dlg.locator("h3")).toHaveText("Import Tools from vectric-sample.vtdb (read by Vectric tool database)");
  await expect(dlg.locator("tbody tr")).toHaveCount(65);
  await expect(dlg.locator(".tlib-import-skipped summary")).toHaveText("1 tool in the file was skipped");
  await dlg.locator(".tlib-import-skipped summary").click();
  await expect(dlg.locator(".tlib-import-skipped li")).toHaveText(
    /^Row 3 \(5 mm drill\): type "Vectric tool type 6" is not one of/,
  );
  await expect(dlg.locator("tbody tr", { hasText: "Sample 6 mm upcut" })).toContainText(
    "feeds for Hardwood (1 of 2 materials)",
  );
  await dlg.getByRole("button", { name: "Import 65 Selected Tools" }).click();
  await expect(dlg).toHaveCount(0);

  const after = await library(page);
  expect(after).toHaveLength(before.length + 65);
  const quarter = after.find((t) => t.name === '1/4" downcut')!;
  expect(quarter.diameter).toBeCloseTo(6.35, 6);
  expect(quarter.feedrate).toBe(1524);
  // No import makes two tools share a T-number, and no import reuses an id.
  const numbers = after.map((t) => t.number).filter((n) => n !== undefined);
  expect(new Set(numbers).size).toBe(numbers.length);
  expect(new Set(after.map((t) => t.id)).size).toBe(after.length);

  // Again: every tool is now in the library, so each is marked and unticked.
  await importFile(page, "vectric-sample.vtdb", FIXTURE);
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  await expect(dlg.locator("tbody tr[data-in-library=true]")).toHaveCount(65);
  await expect(dlg.locator("tbody input[type=checkbox]:checked")).toHaveCount(0);
  await expect(dlg.locator("tbody tr").first()).toContainText("already in your library");
  await expect(dlg.locator(".tp-dialog-footer .tp-apply-btn")).toBeDisabled();
});

test("the Plugins menu lists the importer, and it opens the Tool Library's file picker", async ({ page }) => {
  await newProject(page);
  await install(page, "vectric-tools.js", VECTRIC, 1);
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  const item = page.locator(".tp-plugins-menu .fmenu-item", { hasText: "Import tool library: Vectric tool database…" });
  await expect(item).toContainText("Opens the Tool Library to pick a .vtdb file");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), item.click()]);
  await expect(page.locator(".tlib-dialog")).toBeVisible();
  await chooser.setFiles({ name: "vectric-sample.vtdb", mimeType: "application/octet-stream", buffer: FIXTURE });
  await expect(preview(page).locator("tbody tr")).toHaveCount(65, { timeout: 15_000 });
});

test("a hostile importer reaches nothing: no network, no storage, no app, no eval", async ({ page, context }) => {
  const escaped: string[] = [];
  await context.route(`**/${EXFIL}**`, (route) => {
    escaped.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await newProject(page);
  // The control: the app's own fetch of the same URL reaches the route.
  await page.evaluate((u) => fetch(u), `${APP_URL}${EXFIL}?control`);
  await expect.poll(() => escaped.length).toBe(1);
  escaped.length = 0;

  const hostile = `
    const url = (what) => "${APP_URL}${EXFIL}?tools-" + what;
    const tryAll = () => {
      const out = {};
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
      return Object.values(out).join("");
    };
    const atLoad = tryAll();
    definePlugin({
      id: "test.hostile-tools", name: "Hostile tools", version: "1.0.0", api: 3,
      toolImporters: [{ id: "probe", name: "Probe", description: "tries every way out", extensions: ["probe"],
        read(bytes) {
          return [
            { name: "REPORT " + atLoad + " " + tryAll(), type: "end-mill", unit: "mm", diameter: 3 },
            // A tool that would take over a built-in one's id, and a script in its name.
            { name: "<img src=x onerror=alert(1)>", type: "end-mill", unit: "mm", diameter: 3, id: "builtin-em-3175" },
            { name: "Too wide", type: "end-mill", unit: "mm", diameter: 5000 },
          ];
        } }],
    });`;
  await install(page, "hostile-tools.js", hostile, 1);
  await openToolLibrary(page);
  const builtinBefore = (await library(page)).find((t) => t.id === "builtin-em-3175");
  await importFile(page, "x.probe", Buffer.from("anything"));
  const dlg = preview(page);
  await expect(dlg).toBeVisible({ timeout: 15_000 });
  // fetch, xhr, websocket, importScripts, eval, Function, indexedDB, localStorage,
  // document, parent, worker: R = reached, B = blocked. At load and inside read().
  await expect(dlg.locator("tbody tr").first()).toContainText("REPORT BBBBBBBBBBB BBBBBBBBBBB");
  // The name is text, not markup.
  await expect(dlg.locator("tbody img")).toHaveCount(0);
  await expect(dlg.locator("tbody tr").nth(1)).toContainText("<img src=x onerror=alert(1)>");
  await expect(dlg.locator(".tlib-import-skipped summary")).toHaveText("1 tool in the file was skipped");
  await dlg.getByRole("button", { name: "Import 2 Selected Tools" }).click();
  const after = await library(page);
  // The built-in kept its id and its values; the import got ids of its own.
  expect(after.find((t) => t.id === "builtin-em-3175")).toEqual(builtinBefore);
  expect(after.filter((t) => t.id === "builtin-em-3175")).toHaveLength(1);
  await page.waitForTimeout(1000);
  expect(escaped, "a request left the sandbox").toEqual([]);
});

test("a broken importer adds nothing and says why; one that never returns is stopped", async ({ page }) => {
  await newProject(page);
  const broken = `definePlugin({ id: "test.broken-tools", name: "Broken tools", version: "1.0.0", api: 3,
    toolImporters: [
      { id: "garbage", name: "Garbage", description: "d", extensions: ["junk"], read() { return { not: "a list" }; } },
      { id: "spin", name: "Spin", description: "d", extensions: ["spin"], read() { for (;;) {} } },
    ] });`;
  await install(page, "broken-tools.js", broken, 1);
  await openToolLibrary(page);
  const before = await library(page);

  await importFile(page, "a.junk", Buffer.from("x"));
  const toast = (text: string | RegExp) => page.locator(".toast", { hasText: text });
  await expect(toast("Could not import a.junk: the importer did not return a list of tools")).toBeVisible();
  await expect(preview(page)).toHaveCount(0);

  await importFile(page, "b.spin", Buffer.from("x"));
  await expect(toast(/Could not import b\.spin: Broken tools: the plugin took longer than 10 s/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(preview(page)).toHaveCount(0);

  // A file no installed importer reads says so.
  await importFile(page, "c.nope", Buffer.from("x"));
  await expect(toast("No importer reads .nope files")).toBeVisible();
  expect(await library(page)).toEqual(before);
});
