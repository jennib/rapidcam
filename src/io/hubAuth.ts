/**
 * Signing in to rcamhub with OAuth, so the app can leave rcamhub.com.
 *
 * WHY THIS EXISTS. The app used to live at app.rcamhub.com and rode the hub's
 * session cookie, which is scoped to `.rcamhub.com`. From rapidcam.app — or the
 * desktop app's `app://rapidcam` — that cookie is a THIRD-PARTY cookie, and
 * Safari and Firefox refuse to send it. So the app now signs in the way any
 * third-party app does: OAuth 2.1 authorization code + PKCE against Supabase
 * Auth (the hub's auth server), with the hub's /oauth/consent page asking the
 * user to approve. What comes back is an access token the app attaches itself,
 * which works from any origin.
 *
 * THE FLOW
 *   1. A popup opens (synchronously, inside the click — see `signInWithOAuth`).
 *   2. It goes to Supabase's authorize endpoint → the hub's login if needed →
 *      the consent page → back to `redirectUri()` with `?code=…&state=…`.
 *   3. That page is this app booting in the popup. `consumeOAuthCallback()`
 *      runs first thing in main.ts, relays the query to the opener over a
 *      BroadcastChannel, and closes the popup. (Not `window.opener`: a
 *      Cross-Origin-Opener-Policy anywhere on the way severs it. A same-origin
 *      channel cannot be severed that way.) The desktop app never loads the
 *      redirect page at all — its main process catches the navigation and hands
 *      the query over (`rcamDesktop.onOAuthCallback`).
 *   4. The opener checks `state`, then trades the code + its PKCE verifier for
 *      tokens. The verifier lives only in the opener's memory; the relay
 *      carries nothing useful without it.
 *
 * WHAT IS STORED. The access and refresh tokens, in localStorage under
 * `StorageKeys.hubAuth`. That is the standard trade for a browser app with no
 * server of its own: script on this origin can read them, which is why the CSP
 * and the absence of third-party script matter. The refresh token ROTATES —
 * every refresh returns a new one, and the old one is dead — so it is replaced
 * on every use, and a refresh is single-flight so two callers cannot race and
 * burn it.
 *
 * THE COOKIE IS STILL A FALLBACK for REQUESTS (io/rcamhub.ts `hubRequest`):
 * without stored tokens they go out with the `.rcamhub.com` cookie, which keeps
 * someone already signed in on app.rcamhub.com signed in through the move.
 * Signing IN is OAuth only.
 */

import { StorageKeys } from "../core/storageKeys";
import { desktopBridge } from "./desktopBridge";

// Written as literal `import.meta.env.X` on purpose (as io/rcamhub.ts does):
// that exact form is what Vite inlines at build time and what vitest's
// stubEnv reaches. Read through a cast, the tests' values never arrived.

/** Supabase project URL — public; the hub ships the same value to every browser. */
const SUPABASE_URL: string =
  (import.meta.env?.VITE_SUPABASE_URL as string | undefined) ??
  "https://kwppgbnlorfoogchthls.supabase.co";

/**
 * The OAuth client id Supabase assigned to RapidCAM (Authentication → OAuth Apps
 * on the production project). Public — it is in every authorize URL — so it is
 * written here rather than kept in a deployment setting that could go missing.
 * Its registered redirect URIs are {@link SIGN_IN_ORIGINS} (checked against
 * production 2026-10-05: each answers /authorize with a 302). A new origin also
 * needs an entry in the HUB's CORS allow-list (rcamhub `lib/cors.ts`,
 * TOKEN_APP_ORIGINS): without it sign-in succeeds and then reads "rcamhub did
 * not recognise the account".
 */
const CLIENT_ID: string =
  (import.meta.env?.VITE_RAPIDCAM_OAUTH_CLIENT_ID as string | undefined) ??
  "8b3a2419-a5ae-468c-b7e0-28b4b4461902";

