/**
 * "Is there a newer RapidCAM?" for the desktop app.
 *
 * The desktop app bundles its own copy of the web app, so a fix that ships to
 * rapidcam.app reaches a desktop user only when they install a new version. This
 * asks whoever this copy came from: rcamhub.com's `/api/desktop/latest` for a
 * direct download, the Microsoft Store for a Store install. The two are rarely at
 * the same version (the Store certifies each one, days later), so a Store user is
 * never told about a version the Store does not have yet.
 *
 * WHY THE HUB FIRST: this URL is baked into every installed copy for good. The
 * hub is an address we own, so the version to announce, the download link, a
 * message, or switching the notice off are server-side changes (rcamhub
 * `lib/desktop-latest.ts`) — asking GitHub directly would have frozen all of
 * that into the installers. GitHub is kept only as a FALLBACK, for when the hub
 * is unreachable; if that address ever breaks, nothing depends on it alone.
 *
 * This only finds out. Showing it, downloading and installing are ui/updates.ts
 * and electron/updater.ts. A browser tab has its own check (io/webUpdate.ts).
 */
import type { UpdateMethod } from "../../electron/updater";
import { isNewerVersion } from "../../electron/version";
import { StorageKeys } from "../core/storageKeys";
import { desktopBridge } from "./desktopBridge";
import { desktopDownloadUrl } from "./desktopDownload";
import { hubOrigin } from "./rcamhub";

/** The hub's update endpoint — `{ version, url, message }`, additive only. */
export function hubLatestUrl(current: string, platform: string): string {
  const q = new URLSearchParams({ v: current, platform });
  return `${hubOrigin()}/api/desktop/latest?${q}`;
}

/** Fallback only: the public releases repo's latest release (no drafts, no pre-releases). */
export const LATEST_RELEASE_API =
  "https://api.github.com/repos/jennib/rapidcam-releases/releases/latest";

/** While the app stays open, ask this often. Every start asks too. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface UpdateCheckState {
  /** When a source last answered (ms since epoch); absent after a check that reached nobody. */
  checkedAt?: number;
  /** The latest version reported then, without a leading "v". */
  latest?: string;
  /** Where "Download" goes, as the hub said (already checked by {@link safeDownloadUrl}). */
  url?: string;
  /** An optional line the hub asked to show with the notice. */
  message?: string;
  /** A version the user dismissed with "Later". */
  dismissed?: string;
}

/** What the notice shows. */
export interface DesktopUpdate {
  version: string;
  url: string;
  message: string | null;
  /** How this copy of the app installs it. */
  method: UpdateMethod;
}

/**
 * The hub may name where "Download" goes — but only somewhere we'd send people
 * anyway: https on rcamhub.com, rapidcam.app or github.com. Anything else (a
 * typo, a compromised server) falls back to the download page.
 */
export function safeDownloadUrl(raw: unknown): string {
  if (typeof raw !== "string") return desktopDownloadUrl();
  try {
    const u = new URL(raw);
    const host = u.hostname;
    const ours = ["rcamhub.com", "rapidcam.app", "github.com"].some(
      (d) => host === d || host.endsWith(`.${d}`),
    );
    return u.protocol === "https:" && ours ? u.href : desktopDownloadUrl();
  } catch {
    return desktopDownloadUrl();
  }
}

export function readUpdateState(): UpdateCheckState {
  try {
    const raw = localStorage.getItem(StorageKeys.updateCheck);
    return raw ? (JSON.parse(raw) as UpdateCheckState) : {};
  } catch {
    return {};
  }
}

