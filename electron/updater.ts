/**
 * Updating the desktop app from inside it: find the right file of a release,
 * download it with progress, check it, and start the install.
 *
 * Not electron-updater. It needs a signed app on macOS (ours is ad-hoc signed),
 * a `latest.yml` per platform beside every release, and to be packaged from
 * node_modules, which nothing here is. What it would do for us is this file.
 *
 * WHAT IS TRUSTED. The page says which VERSION it wants and nothing else: the
 * repository, the file name and the address are decided here, and a version that
 * is not newer than this one is refused, so a compromised page cannot have an old
 * release (or anything else) installed. The file must match the size and the
 * SHA-256 that GitHub's API gives for it, or it is deleted; no SHA-256, no
 * install. That proves the file is the one on the release. It does not prove who
 * put it there: only a code signature could, and the installers have none yet.
 *
 * Electron-free on purpose, so the tests run it for real. main.ts wires it up.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isNewerVersion } from "./version.js";

/** The public releases: the only place an update is ever downloaded from. */
export const RELEASES_REPO = "jennib/rapidcam-releases";

/** RapidCAM in the Microsoft Store. `test/updater.test.ts` holds it to the Store config's. */
export const STORE_ID = "9PN773VNMLLD";
/** The Store app, on RapidCAM's page, where the Update button is. */
export const STORE_PAGE = `ms-windows-store://pdp/?ProductId=${STORE_ID}`;
/** Microsoft's public catalogue, which answers without signing in. */
export const STORE_CATALOGUE = `https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${STORE_ID}&market=US&languages=en-US`;

/**
 * How this copy of the app takes an update.
 *  - `store`: the Microsoft Store does it.
 *  - `installer`: Windows. Run the installer; it replaces the app.
 *  - `restart`: a Linux AppImage. Swap the one file and start it again.
 *  - `dmg`: macOS. Open the disk image; the user drags the app across.
 *  - `none`: nothing we can do from here (a .deb, an unpacked folder, a
 *    checkout). The page links to the download page instead.
 */
export type UpdateMethod = "store" | "installer" | "restart" | "dmg" | "none";

export interface InstallFacts {
  platform: string;
  /** `process.arch`: which build this is, so the update is the same one. */
  arch: string;
  /** `app.isPackaged` */
  packaged: boolean;
  /** `process.windowsStore` */
  store: boolean;
  /** `process.env.APPIMAGE`: the AppImage file itself, set by its runtime. */
  appImage?: string;
  /** Windows: the installer's uninstaller sits beside the app, so it was installed. */
  hasUninstaller: boolean;
  /** `process.getSystemVersion()` */
  systemVersion: string;
}

export function updateMethod(f: InstallFacts): UpdateMethod {
  if (f.store) return "store";
  if (!f.packaged) return "none";
  if (f.platform === "win32") return f.hasUninstaller ? "installer" : "none";
  if (f.platform === "darwin") return "dmg";
  if (f.platform === "linux" && f.appImage) return "restart";
  return "none";
}

/** The release file this copy of the app needs, or null. Names come from electron-builder's configs. */
export function assetName(f: InstallFacts, version: string): string | null {
  switch (updateMethod(f)) {
    case "installer":
      return `RapidCAM-${version}-win-${f.arch}.exe`;
    case "restart":
      return `RapidCAM-${version}-linux-${f.arch === "x64" ? "x86_64" : f.arch}.AppImage`;
    case "dmg":
      // macOS 12 cannot run the main build, whichever of the two this copy is.
      return Number(f.systemVersion.split(".")[0]) < 13
        ? `RapidCAM-${version}-mac-legacy-macos12-universal.dmg`
        : `RapidCAM-${version}-mac-universal.dmg`;
    default:
      return null;
  }
}

export type UpdateFailure =
  /** The user pressed Cancel. */
  | "cancelled"
  /** Not a version this app may move to, or not one it can install. */
  | "refused"
  /** GitHub could not be reached, or the download stopped. */
  | "network"
  /** The release has no such file, or no checksum for it. */
  | "missing"
  /** What arrived is not the file on the release. */
  | "damaged"
  /** It could not be written to disk, or the installer would not start. */
  | "failed";

export type UpdateResult = { ok: true } | { ok: false; reason: UpdateFailure };

export interface UpdateProgress {
  received: number;
  total: number;
}

class UpdateError extends Error {
  constructor(
    readonly reason: UpdateFailure,
    message: string,
  ) {
    super(message);
  }
}