/**
 * The origins whose `<origin>/` is registered as a redirect URI on that client
 * (Supabase dashboard → Authentication → OAuth Apps). A COPY of that setting, so
 * adding an origin there means adding it here too; a probe settles which is right
 * (`GET <supabase>/auth/v1/oauth/authorize?...&redirect_uri=<origin>/`: 302 =
 * registered, 400 `invalid redirect_uri` = not).
 *
 * `next.rapidcam.app` is staging, the `main` branch's deploy. Every other Vercel
 * address (a deployment's own URL, a branch preview) is NOT registered and cannot
 * be: Supabase matches the URI exactly, and a wildcard would hand sign-in codes
 * to any app on that host.
 */
export const SIGN_IN_ORIGINS: readonly string[] = [
  "https://rapidcam.app",
  "https://next.rapidcam.app",
  "https://app.rcamhub.com",
  "http://localhost:5173",
];

/**
 * Can sign-in to rcamhub work from here? The desktop app always can (it asks for
 * rapidcam.app's own redirect URI, see {@link redirectUri}); a browser can only
 * from a registered origin.
 *
 * Anywhere else Supabase answers /authorize with a bare `invalid redirect_uri`
 * JSON page IN THE POPUP. That page is another origin, so the app cannot read it,
 * and the person cannot act on it. Asked before the window is opened instead.
 */
export function hubSignInAvailableHere(origin: string = location.origin): boolean {
  return Boolean(desktopBridge()) || SIGN_IN_ORIGINS.includes(origin);
}

/**
 * Where the desktop app says the code should go. Never actually loaded: the
 * main process intercepts the navigation. It is the web app's own redirect URI,
 * so the one registered URI serves both.
 */
export const DESKTOP_REDIRECT_URI = "https://rapidcam.app/";

const CHANNEL = "rapidcam-oauth";

/** Refresh this long before the access token actually expires. */
const EXPIRY_SLACK_MS = 60_000;

/** The redirect URI for this runtime. Must match one registered on the client EXACTLY. */
export function redirectUri(): string {
  return desktopBridge() ? DESKTOP_REDIRECT_URI : `${location.origin}/`;
}

// ─── PKCE ─────────────────────────────────────────────────────────────────────

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes → a 43-character verifier, the RFC 7636 recommendation. */
export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** S256 challenge for a verifier: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function authorizeUrl(challenge: string, state: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  return `${SUPABASE_URL}/auth/v1/oauth/authorize?${q}`;
}

// ─── Token storage ────────────────────────────────────────────────────────────

export interface HubTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
}

