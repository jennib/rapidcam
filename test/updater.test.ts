import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mainConfig from "../electron-builder.config.mjs";
import legacyConfig from "../electron-builder.legacy-mac.config.mjs";
import { STORE_ID as STORE_CONFIG_ID } from "../electron-builder.store.config.mjs";
import {
  assetName,
  clearDownloads,
  type InstallFacts,
  latestStoreVersion,
  RELEASES_REPO,
  STORE_CATALOGUE,
  STORE_ID,
  STORE_PAGE,
  storeVersionIn,
  Updater,
  type UpdaterDeps,
  updateMethod,
} from "../electron/updater";

/**
 * The desktop app updating itself (electron/updater.ts): real files in a real folder,
 * a pretend GitHub. What must hold: only a newer version, only from our releases, only
 * a file that matches its checksum, and the app closes only once an installer is running.
 */

const WINDOWS: InstallFacts = {
  platform: "win32",
  arch: "x64",
  packaged: true,
  store: false,
  hasUninstaller: true,
  systemVersion: "10.0.26300",
};
const LINUX: InstallFacts = { ...WINDOWS, platform: "linux", hasUninstaller: false, appImage: "/x/R.AppImage" };
const MAC: InstallFacts = { ...WINDOWS, platform: "darwin", hasUninstaller: false, systemVersion: "15.1.0" };

/** The files of the real 3.0.0 release, as GitHub lists them. */
const RELEASE_3_0_0 = [
  "RapidCAM-3.0.0-linux-amd64.deb",
  "RapidCAM-3.0.0-linux-arm64.AppImage",
  "RapidCAM-3.0.0-linux-arm64.deb",
  "RapidCAM-3.0.0-linux-x86_64.AppImage",
  "RapidCAM-3.0.0-mac-legacy-macos12-universal.dmg",
  "RapidCAM-3.0.0-mac-legacy-macos12-universal.zip",
  "RapidCAM-3.0.0-mac-universal.dmg",
  "RapidCAM-3.0.0-mac-universal.zip",
  "RapidCAM-3.0.0-win-arm64.exe",
  "RapidCAM-3.0.0-win-x64.exe",
];

describe("how a copy updates, and with which file", () => {
  it("an installed app updates itself; the Store, a checkout and an unpacked folder do not", () => {
    expect(updateMethod(WINDOWS)).toBe("installer");
    expect(updateMethod(LINUX)).toBe("restart");
    expect(updateMethod(MAC)).toBe("dmg");
    expect(updateMethod({ ...WINDOWS, store: true })).toBe("store");
    expect(updateMethod({ ...WINDOWS, packaged: false })).toBe("none");
    expect(updateMethod({ ...WINDOWS, hasUninstaller: false })).toBe("none");
    expect(updateMethod({ ...LINUX, appImage: undefined })).toBe("none"); // a .deb
  });

  it("names files a real release has, for every machine we ship to", () => {
    const names = [
      assetName(WINDOWS, "3.0.0"),
      assetName({ ...WINDOWS, arch: "arm64" }, "3.0.0"),
      assetName(LINUX, "3.0.0"),
      assetName({ ...LINUX, arch: "arm64" }, "3.0.0"),
      assetName(MAC, "3.0.0"),
      assetName({ ...MAC, systemVersion: "12.7.6" }, "3.0.0"),
    ];
    for (const n of names) expect(RELEASE_3_0_0).toContain(n);
    expect(new Set(names).size).toBe(names.length);
  });

  it("the builds still produce those names: copies already installed ask for them", () => {
    // Changing one of these strands every installed copy. If it has to change, publish the
    // file under the old name too.
    const macros = (name: unknown) => String(name).replaceAll("$", "");
    expect(macros(mainConfig.artifactName)).toBe("RapidCAM-{version}-{os}-{arch}.{ext}");
    expect(macros(legacyConfig.artifactName)).toBe(
      "RapidCAM-{version}-mac-legacy-macos12-{arch}.{ext}",
    );
  });

  it("macOS 12 gets the build that runs on it, and 13 the main one", () => {
    expect(assetName({ ...MAC, systemVersion: "12.7.6" }, "3.0.0")).toContain("legacy-macos12");
    expect(assetName({ ...MAC, systemVersion: "13.0" }, "3.0.0")).not.toContain("legacy");
    // The floor written into updater.ts is the one the builds declare.
    expect(mainConfig.mac?.minimumSystemVersion).toBe("13.0");
    expect(legacyConfig.mac?.minimumSystemVersion).toBe("12.0");
  });

  it("the Store build updates from the Store listing it was uploaded to", () => {
    expect(STORE_ID).toBe(STORE_CONFIG_ID);
    expect(STORE_PAGE).toContain(STORE_CONFIG_ID);
    expect(STORE_CATALOGUE).toContain(STORE_CONFIG_ID);
    expect(assetName({ ...WINDOWS, store: true }, "3.0.0")).toBeNull();
  });
});

