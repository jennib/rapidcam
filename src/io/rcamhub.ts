/**
 * Talking to rcamhub.com — opening a published design, and saving one to an
 * account.
 *
 * Two things make this simpler than it looks.
 *
 * There is no Supabase dependency and no token handling here. The hub's session
 * cookie is scoped to `.rcamhub.com`, so the browser already sends it with a
 * credentialed request from app.rcamhub.com — this app never reads, parses or
 * stores a session. Signing in happens on the hub; the only thing to handle is
 * a 401.
 *
 * And the app never writes to the hub's database. It posts a `.rcam` document to
 * an endpoint that validates it and renders the thumbnail server-side, because
 * those two rules are exactly what the hub cannot let a client decide. That is
 * why saving is a POST and not a direct insert.
 *
 * See rcamhub's README, "The rcam app, at app.rcamhub.com".
 */

import { normalizeRcam, type RcamFile } from "./fileio";

/**
 * Where the hub lives.
 *
 * Overridable for development against a local hub. Vite inlines the value at
 * build time, so production builds carry the literal.
 */
const HUB_ORIGIN: string =
  (import.meta.env?.VITE_RCAMHUB_ORIGIN as string | undefined) ?? "https://rcamhub.com";

/** The hub's origin, for linking to it from the app. */
export function hubOrigin(): string {
  return HUB_ORIGIN;
}

/** `username/slug`, as it appears in a hub URL. */
export interface HubRef {
  username: string;
  slug: string;
}

/**
 * Parse `jennib/v-carve-sign`.
 *
 * Both halves are checked against the shape the hub actually uses, and anything
 * else is refused. This is the reason the fragment carries a slug rather than a
 * URL: given a URL, this app would become a thing that fetches whatever address
 * a link tells it to, which is a favour to do nobody.
 */
export function parseHubRef(raw: string): HubRef | null {
  const parts = raw.split("/");
  if (parts.length !== 2) return null;
  const [username, slug] = parts.map((p) => p.trim().toLowerCase());
  if (!/^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/.test(username)) return null;
  if (!/^[a-z0-9][a-z0-9-]{0,78}[a-z0-9]$/.test(slug)) return null;
  return { username, slug };
}

/** The public URL of a design's document. */
export function hubDownloadUrl(ref: HubRef): string {
  return `${HUB_ORIGIN}/designs/${ref.username}/${ref.slug}/download`;
}

/** The design's page on the hub, for linking back. */
export function hubDesignUrl(ref: HubRef): string {
  return `${HUB_ORIGIN}/designs/${ref.username}/${ref.slug}`;
}

/**
 * Fetch a published design.
 *
 * Deliberately uncredentialed: a published design is public, the hub serves it
 * with `Access-Control-Allow-Origin: *`, and a wildcard is one of the reasons a
 * browser will not attach cookies. Nothing about the response depends on who is
 * asking, so nothing about the request should say.
 */
export async function openFromHub(ref: HubRef): Promise<RcamFile> {
  const res = await fetch(hubDownloadUrl(ref), { credentials: "omit" });
  if (res.status === 404) {
    throw new Error(`No design at ${ref.username}/${ref.slug} — it may have been removed.`);
  }
  if (!res.ok) throw new Error(`rcamhub returned ${res.status} fetching that design.`);
  // normalizeRcam applies the same upgrades as opening a local file, so a design
  // from the hub and one from disk arrive in identical shape.
  return normalizeRcam(await res.json());
}

/** Who the hub thinks you are, or null when signed out. */
export interface HubIdentity {
  username: string | null;
  displayName: string | null;
}

/**
 * Ask the hub who is signed in.
 *
 * Credentialed, so the shared cookie goes along. A 401 is the ordinary
 * signed-out answer, not an error worth surfacing — and a network failure is
 * treated the same way, because "cannot tell" and "not signed in" should lead to
 * the same, safe UI.
 */
export async function hubIdentity(): Promise<HubIdentity | null> {
  try {
    const res = await fetch(`${HUB_ORIGIN}/api/me`, { credentials: "include" });
    if (!res.ok) return null;
    return (await res.json()) as HubIdentity;
  } catch {
    return null;
  }
}

export interface SaveToHubInput {
  file: RcamFile;
  /** `username/slug` of the design this was derived from, if any. */
  remixOf?: string | null;
  title: string;
  category: string;
  license: string;
  summary?: string;
  tags?: string[];
  /** Defaults to a draft. Publishing is a separate decision. */
  publish?: boolean;
}

export type SaveToHubResult =
  | { ok: true; url: string; username: string; slug: string }
  | { ok: false; signedOut: true }
  | { ok: false; signedOut?: false; error: string; details?: string[] };

/**
 * Save the current design to a rcamhub account.
 *
 * `credentials: "include"` is what carries the session; the hub names this
 * origin in its CORS allow-list and sets Allow-Credentials, which is the pair
 * that makes a credentialed cross-origin request legal at all.
 *
 * Signed out is returned as its own case rather than an error string, because
 * the caller's response to it is different: offer a way to sign in, not an
 * apology.
 */