export function loadTokens(): HubTokens | null {
  try {
    const raw = localStorage.getItem(StorageKeys.hubAuth);
    if (!raw) return null;
    const t = JSON.parse(raw) as Partial<HubTokens>;
    if (typeof t.accessToken !== "string" || typeof t.refreshToken !== "string") return null;
    return {
      accessToken: t.accessToken,
      refreshToken: t.refreshToken,
      expiresAt: Number(t.expiresAt) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Fired on `window` when the app becomes signed in to rcamhub or signed out of it.
 *
 * Not on a token REFRESH (the tokens rotate about hourly and nothing about who is
 * signed in has changed), which is why saveTokens compares before it writes. What
 * listens: the hub pill, which shows who you are, and the start screen's rcamhub
 * tab. Both would otherwise keep showing the state from when they were drawn.
 */
export const HUB_AUTH_CHANGED = "rcam:hub-auth-changed";

function saveTokens(t: HubTokens | null): void {
  let wasSignedIn = false;
  try {
    wasSignedIn = localStorage.getItem(StorageKeys.hubAuth) !== null;
    if (t) localStorage.setItem(StorageKeys.hubAuth, JSON.stringify(t));
    else localStorage.removeItem(StorageKeys.hubAuth);
  } catch {
    // Storage refused (private mode, quota): the session lasts as long as the
    // page, which is still a working sign-in.
  }
  if (wasSignedIn !== Boolean(t) && typeof window !== "undefined") {
    window.dispatchEvent(new Event(HUB_AUTH_CHANGED));
  }
}

/** Forget the tokens. The grant itself is revoked from the hub's account page. */
export function signOutOfHub(): void {
  saveTokens(null);
}

/**
 * The token endpoint ANSWERED and refused the grant: a 400 or 401 (invalid_grant,
 * expired, revoked). The only answer that signs the user out.
 *
 * Everything else is NOT a refusal, and proves nothing about the tokens: a network
 * failure (fetch rejects), a 429 or a 5xx (the endpoint is having a bad minute), a
 * reply without tokens. A machine in a workshop with no signal, or a rate limit hit
 * while refreshing, is not signed out — those throw a plain Error and keep them.
 */
export class TokenRefused extends Error {}

async function tokenRequest(body: Record<string, string>): Promise<HubTokens> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: CLIENT_ID }),
    credentials: "omit",
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const why = String(json.error_description ?? json.msg ?? json.error ?? res.status);
  if (res.status === 400 || res.status === 401) {
    throw new TokenRefused(`rcamhub sign-in failed: ${why}`);
  }
  if (!res.ok || typeof json.access_token !== "string" || typeof json.refresh_token !== "string") {
    throw new Error(`rcamhub sign-in failed: ${why}`);
  }
  const expiresIn = Number(json.expires_in) || 3600;
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

let refreshing: Promise<HubTokens | null> | null = null;

/**
 * Trade the refresh token for a new pair. Single-flight: the refresh token
 * rotates, so two concurrent refreshes would have the second present a token
 * the first has just killed — and sign the user out for no reason.
 *
 * A REFUSED refresh (400 or 401: revoked on the hub, or expired) clears the
 * tokens: the user is signed out, which is the truth. Anything else keeps them —
 * a network failure, a 429, a 5xx — and the next attempt, once the connection or
 * the endpoint is back, may well succeed.
 *
 * Two TABS can still refresh at once; Supabase's refresh-token reuse interval
 * (10 s by default) accepts the just-rotated token for that window, which is
 * what keeps the loser of that race signed in.
 */
export function refreshTokens(): Promise<HubTokens | null> {
  if (refreshing) return refreshing;
  const current = loadTokens();
  if (!current) return Promise.resolve(null);
  refreshing = tokenRequest({ grant_type: "refresh_token", refresh_token: current.refreshToken })
    .then((t) => {
      saveTokens(t);
      return t;
    })
    .catch((e) => {
      if (e instanceof TokenRefused) saveTokens(null);
      return null;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** A usable access token, refreshing first if it is about to expire. Null when signed out. */
export async function accessToken(): Promise<string | null> {
  const t = loadTokens();
  if (!t) return null;
  if (t.expiresAt - EXPIRY_SLACK_MS > Date.now()) return t.accessToken;
  return (await refreshTokens())?.accessToken ?? null;
}

/**
 * `fetch` to the hub as the signed-in user. Attaches the bearer token and, on a
 * 401 — expired early, or revoked — refreshes once and retries once. A second
 * 401 is returned as it is: the caller's signed-out path handles it.
 */
export async function hubFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string) =>
    fetch(url, {
      ...init,
      credentials: "omit",
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
    });
  const token = await accessToken();
  if (!token) return new Response(null, { status: 401 });
  const res = await send(token);
  if (res.status !== 401) return res;
  const fresh = await refreshTokens();
  return fresh ? send(fresh.accessToken) : res;
}

// ─── The popup and its callback ──────────────────────────────────────────────

/**
 * Run in the popup, FIRST THING in main.ts. If this page load is the OAuth
 * redirect, hand the query to the opener and close; returns true so main.ts
 * stops before booting the editor inside a popup.
 *
 * Recognised by `state` plus `code` or `error` in the query — the shape only an
 * authorization response has. The app's own links use the fragment (`#d=`,
 * `#hub=`), never the query, so an ordinary visit cannot trip this.
 */
export function consumeOAuthCallback(): boolean {
  const q = new URLSearchParams(location.search);
  if (!q.has("state") || !(q.has("code") || q.has("error"))) return false;
  try {
    const ch = new BroadcastChannel(CHANNEL);
    ch.postMessage({ search: location.search });
    ch.close();
  } catch {
    // No BroadcastChannel: the opener's popup-closed check reports a cancel.
  }
  // Scrub the one-time code from this window's history either way.
  history.replaceState(null, "", location.pathname);
  window.close();
  // If the window could not close itself (not script-opened after all), say so
  // rather than leaving a blank page that looks broken.
  document.body.textContent = "Signed in — you can close this window and return to RapidCAM.";
  return true;
}

export type OAuthSignInResult =
  | { ok: true }
  | {
      ok: false;
      reason: "blocked" | "cancelled" | "timeout" | "denied" | "unregistered-origin";
    }
  | { ok: false; reason: "error"; message: string };

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** Wait for the redirect's query string, from whichever relay this runtime uses. */
function waitForCallback(popup: Window): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      ch?.close();
      unsubscribe?.();
      resolve(v);
    };
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(CHANNEL);
      ch.onmessage = (e) => finish(String((e.data as { search?: unknown })?.search ?? ""));
    } catch {
      ch = null;
    }
    const unsubscribe = desktopBridge()?.onOAuthCallback?.((search) => finish(search));
    // Closed without an answer. Checked on an interval because there is no
    // event for it; `closed` is readable across origins.
    const poll = setInterval(() => {
      if (popup.closed) setTimeout(() => finish(null), 400);
    }, 500);
    const timer = setTimeout(() => finish("timeout"), SIGN_IN_TIMEOUT_MS);
  });
}