// --- downloading ----------------------------------------------------------------

const PAYLOAD = Buffer.from("not really an installer, but every byte counts".repeat(500));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rcam-updater-test-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

interface ReleaseOptions {
  digest?: string | null;
  size?: number;
  url?: string;
  assets?: unknown[];
  status?: number;
  body?: () => Response;
}

/** GitHub with one release, 3.1.0. */
function github(o: ReleaseOptions = {}) {
  const name = "RapidCAM-3.1.0-win-x64.exe";
  const url = `https://github.com/${RELEASES_REPO}/releases/download/v3.1.0/${name}`;
  return vi.fn(async (asked: string, _init?: RequestInit): Promise<Response> => {
    if (asked === `https://api.github.com/repos/${RELEASES_REPO}/releases/tags/v3.1.0`) {
      const asset = {
        name,
        size: o.size ?? PAYLOAD.length,
        digest: o.digest === undefined ? `sha256:${sha(PAYLOAD)}` : o.digest,
        browser_download_url: o.url ?? url,
      };
      return new Response(JSON.stringify({ assets: o.assets ?? [asset] }), { status: o.status ?? 200 });
    }
    if (asked === url) return o.body?.() ?? new Response(PAYLOAD);
    return new Response("", { status: 404 });
  });
}

function make(over: Partial<UpdaterDeps> = {}) {
  const deps = {
    facts: WINDOWS,
    current: "3.0.0",
    tempDir: temp,
    fetch: github(),
    openPath: vi.fn(async () => ""),
    start: vi.fn(async (_file: string, _args: string[]) => {}),
    releaseLock: vi.fn(),
    quit: vi.fn(),
    ...over,
  };
  return { deps, updater: new Updater(deps) };
}
const quiet = () => {};
const downloads = () => readdirSync(temp).filter((n) => n.startsWith("rapidcam-update-"));

