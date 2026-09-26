/**
 * "A newer RapidCAM is available" — for the desktop app's DIRECT downloads.
 *
 * The desktop app bundles its own copy of the web app, so a fix that ships to
 * rapidcam.app reaches a desktop user only when they install a new version —
 * and nothing used to tell them one existed. This asks rcamhub.com's
 * `/api/desktop/latest` and, when the latest release is newer than this build,
 * shows a quiet notice linking to the download page.
 *
 * WHY THE HUB FIRST: this URL is baked into every installed copy for good. The
 * hub is an address we own, so where releases live, the download link, a
 * message, or switching the notice off are server-side changes (rcamhub
 * `lib/desktop-latest.ts`) — asking GitHub directly would have frozen all of
 * that into the installers. GitHub is kept only as a FALLBACK, for when the hub
 * is unreachable; if that address ever breaks, nothing depends on it alone.
 *
 * Deliberately NOT a real auto-updater (electron-updater): on macOS that needs
 * an Apple-signed app and ours is ad-hoc signed, so it would work on Windows
 * and not at all on a Mac. A notice works the same everywhere. See
 * electron/README.md.
 *
 * Never on the web (it always serves the latest), and never in the Microsoft
 * Store install — the Store updates that itself.
 */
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

/** Check at most this often. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface UpdateCheckState {
  /** When the check last ran (ms since epoch). */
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

/**
 * Whether `candidate` is a newer release than `current`: numeric, part by part
 * ("2.0.10" > "2.0.9"), a leading "v" ignored. Anything not a plain dotted
 * version is never "newer" — a malformed tag must not nag.
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (v: string): number[] | null => {
    const m = /^v?(\d+(?:\.\d+)*)$/.exec(v.trim());
    return m ? m[1].split(".").map(Number) : null;
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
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
 * given what GitHub said and what the user already dismissed.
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

/**
 * Check at most once a day — the hub first, GitHub if the hub can't answer —
 * and return what to announce (or null). Every failure is silent: an update
 * check must never be why the app misbehaves.
 */
export async function findDesktopUpdate(
  current: string,
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<DesktopUpdate | null> {
  const bridge = desktopBridge();
  if (!bridge) return null; // the web always serves the latest
  try {
    if ((await bridge.appInfo?.())?.store) return null; // the Store updates itself
  } catch {
    // An older shell without appInfo: carry on — it can't be the Store build,
    // which ships with this preload.
  }

  let state = readUpdateState();
  if (!state.checkedAt || now - state.checkedAt >= CHECK_INTERVAL_MS) {
    let answer: Answer | null = null;
    try {
      answer = await askHub(fetchFn, current, bridge.platform);
    } catch {
      try {
        answer = await askGitHub(fetchFn);
      } catch {
        // Offline, or both unreachable: keep what we knew, try again tomorrow.
      }
    }
    state = answer
      ? {
          ...state,
          checkedAt: now,
          latest: answer.latest ?? undefined,
          url: answer.url,
          message: answer.message,
        }
      : { ...state, checkedAt: now };
    writeUpdateState(state);
  }
  const version = versionToAnnounce(current, state.latest, state.dismissed);
  if (!version) return null;
  return {
    version,
    url: safeDownloadUrl(state.url ?? desktopDownloadUrl()),
    message: state.message ?? null,
  };
}

/** The user said "Later" to `version`: don't mention it again. */
export function dismissUpdate(version: string): void {
  writeUpdateState({ ...readUpdateState(), dismissed: version });
}
