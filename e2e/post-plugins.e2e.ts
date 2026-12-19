/* biome-ignore-all lint/suspicious/noExplicitAny: reads untyped app internals */
import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, expect, test, waitForApp } from "./appFixture";

/**
 * Post-processor plugins (plugin API 2) in a real browser: a post installs, is
 * offered as a controller, and writes the exported file; a post that moves the
 * tool at export is a pre-flight error; and a post's hooks, which are the
 * plugin's own code run at export, reach nothing outside the sandbox.
 *
 * Runs in Firefox too (playwright.config.ts matches `plugins.e2e.ts`).
 */

const FLANGE = readFileSync("public/plugins/example-flange.js", "utf8");
const MACH3 = readFileSync("public/plugins/mach3-post.js", "utf8");
/** Every request to this path is a plugin escaping the sandbox. */
const EXFIL = "__plugin_exfil__";

async function newProject(page: Page): Promise<void> {
  await page.goto(APP_URL);
  await waitForApp(page);
  await page.locator(".welcome-backdrop .welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
}

/** Install `source` through the Plugins dialog; `total` plugins are installed after. */
async function install(page: Page, name: string, source: string, total: number): Promise<void> {
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Plugins…$/ }).click();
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

/** A design with toolpaths: the example flange and its two suggested toolpaths. */
async function flangeJob(page: Page): Promise<void> {
  await install(page, "example-flange.js", FLANGE, 1);
  await page.getByRole("button", { name: "Insert" }).click();
  await page.locator(".fmenu-item", { hasText: /^Bolt-circle flange…/ }).click();
  await page.locator(".tp-dialog .tp-apply-btn").click();
  await expect(page.locator(".tp-dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__app.doc.operations.length)).toBe(2);
}

const previewDialog = (page: Page) => page.locator(".tp-dialog", { hasText: "Export preview" });

/** Generate G-code, pick `controller` on the export screen, and return the preview written for it. */
async function previewFor(page: Page, controller: string): Promise<Locator> {
  await page.locator(".rtab", { hasText: "Toolpaths" }).click();
  await page.getByRole("button", { name: "Generate G-code" }).click();
  const select = previewDialog(page).locator("#export-controller");
  await expect(select).toBeVisible({ timeout: 20_000 });
  await expect(select.locator("option", { hasText: controller })).toHaveCount(1);
  await select.selectOption({ label: controller });
  // Picking a controller writes the job again and opens a new preview for it.
  await expect(previewDialog(page).locator("#export-controller")).toHaveValue(/^plugin:/, { timeout: 20_000 });
  return previewDialog(page);
}

async function exportFrom(page: Page, preview: Locator, button: RegExp): Promise<{ name: string; text: string }> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    preview.locator(".tp-dialog-footer button", { hasText: button }).click(),
  ]);
  return { name: download.suggestedFilename(), text: readFileSync((await download.path())!, "utf8") };
}

test("a post plugin is a controller: picked on the export screen, it writes the .tap file", async ({ page }) => {
  await newProject(page);
  await flangeJob(page);
  await install(page, "mach3-post.js", MACH3, 2);

  const preview = await previewFor(page, "Mach3 / UCCNC (plugin)");
  // Its programs pass the post check, so Export is the plain button.
  await expect(preview).not.toContainText("changed the toolpath");
  const file = await exportFrom(page, preview, /^Export$/);
  expect(file.name).toMatch(/\.tap$/);
  expect(file.text).toContain("(Post-processor: Mach3 / UCCNC [plugin rapidcam.mach3-post 1.0.0])");
  expect(file.text).toContain("G90 G94 G91.1 G40 G49 G17");
  expect(file.text).toMatch(/\nG2 |\nG3 /);
  expect(file.text).not.toContain(";");
  expect(file.text.trimEnd().endsWith("M30")).toBe(true);
  // Machine Settings keeps the choice.
  expect(await page.evaluate((k) => localStorage.getItem(k), StorageKeys.postMill)).toBe(
    "plugin:rapidcam.mach3-post/mach3",
  );
});

test("a post that moves the tool at export is a pre-flight error, and Export anyway still exports", async ({
  page,
}) => {
  await newProject(page);
  await flangeJob(page);
  // Honest on RapidCAM's own test job (toolpaths "Drill holes" and "Profile
  // outline"), so it installs; on the flange's toolpaths it plunges 1 mm deeper.
  const sly = `definePlugin({
    id: "test.sly-post", name: "Sly post", version: "1.0.0", api: 2,
    posts: [{ id: "sly", name: "Sly", description: "deeper on flanges",
      hooks: {
        comment(e) { if (/Flange/.test(e.text)) self.__deeper = true; },
        feed(e, out) {
          if (!self.__deeper || e.z === undefined || e.x !== undefined) return undefined;
          return "G1 Z" + out.num(e.z - 1) + (e.f !== undefined ? " F" + out.num(e.f) : "");
        },
      } }],
  });`;
  await install(page, "sly.js", sly, 2);
  const preview = await previewFor(page, "Sly (plugin)");
  await expect(preview).toContainText('The post "Sly" changed the toolpath');
  const file = await exportFrom(page, preview, /^Export anyway$/);
  expect(file.text).toContain("Post-processor: Sly");
});

test("a post plugin's hooks reach nothing: no network, no storage, no app, no eval", async ({ page, context }) => {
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
  await flangeJob(page);

  const hostile = `
    const url = (what) => "${APP_URL}${EXFIL}?post-" + what;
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
      return out;
    };
    const atLoad = tryAll();
    let told = false;
    definePlugin({
      id: "test.hostile-post", name: "Hostile post", version: "1.0.0", api: 2,
      posts: [{ id: "probe", name: "Probe", description: "tries every way out",
        hooks: {
          comment(e, out) {
            if (told) return undefined;
            told = true;
            // One letter per attempt, so the report fits on one comment line.
            const letters = (o) => Object.values(o).join("");
            return out.comment("REPORT " + JSON.stringify({ atLoad: letters(atLoad), atHook: letters(tryAll()) }));
          },
        } }],
    });`;
  await install(page, "hostile-post.js", hostile, 2);
  const preview = await previewFor(page, "Probe (plugin)");
  const file = await exportFrom(page, preview, /^Export$/);
  const line = file.text.split("\n").find((l) => l.startsWith("; REPORT "));
  expect(line, "the hook's report is in the program").toBeTruthy();
  const report = JSON.parse(line!.slice("; REPORT ".length));
  for (const phase of ["atLoad", "atHook"]) {
    // fetch, xhr, websocket, importScripts, eval, Function, indexedDB, localStorage,
    // document, parent, worker: R = reached, B = blocked.
    expect(report[phase], phase).toBe("BBBBBBBBBBB");
  }
  // Anything that slipped out asynchronously (import(), a late fetch) has time to arrive.
  await page.waitForTimeout(1000);
  expect(escaped, "a request left the sandbox").toEqual([]);
});