describe("downloading", () => {
  it("fetches the file for this machine, reports progress to the end, and runs nothing", async () => {
    const { deps, updater } = make();
    const seen: { received: number; total: number }[] = [];
    expect(await updater.download("3.1.0", (p) => seen.push(p))).toEqual({ ok: true });

    expect(seen[0]).toEqual({ received: 0, total: PAYLOAD.length });
    expect(seen.at(-1)).toEqual({ received: PAYLOAD.length, total: PAYLOAD.length });
    const [dir] = downloads();
    expect(readFileSync(join(temp, dir, "RapidCAM-3.1.0-win-x64.exe")).equals(PAYLOAD)).toBe(true);
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it("refuses an older or equal version, and anything that is not a plain version, without asking the network", async () => {
    for (const v of ["2.9.0", "3.0.0", "3.1.0-beta", "../../evil/v3.1.0", "v3.1.0", "", 4, null, { a: 1 }]) {
      const { deps, updater } = make();
      expect(await updater.download(v, quiet), String(v)).toEqual({ ok: false, reason: "refused" });
      expect(deps.fetch).not.toHaveBeenCalled();
    }
  });

  it.each<[string, ReleaseOptions, string]>([
    ["other bytes of the same length", { body: () => new Response(Buffer.alloc(PAYLOAD.length)) }, "damaged"],
    ["more than the release says", { body: () => new Response(Buffer.concat([PAYLOAD, PAYLOAD])) }, "damaged"],
    ["less than the release says", { body: () => new Response(PAYLOAD.subarray(0, 100)) }, "network"],
    ["an error page", { body: () => new Response("nope", { status: 503 }) }, "network"],
    ["a release with no checksum", { digest: null }, "missing"],
    ["a checksum of another kind", { digest: `md5:${"0".repeat(32)}` }, "missing"],
    ["an address outside our releases", { url: "https://evil.example/RapidCAM-3.1.0-win-x64.exe" }, "missing"],
    ["a release without this machine's file", { assets: [] }, "missing"],
    ["GitHub refusing (its hourly limit)", { status: 403 }, "network"],
    ["no such release", { status: 404 }, "missing"],
  ])("%s: says why, keeps no file, and there is nothing to install", async (_what, release, reason) => {
    const { deps, updater } = make({ fetch: github(release) });
    expect(await updater.download("3.1.0", quiet)).toEqual({ ok: false, reason });
    expect(downloads()).toEqual([]);
    expect(await updater.install()).toEqual({ ok: false, reason: "refused" });
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  /** A download that sends a little and then nothing, until it is aborted. */
  function stuck(): ReturnType<typeof github> {
    const base = github();
    return vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.includes("/download/")) return base(url, init);
      const body = new ReadableStream({
        start(c) {
          // As a real fetch does when it was cancelled before it began.
          if (init?.signal?.aborted) return c.error(new Error("aborted"));
          c.enqueue(new Uint8Array(PAYLOAD.subarray(0, 10)));
          init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
        },
      });
      return new Response(body);
    });
  }

  it("Cancel stops it and leaves no file, and it can be started again", async () => {
    const { deps, updater } = make({ fetch: stuck() });
    const running = updater.download("3.1.0", (p) => {
      if (p.received > 0) updater.cancel();
    });
    expect(await running).toEqual({ ok: false, reason: "cancelled" });
    expect(downloads()).toEqual([]);

    deps.fetch = github();
    expect(await updater.download("3.1.0", quiet)).toEqual({ ok: true });
  });

  it("Cancel while the release is still being looked up downloads nothing", async () => {
    const { deps, updater } = make();
    const running = updater.download("3.1.0", quiet);
    updater.cancel();
    expect(await running).toEqual({ ok: false, reason: "cancelled" });
    expect(deps.fetch).toHaveBeenCalledOnce(); // the lookup, and not the file
  });

  it("gives up on a download that stops arriving, as a network failure and not a cancel", async () => {
    const { updater } = make({ fetch: stuck(), stallMs: 50 });
    expect(await updater.download("3.1.0", quiet)).toEqual({ ok: false, reason: "network" });
  });

  it("does not start a second download over the first", async () => {
    const { updater } = make({ fetch: stuck() });
    const first = updater.download("3.1.0", quiet);
    expect(await updater.download("3.1.0", quiet)).toEqual({ ok: false, reason: "refused" });
    updater.cancel();
    await first;
  });

  it("a folder it cannot write to is this computer's problem, not the network's", async () => {
    const { updater } = make({ tempDir: join(temp, "not-there") });
    expect(await updater.download("3.1.0", quiet)).toEqual({ ok: false, reason: "failed" });
  });

  it("clears what earlier updates left, and touches nothing else in the temp folder", async () => {
    const { updater } = make();
    await updater.download("3.1.0", quiet);
    writeFileSync(join(temp, "someone-elses.txt"), "keep");
    await clearDownloads(temp);
    expect(readdirSync(temp)).toEqual(["someone-elses.txt"]);
  });
});

// --- installing -----------------------------------------------------------------

describe("installing", () => {
  const onlyFile = () => {
    const [dir] = downloads();
    return join(temp, dir, readdirSync(join(temp, dir))[0]);
  };

  it("Windows: starts the installer as an update, and closes the app only after it has started", async () => {
    const order: string[] = [];
    const start = vi.fn(async (_file: string, _args: string[]) => {
      await new Promise((r) => setTimeout(r, 10));
      order.push("installer running");
    });
    const { updater } = make({ start, quit: () => order.push("app closes") });
    await updater.download("3.1.0", quiet);
    const file = onlyFile();
    expect(await updater.install()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledExactlyOnceWith(file, ["--updated"]);
    expect(order).toEqual(["installer running", "app closes"]);
  });

  it("an installer that will not start leaves the app open", async () => {
    const { deps, updater } = make({
      start: vi.fn(async () => {
        throw new Error("blocked by policy");
      }),
    });
    await updater.download("3.1.0", quiet);
    expect(await updater.install()).toEqual({ ok: false, reason: "failed" });
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it("a file changed after the download is not run", async () => {
    const { deps, updater } = make();
    await updater.download("3.1.0", quiet);
    writeFileSync(onlyFile(), "something else");
    expect(await updater.install()).toEqual({ ok: false, reason: "damaged" });
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it("does nothing when nothing was downloaded", async () => {
    const { deps, updater } = make();
    expect(await updater.install()).toEqual({ ok: false, reason: "refused" });
    expect(deps.quit).not.toHaveBeenCalled();
  });

  /** The release, but with the file another machine asks for. */
  function githubFor(name: string) {
    const url = `https://github.com/${RELEASES_REPO}/releases/download/v3.1.0/${name}`;
    return vi.fn(async (asked: string) =>
      asked === url
        ? new Response(PAYLOAD)
        : new Response(
            JSON.stringify({
              assets: [
                { name, size: PAYLOAD.length, digest: `sha256:${sha(PAYLOAD)}`, browser_download_url: url },
              ],
            }),
          ),
    );
  }

  it("Linux: replaces the AppImage, lets go of the one-copy lock, then starts the new one", async () => {
    const appImage = join(temp, "RapidCAM.AppImage");
    writeFileSync(appImage, "the old app");
    const order: string[] = [];
    const { updater } = make({
      facts: { ...LINUX, appImage },
      fetch: githubFor("RapidCAM-3.1.0-linux-x86_64.AppImage"),
      releaseLock: () => order.push("lock released"),
      start: async (file) => {
        order.push(`start ${file === appImage && readFileSync(file).equals(PAYLOAD) ? "new" : "WRONG"}`);
      },
      quit: () => order.push("app closes"),
    });
    await updater.download("3.1.0", quiet);
    expect(await updater.install()).toEqual({ ok: true });
    expect(order).toEqual(["lock released", "start new", "app closes"]);
    expect(existsSync(`${appImage}.new`)).toBe(false);
    if (process.platform !== "win32") expect(statSync(appImage).mode & 0o777).toBe(0o755);
  });

  it("macOS: opens the disk image and closes; if it will not open, stays", async () => {
    const fetch = githubFor("RapidCAM-3.1.0-mac-universal.dmg");
    const good = make({ facts: MAC, fetch });
    await good.updater.download("3.1.0", quiet);
    const file = onlyFile();
    expect(await good.updater.install()).toEqual({ ok: true });
    expect(good.deps.openPath).toHaveBeenCalledExactlyOnceWith(file);
    expect(good.deps.quit).toHaveBeenCalledOnce();

    const bad = make({ facts: MAC, fetch, openPath: vi.fn(async () => "no application") });
    await bad.updater.download("3.1.0", quiet);
    expect(await bad.updater.install()).toEqual({ ok: false, reason: "failed" });
    expect(bad.deps.quit).not.toHaveBeenCalled();
  });
});

// --- the Store ------------------------------------------------------------------

describe("the version in the Microsoft Store", () => {
  /** The part of the real reply that matters (2026-12-25), where the package is nested. */
  const reply = (...versions: string[]) => ({
    Products: [
      {
        DisplaySkuAvailabilities: versions.map((v) => ({
          Sku: { Properties: { Packages: [{ PackageFullName: `JennB.Rapidcam_${v}_neutral_~_km5cegbm3f36r` }] } },
        })),
      },
    ],
  });

  it("reads the newest one, without the Store's fourth number", () => {
    expect(storeVersionIn(reply("2.7.1.0", "2.7.1.0"))).toBe("2.7.1");
    expect(storeVersionIn(reply("2.9.0.0", "2.10.0.0", "2.7.1.0"))).toBe("2.10.0");
  });

  it("says nothing when there is nothing to read", () => {
    for (const body of [null, undefined, {}, { Products: [] }, "down for maintenance"]) {
      expect(storeVersionIn(body)).toBeNull();
    }
  });

  it("an error answer is a failure, not 'no update'", async () => {
    await expect(latestStoreVersion(async () => new Response("", { status: 500 }))).rejects.toThrow();
    expect(await latestStoreVersion(async () => new Response(JSON.stringify(reply("3.0.0.0"))))).toBe("3.0.0");
  });
});
