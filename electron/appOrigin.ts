/**
 * The app's own origin, and the test for whether a URL is part of it. Kept apart from
 * `main.ts` so the permission rules (`permissions.ts`) and the window code share one
 * definition. Imports nothing, so it can be unit-tested without Electron.
 *
 * The app is served from `app://rapidcam/`, not `file://`. A `file://` page has an
 * opaque origin: module workers (the G-code and raster workers) refuse to load,
 * the absolute fetches the app makes (`/schema/…`, `/fonts/…`) resolve to the
 * filesystem root, and IndexedDB autosave has nowhere stable to live. A
 * standard, secure custom scheme behaves like an https origin for all of that.
 *
 * NOTE: this origin's storage (autosave, recents, settings) is separate from the
 * website's. Nothing migrates between them — a user moving from the site to the
 * desktop app brings their work across as .rcam files.
 */
export const SCHEME = "app";
// The hub's CORS allow-list names this exact origin (rcamhub lib/cors.ts,
// TOKEN_APP_ORIGINS) — change one and the desktop app can no longer sign in
// or save. It was "rcam" for one build and the hub refused it: caught by
// driving the desktop sign-in against a local hub.
export const HOST = "rapidcam";
export const APP_ORIGIN = `${SCHEME}://${HOST}`;

/**
 * Whether `url` is one of our own pages. Compared by protocol and host, NOT by
 * `new URL(url).origin`: Node's URL gives a non-special scheme like `app:` the
 * origin `"null"`, so an origin check here would treat the app as foreign.
 */
export function isAppUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === `${SCHEME}:` && u.host === HOST;
  } catch {
    return false;
  }
}