export async function saveToHub(input: SaveToHubInput): Promise<SaveToHubResult> {
  let res: Response;
  try {
    res = await fetch(`${HUB_ORIGIN}/api/designs`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rcam: input.file,
        title: input.title,
        summary: input.summary ?? "",
        category: input.category,
        license: input.license,
        tags: input.tags ?? [],
        publish: input.publish === true,
        // A reference, never an id: the hub resolves it, re-reads that design
        // through this session, and re-checks the licence rules. Sending it is
        // asking, not telling.
        remixOf: input.remixOf ?? null,
      }),
    });
  } catch {
    return { ok: false, error: "Could not reach rcamhub.com. Check your connection." };
  }

  if (res.status === 401) return { ok: false, signedOut: true };

  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* A non-JSON body is handled by the status check below. */
  }

  if (!res.ok) {
    return {
      ok: false,
      error: typeof body.error === "string" ? body.error : `rcamhub returned ${res.status}.`,
      details: Array.isArray(body.details) ? (body.details as string[]) : undefined,
    };
  }

  return {
    ok: true,
    url: String(body.url ?? ""),
    username: String(body.username ?? ""),
    slug: String(body.slug ?? ""),
  };
}

export interface HubVocabularies {
  categories: { slug: string; label: string }[];
  licenses: { id: string; label: string; commercial: boolean }[];
  /** Present when asked about a remix. Absent for an ordinary save. */
  remixOf?: { title: string; license: string; remixable: boolean };
}

/**
 * The categories and licences the hub accepts.
 *
 * Fetched rather than kept here. The hub owns these lists and enforces them with
 * a foreign key, and the two projects are separate repositories — so a copy in
 * this file could not be held to the hub's by any test, and would drift into
 * offering a category that saving then rejects.
 *
 * Returns null on failure so the caller can say "could not reach rcamhub"
 * rather than showing an empty dropdown that looks like the hub has no
 * categories.
 */
export async function hubVocabularies(remixOf?: string | null): Promise<HubVocabularies | null> {
  // With a parent, the hub returns only the licences a remix of it may carry.
  // Asking rather than deciding: the compatibility rules are a decision table
  // over licence flags, and a copy of them here would drift into offering a
  // licence the hub then refuses — which is the failure this endpoint exists to
  // prevent for categories already.
  const url = remixOf
    ? `${HUB_ORIGIN}/api/vocabularies?remixOf=${encodeURIComponent(remixOf)}`
    : `${HUB_ORIGIN}/api/vocabularies`;
  try {
    const res = await fetch(url, { credentials: "omit" });

    // The parent is gone, unpublished, or never existed. Fall back to an
    // ordinary save: the document in front of the person is still theirs to
    // publish, and there is no longer a design to attribute it to.
    if (res.status === 404 && remixOf) return hubVocabularies(null);

    if (!res.ok) return null;
    const body = (await res.json()) as HubVocabularies;
    if (!Array.isArray(body.categories) || !Array.isArray(body.licenses)) return null;
    if (body.categories.length === 0) return null;

    // An empty licence list means "broken" for an ordinary save and "this may
    // not be remixed" for a remix — the same shape, opposite meanings. Only the
    // first is a failure.
    if (body.licenses.length === 0 && !body.remixOf) return null;

    return body;
  } catch {
    return null;
  }
}

/** Where to send someone who needs to sign in, returning here afterwards. */
export function hubSignInUrl(): string {
  return `${HUB_ORIGIN}/login`;
}

export type SignInResult =
  | { ok: true; identity: HubIdentity }
  /** The browser refused the popup. The caller should offer a plain link. */
  | { ok: false; reason: "blocked" }
  /** They closed the window without signing in. */
  | { ok: false; reason: "cancelled" }
  /** Nothing happened for long enough that waiting stopped being useful. */
  | { ok: false; reason: "timeout" };

/** How long to keep asking before giving up on a window nobody is using. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const SIGN_IN_POLL_MS = 1500;

/**
 * Sign in to the hub without leaving the app.
 *
 * The popup loads the hub's OWN login page, which is the whole point: this app
 * never sees a password, never stores a token, and Google sign-in keeps working
 * because nothing here has to reimplement it. Putting an email-and-password form
 * in a CAD app would spread credential handling to a second origin to save one
 * window.
 *
 * Nothing is posted back from the popup either, and it does not need to be. The
 * hub's session cookie is scoped to `.rcamhub.com`, so the moment the hub sets
 * it, a credentialed request from this origin carries it — which makes "are they
 * signed in yet?" a question to ask `/api/me`, not a message to listen for. That
 * also means this needs no cooperating page on the hub, no postMessage origin
 * check, and no shared secret.
 *
 * `window.open` is the first thing that happens, before any `await`, because a
 * popup opened after the call stack returns to the browser is a popup blocked.
 * An async function's body runs synchronously up to its first await, so calling
 * this straight from a click handler keeps the user gesture intact.
 */
export async function signInToHub(): Promise<SignInResult> {
  const popup = window.open(
    hubSignInUrl(),
    "rcamhub-signin",
    "popup=yes,width=520,height=700",
  );
  if (!popup) return { ok: false, reason: "blocked" };

  const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, SIGN_IN_POLL_MS));

    const identity = await hubIdentity();
    if (identity) {
      popup.close();
      return { ok: true, identity };
    }

    // `closed` is readable across origins, and closing a window this script
    // opened is permitted — neither needs access to the hub's document.
    if (popup.closed) {
      // One last look before calling it a cancellation: signing in and closing
      // the window yourself is a perfectly ordinary thing to do, and it would
      // otherwise read as giving up.
      const late = await hubIdentity();
      return late ? { ok: true, identity: late } : { ok: false, reason: "cancelled" };
    }
  }

  popup.close();
  return { ok: false, reason: "timeout" };
}