interface Asset {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Look `name` up in a release, with everything needed to check it afterwards. */
async function findAsset(
  fetchFn: Fetch,
  version: string,
  name: string,
  signal: AbortSignal,
): Promise<Asset> {
  const res = await fetchFn(
    `https://api.github.com/repos/${RELEASES_REPO}/releases/tags/v${version}`,
    { headers: { Accept: "application/vnd.github+json" }, signal },
  );
  if (res.status === 404) throw new UpdateError("missing", `no release v${version}`);
  if (!res.ok) throw new UpdateError("network", `GitHub answered ${res.status}`);
  const body = (await res.json()) as { assets?: unknown };
  const assets = Array.isArray(body.assets) ? (body.assets as Record<string, unknown>[]) : [];
  const a = assets.find((x) => x.name === name);
  const url = `https://github.com/${RELEASES_REPO}/releases/download/v${version}/${name}`;
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(a?.digest))?.[1];
  if (!a || a.browser_download_url !== url || typeof a.size !== "number" || !sha256) {
    throw new UpdateError("missing", `${name} is not on the release, or has no checksum`);
  }
  return { name, url, size: a.size, sha256 };
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Give up on a download that has sent nothing for this long. */
export const STALL_MS = 60_000;

const TEMP_PREFIX = "rapidcam-update-";

/** Delete what earlier updates downloaded. Best effort: an installer still open keeps its file. */
export async function clearDownloads(tempDir: string): Promise<void> {
  const names = await readdir(tempDir).catch(() => [] as string[]);
  for (const n of names) {
    if (!n.startsWith(TEMP_PREFIX)) continue;
    await rm(join(tempDir, n), { recursive: true, force: true }).catch(() => {});
  }
}

export interface UpdaterDeps {
  facts: InstallFacts;
  /** This app's own version. */
  current: string;
  tempDir: string;
  fetch: Fetch;
  /** Hand a file to the operating system (Electron's `shell.openPath`): "" when it worked. */
  openPath(file: string): Promise<string>;
  /** Start a program that outlives this one. Replaced in tests. */
  start?: (file: string, args: string[]) => Promise<void>;
  /** Let a new copy of the app run while this one is still closing. */
  releaseLock(): void;
  /** Close the app. The page has already dealt with unsaved work. */
  quit(): void;
  stallMs?: number;
}

/** Start `file` on its own, and wait until it really has started. */
function startDetached(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      detached: true,
      stdio: "ignore",
      // Not the app's folder, which the installer is about to replace.
      cwd: dirname(file),
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export class Updater {
  private ready: { file: string; sha256: string } | null = null;
  private running: AbortController | null = null;
  private installing = false;

  constructor(private readonly deps: UpdaterDeps) {}

  get method(): UpdateMethod {
    return updateMethod(this.deps.facts);
  }

  cancel(): void {
    this.running?.abort("cancelled");
  }

  /** Download `version` for this machine and check it. Nothing is run. */
  async download(version: unknown, onProgress: (p: UpdateProgress) => void): Promise<UpdateResult> {
    if (
      this.running ||
      this.installing ||
      typeof version !== "string" ||
      !/^\d+(\.\d+)*$/.test(version) ||
      !isNewerVersion(version, this.deps.current)
    ) {
      return { ok: false, reason: "refused" };
    }
    const name = assetName(this.deps.facts, version);
    if (!name) return { ok: false, reason: "refused" };

    const ctl = new AbortController();
    this.running = ctl;
    this.ready = null;
    let dir: string | null = null;
    try {
      const asset = await this.unstalled(ctl, () =>
        findAsset(this.deps.fetch, version, name, ctl.signal),
      );
      ctl.signal.throwIfAborted();
      await clearDownloads(this.deps.tempDir);
      dir = await mkdtemp(join(this.deps.tempDir, TEMP_PREFIX));
      const file = join(dir, asset.name);
      await this.unstalled(ctl, (alive) =>
        this.fetchTo(file, asset, ctl.signal, alive, onProgress),
      );
      if ((await sha256Of(file)) !== asset.sha256) {
        throw new UpdateError("damaged", "checksum does not match the release");
      }
      if (ctl.signal.aborted) throw new UpdateError("cancelled", "cancelled");
      this.ready = { file, sha256: asset.sha256 };
      return { ok: true };
    } catch (e) {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      return { ok: false, reason: failureOf(e, ctl.signal) };
    } finally {
      this.running = null;
    }
  }

  /** Run `work`, aborting it when it goes `stallMs` without calling `alive`. */
  private async unstalled<T>(
    ctl: AbortController,
    work: (alive: () => void) => Promise<T>,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort("stalled"), this.deps.stallMs ?? STALL_MS);
    };
    alive();
    try {
      return await work(alive);
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchTo(
    file: string,
    asset: Asset,
    signal: AbortSignal,
    alive: () => void,
    onProgress: (p: UpdateProgress) => void,
  ): Promise<void> {
    const res = await this.deps.fetch(asset.url, { signal });
    if (!res.ok || !res.body) throw new UpdateError("network", `download answered ${res.status}`);
    const reader = res.body.getReader();
    const out = await open(file, "wx");
    let received = 0;
    try {
      onProgress({ received, total: asset.size });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive();
        received += value.byteLength;
        if (received > asset.size) throw new UpdateError("damaged", "longer than the release says");
        await out.writeFile(value);
        onProgress({ received, total: asset.size });
      }
    } finally {
      await out.close();
      void reader.cancel().catch(() => {});
    }
    if (received !== asset.size) throw new UpdateError("network", "ended early");
  }

  /**
   * Start installing what {@link download} fetched, then close the app. The app
   * closes only once the installer has started: if it cannot start, RapidCAM is
   * still here to say so.
   */
  async install(): Promise<UpdateResult> {
    const ready = this.ready;
    if (!ready || this.installing) return { ok: false, reason: "refused" };
    this.installing = true;
    try {
      // Again, because it has been sitting in a temp folder since.
      const sum = await sha256Of(ready.file).catch(() => null);
      if (sum !== ready.sha256) {
        this.ready = null;
        return { ok: false, reason: "damaged" };
      }
      await this.startInstall(ready.file);
      this.deps.quit();
      return { ok: true };
    } catch {
      return { ok: false, reason: "failed" };
    } finally {
      this.installing = false;
    }
  }

  private async startInstall(file: string): Promise<void> {
    const start = this.deps.start ?? startDetached;
    switch (this.method) {
      case "installer":
        // `--updated` is electron-builder's own flag: the installer keeps the
        // folder and the per-user or all-users choice, asks neither again, and
        // waits for this app to close. Not silent (`/S`): the window is the only
        // thing on screen while RapidCAM is gone, and where a failure is shown.
        await start(file, ["--updated"]);
        return;
      case "restart": {
        const target = this.deps.facts.appImage as string;
        // Beside the old one, then renamed over it: never a half-written app.
        const next = `${target}.new`;
        try {
          await copyFile(file, next);
          await chmod(next, 0o755);
          await rename(next, target);
        } catch (e) {
          await rm(next, { force: true }).catch(() => {});
          throw e;
        }
        this.deps.releaseLock();
        await start(target, []);
        return;
      }
      case "dmg": {
        const error = await this.deps.openPath(file);
        if (error) throw new Error(error);
        return;
      }
      default:
        throw new Error("this copy does not update itself");
    }
  }
}

/** What to tell the page about a download that threw. */
function failureOf(e: unknown, signal: AbortSignal): UpdateFailure {
  if (signal.aborted) return signal.reason === "cancelled" ? "cancelled" : "network";
  if (e instanceof UpdateError) return e.reason;
  // Node's file errors name the file operation that failed (a full disk is
  // "write"). Anything else here came from the network.
  return /^(open|write|mkdtemp|mkdir|close|read)$/.test(
    String((e as NodeJS.ErrnoException).syscall),
  )
    ? "failed"
    : "network";
}

/** The newest version in a reply from {@link STORE_CATALOGUE}, or null when it names none. */
export function storeVersionIn(body: unknown): string | null {
  // "JennB.Rapidcam_2.7.1.0_neutral_~_km5cegbm3f36r"
  const names = JSON.stringify(body ?? null).matchAll(
    /"PackageFullName":"[^"_]+_(\d+(?:\.\d+)+)_/g,
  );
  let newest: string | null = null;
  for (const [, v] of names) if (!newest || isNewerVersion(v, newest)) newest = v;
  // The Store wants four parts and keeps the last one at 0; ours have three.
  return newest?.replace(/^(\d+\.\d+\.\d+)\.0$/, "$1") ?? null;
}

/** The version of RapidCAM the Microsoft Store is serving. Throws when it cannot be reached. */
export async function latestStoreVersion(fetchFn: Fetch): Promise<string | null> {
  const res = await fetchFn(STORE_CATALOGUE);
  if (!res.ok) throw new Error(`store catalogue: ${res.status}`);
  return storeVersionIn(await res.json());
}
