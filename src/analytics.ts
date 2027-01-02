/**
 * Privacy-respecting analytics wrapper around PostHog.
 *
 * Usage analytics and crash reports are ON by default, and can be turned off:
 *   - Importing this module has NO side effects (no network, no init).
 *   - `startAnalytics()` (called once at startup) initialises PostHog unless the
 *     person turned analytics off in Help → Privacy & Analytics.
 *   - `track()` is a no-op until PostHog is initialised, and after it is off.
 *   - Browsers with "Do Not Track" enabled are never tracked.
 *   - Session replay, which records the on-screen drawing, is a separate opt-in
 *     and stays off unless turned on.
 *   - The PostHog library itself is loaded lazily (dynamic import), so it never
 *     enters the bundle that opted-out/DNT users download.
 *
 * The choice is stored in localStorage: "denied" means off; no value, or
 * "granted", means on.
 */
import type { CaptureResult, PostHog } from "posthog-js";
import { StorageKeys } from "./core/storageKeys";

const CONSENT_KEY = StorageKeys.analyticsConsent;
const REPLAY_CONSENT_KEY = StorageKeys.analyticsReplayConsent;
type Consent = "granted" | "denied";

let initialised = false;
let posthog: PostHog | null = null;

function doNotTrack(): boolean {
  // navigator.doNotTrack === "1", or legacy window.doNotTrack / msDoNotTrack.
  const dnt =
    navigator.doNotTrack ??
    (window as unknown as { doNotTrack?: string }).doNotTrack ??
    (navigator as unknown as { msDoNotTrack?: string }).msDoNotTrack;
  return dnt === "1" || dnt === "yes";
}

function readConsent(key: string): Consent | null {
  try {
    const v = localStorage.getItem(key);
    return v === "granted" || v === "denied" ? v : null;
  } catch {
    return null;
  }
}

function writeConsent(key: string, value: Consent): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode / storage disabled — treat as session-only */
  }
}

export function getConsent(): Consent | null {
  return readConsent(CONSENT_KEY);
}

/** Whether usage analytics is on: everyone is, unless they turned it off. */
export function analyticsOn(): boolean {
  return getConsent() !== "denied";
}

/** Whether events go out: analytics is on, and its library is here to send them. */
export function analyticsRunning(): boolean {
  return initialised && analyticsOn();
}

/**
 * Consent for session replay specifically. Replay captures the on-screen
 * drawing (canvas pixels), which is not anonymous, so it is a separate, stricter
 * opt-in: it is never "granted" unless the user explicitly asked for it, even if
 * usage analytics is allowed.
 */
export function getReplayConsent(): Consent | null {
  return readConsent(REPLAY_CONSENT_KEY);
}

/**
 * Messages the browser raises that are not errors. The ResizeObserver one fires
 * when a ResizeObserver callback changes layout in the same frame (the canvas,
 * the tool palette and the 3D preview all observe their size), and the spec says
 * it is safe to ignore. PostHog's own exception autocapture reports it as
 * unhandled, which made it the top "exception" in production. Matched from the
 * START of the message so a real error that mentions ResizeObserver is kept.
 */
const BENIGN_BROWSER_MESSAGE =
  /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/;

/**
 * `before_send` for PostHog: drops exceptions that are browser noise. It sees
 * every event, including the ones PostHog's autocapture makes and `captureError`
 * does not.
 */
export function dropBenignBrowserNoise(event: CaptureResult | null): CaptureResult | null {
  if (event?.event !== "$exception") return event;
  const list = event.properties?.$exception_list;
  const first = Array.isArray(list) ? list[0] : undefined;
  const message = typeof first?.value === "string" ? first.value : "";
  return BENIGN_BROWSER_MESSAGE.test(message) ? null : event;
}

/**
 * Initialise PostHog. Only ever runs once, and never when analytics is turned
 * off or DNT is set.
 * The library is dynamically imported here so it's code-split out of the main
 * bundle — decline/DNT users never download it.
 */