/**
 * Sign in to rcamhub. MUST be called synchronously from a click handler: the
 * popup is opened before the first `await`, because a window opened after the
 * call stack returns to the browser is a blocked popup. It opens blank and is
 * pointed at the authorize URL once the PKCE challenge (async) is ready.
 */
export async function signInWithOAuth(): Promise<OAuthSignInResult> {
  // Before the popup, and still synchronous: nothing here spends the click.
  if (!hubSignInAvailableHere()) return { ok: false, reason: "unregistered-origin" };
  const popup = window.open("about:blank", "rapidcam-signin", "popup=yes,width=520,height=720");
  if (!popup) return { ok: false, reason: "blocked" };

  const verifier = randomToken();
  const state = randomToken(16);
  try {
    popup.location.href = authorizeUrl(await pkceChallenge(verifier), state);
  } catch (e) {
    popup.close();
    return { ok: false, reason: "error", message: (e as Error).message };
  }

  const search = await waitForCallback(popup);
  if (!popup.closed) popup.close();
  if (search === null) return { ok: false, reason: "cancelled" };
  if (search === "timeout") return { ok: false, reason: "timeout" };

  const q = new URLSearchParams(search);
  // A response to some OTHER sign-in (a stale popup, another tab) is ignored,
  // never exchanged: `state` is what ties the answer to this question.
  if (q.get("state") !== state)
    return {
      ok: false,
      reason: "error",
      message: "Sign-in response did not match this request. Try again.",
    };
  if (q.get("error")) {
    return q.get("error") === "access_denied"
      ? { ok: false, reason: "denied" }
      : {
          ok: false,
          reason: "error",
          message: q.get("error_description") ?? String(q.get("error")),
        };
  }
  const code = q.get("code");
  if (!code) return { ok: false, reason: "error", message: "No authorization code came back." };

  try {
    saveTokens(
      await tokenRequest({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri(),
        code_verifier: verifier,
      }),
    );
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: "error", message: (e as Error).message };
  }
}
