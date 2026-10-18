/**
 * The safety notice and disclaimer: which version of it this profile has agreed to.
 *
 * Kept apart from ui/disclaimerDialog.ts so the e2e fixtures and the render CLI can
 * pre-agree to it without importing any UI.
 *
 * Bump DISCLAIMER_VERSION whenever the wording changes. An agreement is to a particular
 * text, so everyone who agreed to the old one is asked again on their next launch.
 *
 * The agreement lives in this browser's (or desktop app's) local storage. It shows the
 * person agreed on this device; it is not a record anyone else holds, and clearing site
 * data asks again.
 */
import { StorageKeys } from "./storageKeys";

export const DISCLAIMER_VERSION = "2026-10-18";

/** True when this profile has agreed to the current notice. Unreadable storage counts as not agreed. */
export function disclaimerAccepted(): boolean {
  try {
    return localStorage.getItem(StorageKeys.disclaimerAccepted) === DISCLAIMER_VERSION;
  } catch {
    return false;
  }
}

/** Remember the agreement. If storage refuses the write, the notice simply comes back next launch. */
export function recordDisclaimerAccepted(): void {
  try {
    localStorage.setItem(StorageKeys.disclaimerAccepted, DISCLAIMER_VERSION);
  } catch {
    /* storage unavailable: nothing else depends on it */
  }
}