export function writeUpdateState(state: UpdateCheckState): void {
  try {
    localStorage.setItem(StorageKeys.updateCheck, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the notice may show again tomorrow. Harmless.
  }
}

/**
 * The version to tell the user about, or null. Pure: what the notice decides,
 * given what the source said and what the user already dismissed.
 */
export function versionToAnnounce(
  current: string,
  latest: string | undefined,
  dismissed: string | undefined,
): string | null {
  if (!latest || !isNewerVersion(latest, current)) return null;
  if (dismissed && !isNewerVersion(latest, dismissed)) return null; // already said "Later"
  return latest.replace(/^v/, "");
}

/** One answer from a source: the latest version, and optionally a link and a line. */
interface Answer {
  latest: string | null;
  url?: string;
  message?: string;
}

/** The hub: `{ version, url, message }`. `version: null` means "say nothing". */
async function askHub(fetchFn: typeof fetch, current: string, platform: string): Promise<Answer> {
  const res = await fetchFn(hubLatestUrl(current, platform));
  if (!res.ok) throw new Error(`hub ${res.status}`);
  const body = (await res.json()) as { version?: unknown; url?: unknown; message?: unknown };
  if (body.version !== null && typeof body.version !== "string") throw new Error("hub: bad reply");
  return {
    latest: typeof body.version === "string" ? body.version.replace(/^v/, "") : null,
    url: safeDownloadUrl(body.url),
    message: typeof body.message === "string" && body.message.trim() ? body.message.trim() : undefined,
  };
}

/** Fallback: GitHub's latest release. */
async function askGitHub(fetchFn: typeof fetch): Promise<Answer> {
  const res = await fetchFn(LATEST_RELEASE_API, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`github ${res.status}`);
  const body = (await res.json()) as { tag_name?: unknown };
  if (typeof body.tag_name !== "string") throw new Error("github: bad reply");
  return { latest: body.tag_name.replace(/^v/, "") };
}

/** The Microsoft Store, for a copy that came from it. */
async function askStore(storeVersion: (() => Promise<string | null>) | undefined): Promise<Answer> {
  const latest = await storeVersion?.();
  if (!latest) throw new Error("store: no version");
  return { latest };
}

/** Whether there is something to announce, and whether anyone could be asked. */
export interface UpdateLook {
  update: DesktopUpdate | null;
  /** False when a check was due and every source failed. */
  reached: boolean;
}

/**
 * Look for a newer version: when the app is `starting`, once a day while it stays
 * open, and when the user `asked` (Help ▸ Check for Updates), who also gets told
 * about a version they said "Later" to. A start asks however recent the last check
 * was: someone who opened yesterday's version this morning should hear about today's
 * release the next time they open it, not tomorrow. A check that reached nobody
 * leaves the next one due.
 * Never throws: an update check must never be why the app misbehaves.
 */
export async function lookForDesktopUpdate(
  current: string,
  {
    asked = false,
    starting = false,
    now = Date.now(),
    fetchFn = fetch,
  }: { asked?: boolean; starting?: boolean; now?: number; fetchFn?: typeof fetch } = {},
): Promise<UpdateLook> {
  const bridge = desktopBridge();
  if (!bridge) return { update: null, reached: false }; // a browser tab: io/webUpdate.ts
  let method: UpdateMethod = "none";
  try {
    const info = await bridge.appInfo?.();
    method = info?.update ?? (info?.store ? "store" : "none");
  } catch {
    // Not knowing how to install it only costs the button: the notice links out.
  }

  let state = readUpdateState();
  let reached = true;
  // How long ago; negative when the clock was set back, which counts as due.
  const age = state.checkedAt ? now - state.checkedAt : Number.POSITIVE_INFINITY;
  if (asked || starting || age < 0 || age >= CHECK_INTERVAL_MS) {
    const sources: (() => Promise<Answer>)[] =
      method === "store"
        ? [() => askStore(bridge.updates?.storeVersion)]
        : [() => askHub(fetchFn, current, bridge.platform), () => askGitHub(fetchFn)];
    let answer: Answer | null = null;
    for (const ask of sources) {
      try {
        answer = await ask();
        break;
      } catch {
        // Offline, or this one is unreachable: the next, or what we knew before.
      }
    }
    reached = answer !== null;
    // Read again: the user can have said "Later" while we waited.
    state = readUpdateState();
    state = answer
      ? {
          ...state,
          checkedAt: now,
          latest: answer.latest ?? undefined,
          url: answer.url,
          message: answer.message,
        }
      : { ...state, checkedAt: undefined };
    writeUpdateState(state);
  }
  const version = versionToAnnounce(current, state.latest, asked ? undefined : state.dismissed);
  return {
    reached,
    update: version
      ? {
          version,
          url: safeDownloadUrl(state.url ?? desktopDownloadUrl()),
          message: state.message ?? null,
          method,
        }
      : null,
  };
}

/** The user said "Later" to `version`: don't bring it up again unless they ask. */
export function dismissUpdate(version: string): void {
  writeUpdateState({ ...readUpdateState(), dismissed: version });
}