export async function initAnalytics(): Promise<void> {
  if (initialised) return;
  if (doNotTrack()) return;
  if (!analyticsOn()) return;

  const key = import.meta.env.VITE_POSTHOG_KEY;
  if (!key) return;

  const { default: ph } = await import("posthog-js");
  // A second caller may have initialised while the dynamic import was in flight.
  if (initialised) return;
  posthog = ph;

  // Session replay records the actual on-screen drawing (canvas pixels), so it
  // is gated behind its own explicit opt-in and stays off unless the user asked
  // for it — even though they've allowed usage analytics.
  const replay = getReplayConsent() === "granted";

  posthog.init(key, {
    api_host: "https://us.i.posthog.com",
    person_profiles: "identified_only",
    capture_pageview: true,
    capture_pageleave: true,
    respect_dnt: true,
    before_send: dropBenignBrowserNoise,
    disable_session_recording: !replay,
    session_recording: {
      // The drawing lives in a <canvas>, which rrweb does NOT capture from the
      // DOM — without this, replays show the cursor and dialogs but a blank
      // canvas. recordCanvas streams the pixels (at a throttled fps) so the
      // geometry is visible in session replays. Only takes effect when replay
      // consent is granted (otherwise recording is disabled above).
      captureCanvas: {
        recordCanvas: true,
        canvasFps: 4,
        canvasQuality: "0.6",
      },
    },
  });
  initialised = true;
  flushPendingErrors();
}

export function track(event: string, props?: Record<string, unknown>): void {
  if (!initialised || !posthog) return;
  posthog.capture(event, props);
}

/* ------------------------------------------------------------------------- *
 * Error capture
 *
 * Consent-gated exactly like `track()`: `captureError` no-ops until PostHog is
 * initialised, so an exception thrown before the user answers the banner (or by
 * a user who declined, or has DNT set) is dropped rather than queued. That is
 * deliberate — a stack trace can name a file the user opened, so it is analytics
 * data and lives behind the same gate, not outside it.
 * ------------------------------------------------------------------------- */

/**
 * Signatures already reported this session. The canvas render loop runs at
 * frame rate, so a single bad entity can throw 60×/second — without this, one
 * bug becomes thousands of identical events and the quota is gone in a minute.
 * Reporting the FIRST occurrence of each distinct signature keeps the signal.
 */
const seenErrors = new Set<string>();

/**
 * Hard cap on distinct signatures per session. A stack that varies every frame
 * (e.g. a coordinate baked into the message) would defeat the dedupe set above,
 * so this bounds the damage even then.
 */
const MAX_DISTINCT_ERRORS = 25;

let errorCaptureInstalled = false;

/** name + message + first stack frame — stable across repeats, distinct across bugs. */
function errorSignature(err: unknown): string {
  if (err instanceof Error) {
    const frame = err.stack?.split("\n")[1]?.trim() ?? "";
    return `${err.name}: ${err.message} @ ${frame}`;
  }
  return String(err);
}

/**
 * Report a caught exception. Safe to call from anywhere, including a `catch`
 * that must not itself throw — every failure path here is swallowed.
 *
 * `context` should carry only non-identifying facts (counts, enum values, which
 * operation was running). Never pass geometry, file contents or file paths.
 */
export function captureError(err: unknown, context?: Record<string, unknown>): void {
  try {
    // Dedupe ONCE, on the way in — before the send/buffer fork. Doing it here
    // rather than at send time is what bounds `pendingErrors`: a render loop
    // throwing at frame rate during startup adds one entry, not hundreds.
    const sig = errorSignature(err);
    if (seenErrors.has(sig)) return;
    if (seenErrors.size >= MAX_DISTINCT_ERRORS) return;
    seenErrors.add(sig);

    if (!initialised || !posthog) {
      // PostHog loads via dynamic import, so there is a window at startup where
      // analytics is on but the library is still in flight — exactly when the
      // worst errors (boot, document restore) happen. Hold those, and ONLY those:
      // a person who turned analytics off, or sends DNT, gets nothing buffered.
      if (analyticsOn() && !doNotTrack()) pendingErrors.push([err, context]);
      return;
    }

    posthog.captureException(err, context);
  } catch {
    /* analytics must never break the app it is measuring */
  }
}

