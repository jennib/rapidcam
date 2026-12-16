import { expect, type Page, test } from "@playwright/test";
import { StorageKeys } from "../src/core/storageKeys";
import { APP_URL, acceptDisclaimer, waitForApp } from "./appFixture";

/**
 * Drives the rcam rename's storage migration in a real browser.
 *
 * `test/storageMigration.test.ts` covers the logic, but it hands the migration
 * a fake `Storage` object and a `fake-indexeddb`. Neither proves the thing that
 * actually matters: that the migration is WIRED — that it runs on boot, against
 * the real `localStorage` and the real IndexedDB, early enough to matter. A
 * migration that is correct and never called looks exactly like a user whose
 * settings vanished.
 *
 * Note this uses the plain `test`, not `appFixture`'s. That fixture seeds the
 * NEW consent key before boot, which is precisely the value the migration is
 * supposed to produce — using it here would mask the bug it exists to catch.
 *
 * The shape of each test is: load once (so the origin exists and the app has
 * created its current-generation stores), plant a pre-rename browser state,
 * reload, and assert the user's things came with them.
 */

/** The pre-rename addresses, spelled out — these are what is on real disks. */
const LEGACY = {
  consent: "rapidcam_analytics_consent",
  bed: "rapidcam:machine:bed",
  toolLibrary: "rapidcam-tool-library",
  senderApp: "rapidcam.senderApp",
  recents: "rcam-recents",
} as const;

test("a pre-rename machine profile survives the rename", async ({ page }) => {
  await acceptDisclaimer(page);
  await page.goto(APP_URL);
  await waitForApp(page);

  await page.evaluate((legacy) => {
    localStorage.clear();
    localStorage.setItem(legacy.consent, "denied");
    localStorage.setItem(legacy.bed, "1200x1200");
    localStorage.setItem(legacy.toolLibrary, '[{"id":"t1","diameter":6}]');
    // The dotted prefix only these two ever used.
    localStorage.setItem(legacy.senderApp, "gSender");
    // This one was already `rcam`, just with the wrong separator.
    localStorage.setItem(legacy.recents, "[]");
  }, LEGACY);

  // `domcontentloaded`, not the default `load`: the very next line waits for
  // the app to publish `window.__app`, which is the real readiness gate, and
  // waiting for every subresource first is a stricter condition than this test
  // needs. It is also the one that breaks — the whole suite shares one dev
  // server, and while another worker's page was busy the `load` event lagged
  // past the 30s timeout even though the app itself was up.
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);

  const after = await page.evaluate(
    (keys) => {
      const out: Record<string, string | null> = {};
      for (const [name, key] of Object.entries(keys)) out[name] = localStorage.getItem(key);
      return out;
    },
    StorageKeys as unknown as Record<string, string>,
  );

  expect(after.machineBed).toBe("1200x1200");
  expect(after.toolLibrary).toBe('[{"id":"t1","diameter":6}]');
  expect(after.senderApp).toBe("gSender");
  expect(after.recents).toBe("[]");
  expect(after.analyticsConsent).toBe("denied");
});

/** Open Help → Privacy & Analytics past the start screen and read the analytics box. */
async function analyticsBoxTicked(page: Page): Promise<boolean> {
  const welcome = page.locator(".welcome-backdrop");
  await welcome.locator(".welcome-card", { hasText: "New Project" }).click();
  await page.locator("#npd-backdrop .tp-apply-btn").click();
  await expect(welcome).toHaveCount(0);
  await page.locator("button.btn", { hasText: /^Help$/ }).click();
  await page.locator(".fmenu-item", { hasText: "Privacy & Analytics" }).click();
  const box = page.locator(".about-dialog input[type=checkbox]").first();
  await expect(box).toBeVisible();
  return box.isChecked();
}

/**
 * The privacy property, driven end to end rather than asserted about a string.
 *
 * Analytics is on by default, so a "turned off" that fails to migrate does not
 * read as off: it reads as "no choice", and no choice means ON. A user who turned
 * analytics off before the rename would be tracked again without being asked. So
 * the real test is what the app itself shows them in Help → Privacy & Analytics.
 */
test("a user who turned analytics off before the rename still has it off", async ({ page }) => {
  await acceptDisclaimer(page);
  await page.goto(APP_URL);
  await waitForApp(page);

  await page.evaluate((key) => {
    localStorage.clear();
    localStorage.setItem(key, "denied");
  }, LEGACY.consent);

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);

  expect(await analyticsBoxTicked(page)).toBe(false);
});

/**
 * Positive control for the test above, reading the SAME box: "unticked" passes just as
 * happily if the dialog never read storage at all. With no choice recorded, it is ticked.
 */
test("the control: with no choice recorded, analytics shows as on", async ({ page }) => {
  await acceptDisclaimer(page);
  await page.goto(APP_URL);
  await waitForApp(page);

  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);

  expect(await analyticsBoxTicked(page)).toBe(true);
});

/**
 * The autosave draft is the one thing split across BOTH stores: a
 * `{ name, savedAt }` pointer in localStorage, read synchronously at first
 * paint so the welcome screen can offer "Restore Unsaved Draft" without
 * awaiting a database, and the actual document in IndexedDB. Migrating one
 * without the other is the specific failure that would produce a card offering
 * a draft that then fails to open.
 *
 * So this drives the user's path rather than reading the database directly.
 * `openDb()` is deliberately lazy — nothing opens it during boot — and the copy
 * runs inside it, which means a test that inspected IndexedDB straight after
 * load would be asserting on a database that had not been opened yet and would
 * report a working migration as broken.
 */
test("a pre-rename autosave draft is still offered, and still opens", async ({ page }) => {
  await acceptDisclaimer(page);
  await page.goto(APP_URL);
  await waitForApp(page);

  // Plant a pre-rename browser: pointer in localStorage, payload in the old
  // database, and the new database removed so the next boot is the one that
  // creates it — which is when the copy runs.
  await page.evaluate(async (pointerKey) => {
    localStorage.clear();
    localStorage.setItem("rapidcam_analytics_consent", "denied");
    localStorage.setItem(
      pointerKey,
      JSON.stringify({ name: "legacy-widget", savedAt: Date.now() }),
    );
    await new Promise<void>((done) => {
      const del = indexedDB.deleteDatabase("rcam");
      del.onsuccess = () => done();
      del.onerror = () => done();
      del.onblocked = () => done();
    });
    await new Promise<void>((done, fail) => {
      const req = indexedDB.open("rapidcam", 2);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("drafts");
        req.result.createObjectStore("recents");
      };
      req.onerror = () => fail(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").put(
          {
            name: "legacy-widget",
            savedAt: Date.now(),
            data: {
              version: 3,
              name: "legacy-widget",
              displayUnit: "mm",
              canvas: { width: 100, height: 80 },
              entities: [],
            },
          },
          "current",
        );
        tx.oncomplete = () => {
          db.close();
          done();
        };
        tx.onerror = () => fail(tx.error);
      };
    });
  }, "rapidcam:autosave-draft");

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForApp(page);

  // The localStorage half: the pointer migrated, so the card is offered at all.
  const restore = page.locator(".welcome-card-restore");
  await expect(restore).toBeVisible();
  await expect(restore).toContainText("legacy-widget");

  // The IndexedDB half: opening it actually finds the document. Before the
  // migration this is where it broke — a card that opens nothing.
  await restore.click();
  await expect(page).toHaveTitle(/legacy-widget/);
});
