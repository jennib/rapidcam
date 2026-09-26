/**
 * "A newer RapidCAM is available" — for the desktop app's DIRECT downloads.
 *
 * The desktop app bundles its own copy of the web app, so a fix that ships to
 * rapidcam.app reaches a desktop user only when they install a new version —
 * and nothing used to tell them one existed. This checks the public releases
 * repo (the same source rcamhub.com/download reads) and, when the latest
 * release is newer than this build, shows a quiet notice linking to the
 * download page.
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

/** The public releases repo's latest release (no drafts, no pre-releases). */
export const LATEST_RELEASE_API =
  "https://api.github.com/repos/jennib/rapidcam-releases/releases/latest";

/** Check at most this often. Unauthenticated GitHub API allows 60 requests/hour per IP. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface UpdateCheckState {
  /** When GitHub was last asked (ms since epoch). */
  checkedAt?: number;
  /** The latest version GitHub reported then, without a leading "v". */
  latest?: string;
  /** A version the user dismissed with "Later". */
  dismissed?: string;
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

/**
 * Ask GitHub for the latest release at most once a day, and return the version
 * to announce (or null). Every failure — offline, rate-limited, a malformed
 * reply — is silent: an update check must never be why the app misbehaves.
 */
export async function findDesktopUpdate(
  current: string,
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const bridge = desktopBridge();
  if (!bridge) return null; // the web always serves the latest
  try {
    if ((await bridge.appInfo?.())?.store) return null; // the Store updates itself
  } catch {
    // An older shell without appInfo: carry on — it can't be the Store build,
    // which ships with this preload.
  }

  const state = readUpdateState();
  let latest = state.latest;
  if (!state.checkedAt || now - state.checkedAt >= CHECK_INTERVAL_MS) {
    try {
      const res = await fetchFn(LATEST_RELEASE_API, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (res.ok) {
        const body = (await res.json()) as { tag_name?: unknown };
        if (typeof body.tag_name === "string") latest = body.tag_name.replace(/^v/, "");
      }
    } catch {
      // Offline, or GitHub unreachable: try again tomorrow.
    }
    writeUpdateState({ ...state, checkedAt: now, latest });
  }
  return versionToAnnounce(current, latest, state.dismissed);
}

/** The user said "Later" to `version`: don't mention it again. */
export function dismissUpdate(version: string): void {
  writeUpdateState({ ...readUpdateState(), dismissed: version });
}