/**
 * Errors caught while the PostHog import was still in flight. Bounded by the
 * dedupe in `captureError`, which runs before anything lands here.
 */
const pendingErrors: [unknown, Record<string, unknown> | undefined][] = [];

/**
 * Drain the startup buffer once PostHog is live. Sends directly rather than
 * re-entering `captureError`, whose dedupe has already accepted these and would
 * now reject them as repeats.
 */
function flushPendingErrors(): void {
  if (!posthog) return;
  for (const [err, context] of pendingErrors.splice(0, pendingErrors.length)) {
    try {
      posthog.captureException(err, context);
    } catch {
      /* analytics must never break the app it is measuring */
    }
  }
}

/**
 * Install global handlers for otherwise-unreported failures: exceptions that
 * escape to the window, and rejected promises nobody caught.
 *
 * Installed unconditionally at boot rather than on consent, because consent can
 * be granted mid-session and the handler is itself consent-gated — installing
 * early costs nothing and means the first error after a grant is still caught.
 * Idempotent.
 */
export function installErrorCapture(): void {
  if (errorCaptureInstalled) return;
  if (typeof window === "undefined") return;
  errorCaptureInstalled = true;

  window.addEventListener("error", (e: ErrorEvent) => {
    // The `error` event also fires for failed resource loads (<img>, <script>),
    // where there is no exception object and the target is an element, not the
    // window. Those are not crashes — reporting them as such would bury the
    // real ones.
    if (!e.error) return;
    captureError(e.error, { source: "window.error" });
  });

  window.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
    captureError(e.reason, { source: "unhandledrejection" });
  });
}

/** Whether the browser has Do Not Track set (exposed for the privacy dialog). */
export function isDoNotTrack(): boolean {
  return doNotTrack();
}

/**
 * Apply a consent choice, persisting it and reconciling the live PostHog
 * instance so the change takes effect without a reload:
 *   - turning analytics off opts out of capture and stops any recording;
 *   - turning it on initialises (first time) or opts back in;
 *   - replay (canvas capture) is started/stopped to match, and is only ever on
 *     when analytics is also on.
 * Do Not Track always wins: the choice is stored, but nothing is captured.
 */
async function applyConsent(analytics: boolean, replay: boolean): Promise<void> {
  writeConsent(CONSENT_KEY, analytics ? "granted" : "denied");
  writeConsent(REPLAY_CONSENT_KEY, analytics && replay ? "granted" : "denied");

  if (doNotTrack()) return;

  if (!analytics) {
    posthog?.stopSessionRecording?.();
    posthog?.opt_out_capturing?.();
    return;
  }

  if (!initialised) {
    // First opt-in: init reads the consent we just wrote (incl. replay gate).
    await initAnalytics();
    return;
  }

  posthog?.opt_in_capturing?.();
  if (replay) posthog?.startSessionRecording?.();
  else posthog?.stopSessionRecording?.();
}

/**
 * Record the user's choice; initialise immediately if they accepted.
 * `replay` is the separate, stricter opt-in for session replay (canvas capture)
 * and defaults to off — granting usage analytics never implies replay.
 */
export function grantConsent(replay = false): Promise<void> {
  return applyConsent(true, replay);
}

export function denyConsent(): Promise<void> {
  return applyConsent(false, false);
}

/** Set both consents at once (used by the Help → Privacy dialog). */
export function setConsentChoices(analytics: boolean, replay: boolean): Promise<void> {
  return applyConsent(analytics, replay);
}

/**
 * On startup: analytics is ON by default. PostHog starts unless the person has
 * turned it off (Help → Privacy & Analytics) or the browser sends Do Not Track.
 * There is no banner: asking on arrival was one more thing between a newcomer and
 * the app, and almost nobody said yes, so the data covered a handful of visitors.
 * Session replay is NOT part of the default; it stays off until turned on there.
 */
export async function startAnalytics(): Promise<void> {
  if (doNotTrack()) return; // never track
  if (!analyticsOn()) return;
  await initAnalytics();
}
