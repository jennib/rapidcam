/**
 * Talking to rcamhub.com — opening a published design, and saving one to an
 * account.
 *
 * Two ways to be signed in, and the order matters. With an OAuth token
 * (io/hubAuth.ts), every request carries `Authorization: Bearer` — that is what
 * works from rapidcam.app and the desktop app, where the hub's cookie is a
 * third-party cookie Safari and Firefox refuse to send. Without one, requests
 * fall back to the hub's `.rcamhub.com` session cookie, which only works while
 * the app is served from inside rcamhub.com (app.rcamhub.com). The fallback is
 * what keeps saving working through the move; once the app has left
 * rcamhub.com it simply finds no cookie and reads as signed out. Signing IN is
 * OAuth only ({@link signInToHub}).
 *
 * And the app never writes to the hub's database. It posts a `.rcam` document to
 * an endpoint that validates it and renders the thumbnail server-side, because
 * those two rules are exactly what the hub cannot let a client decide. That is
 * why saving is a POST and not a direct insert.
 *
 * See rcamhub's README, "The RapidCAM app, at rapidcam.app".
 */

import { normalizeRcam, type RcamFile } from "./fileio";
import { hubFetch, loadTokens, signInWithOAuth } from "./hubAuth";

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
 * Whether this page could carry the hub's `.rcamhub.com` cookie at all: served
 * from rcamhub.com itself, or local development (which the hub allows
 * credentials from). From rapidcam.app or the desktop app's `app://rapidcam`
 * the hub refuses credentials outright, so trying only fails CORS — a console
 * error on every open of the save dialog, found by driving the desktop app.
 */
export function cookieCanReachHub(host = location.hostname): boolean {
  return (
    host === "rcamhub.com" ||
    host.endsWith(".rcamhub.com") ||
    host === "localhost" ||
    host === "127.0.0.1"
  );
}

/**
 * A request to one of the hub's app endpoints, as whoever is signed in: with the
 * OAuth token when there is one, otherwise with the `.rcamhub.com` cookie where
 * that can work. Anywhere else, no token means signed out — answered here, as
 * the 401 the hub would give, without a request that cannot succeed.
 */
function hubRequest(url: string, init: RequestInit = {}): Promise<Response> {
  if (loadTokens()) return hubFetch(url, init);
  if (!cookieCanReachHub()) return Promise.resolve(new Response(null, { status: 401 }));
  return fetch(url, { ...init, credentials: "include" });
}

/**
 * Ask the hub who is signed in.
 *
 * With the token, or the shared cookie (see {@link hubRequest}). A 401 is the ordinary
 * signed-out answer, not an error worth surfacing — and a network failure is
 * treated the same way, because "cannot tell" and "not signed in" should lead to
 * the same, safe UI.
 */
export async function hubIdentity(): Promise<HubIdentity | null> {
  try {
    const res = await hubRequest(`${HUB_ORIGIN}/api/me`);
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
 * Signed in by token or cookie ({@link hubRequest}). The hub names this origin
 * in its CORS allow-list either way; the cookie path additionally needs
 * Allow-Credentials, which the hub grants only to origins inside rcamhub.com.
 *
 * Signed out is returned as its own case rather than an error string, because
 * the caller's response to it is different: offer a way to sign in, not an
 * apology.
 */
export async function saveToHub(input: SaveToHubInput): Promise<SaveToHubResult> {
  let res: Response;
  const payloadFile: RcamFile = {
    ...input.file,
    name: input.title.trim() || input.file.name,
  };
  try {
    res = await hubRequest(`${HUB_ORIGIN}/api/designs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rcam: payloadFile,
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

/**
 * One of YOUR designs on the hub, as far as the app needs to know it to save the
 * open document back over it as a new version.
 *
 * `version` is the newest version this app has seen, and is sent back as
 * `baseVersion` so the hub can refuse a save that would replace a version saved
 * from somewhere else since.
 */
export interface OwnedHubDesign {
  username: string;
  slug: string;
  title: string;
  /** draft | unlisted | published, as the hub reports it. */
  status: string;
  version: number;
}

const OWNED_STATUSES = ["draft", "unlisted", "published"];

/**
 * An {@link OwnedHubDesign} from something that was STORED — read back, so not
 * trusted: only a whole, well-formed link comes out, and anything else is null.
 *
 * "Null" is the safe answer everywhere it is used: with no link the next Save is a
 * new design (a visible, harmless duplicate), where a wrong link could write over a
 * design the open document has nothing to do with. So it is strict. The username
 * and slug must be exactly what the hub allows (the same check as a `#hub=` link,
 * and unchanged by it — a stored `Jenni` is not the `jenni` it would normalise to),
 * the version a whole number from 1; the title and status, which only describe, are
 * given safe values rather than failing the lot.
 */
export function readOwnedDesign(raw: unknown): OwnedHubDesign | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.username !== "string" || typeof r.slug !== "string") return null;
  const ref = parseHubRef(`${r.username}/${r.slug}`);
  if (!ref || ref.username !== r.username || ref.slug !== r.slug) return null;
  if (typeof r.version !== "number" || !Number.isInteger(r.version) || r.version < 1) return null;
  return {
    username: ref.username,
    slug: ref.slug,
    title: typeof r.title === "string" && r.title.trim() ? r.title.slice(0, 200) : ref.slug,
    status: typeof r.status === "string" && OWNED_STATUSES.includes(r.status) ? r.status : "draft",
    version: r.version,
  };
}

export interface MyDesignSummary {
  slug: string;
  title: string;
  status: string;
  updatedAt: string;
  /** Hub-rendered SVG, or null. Show it as an image, never as markup. */
  thumbnailSvg: string | null;
}

export type MyDesignsResult =
  | { ok: true; username: string | null; designs: MyDesignSummary[] }
  /** Not signed in. Expected, not an error. */
  | { ok: false; reason: "signed-out" }
  /** The hub is older than this app and has no such endpoint (it answers 405/404).
   *  Callers hide the feature rather than show a failure. */
  | { ok: false; reason: "unavailable" }
  | { ok: false; reason: "error" };

/**
 * The signed-in author's own designs, newest first.
 *
 * Asks for `limit` rows, not "all": each carries an SVG thumbnail, and the
 * start screen shows five.
 */
export async function listMyDesigns(limit = 5): Promise<MyDesignsResult> {
  let res: Response;
  try {
    res = await hubRequest(`${HUB_ORIGIN}/api/designs?limit=${Math.max(1, Math.floor(limit))}`);
  } catch {
    return { ok: false, reason: "error" };
  }
  if (res.status === 401) return { ok: false, reason: "signed-out" };
  // The route used to be POST-only; an older hub answers a GET with 405.
  if (res.status === 405 || res.status === 404) return { ok: false, reason: "unavailable" };
  if (!res.ok) return { ok: false, reason: "error" };

  try {
    const body = (await res.json()) as { username?: unknown; designs?: unknown };
    if (!Array.isArray(body.designs)) return { ok: false, reason: "error" };
    const designs: MyDesignSummary[] = [];
    for (const d of body.designs) {
      if (typeof d !== "object" || d === null) continue;
      const r = d as Record<string, unknown>;
      // A row without a slug or title cannot be opened or shown; skip it rather
      // than render a blank line that does nothing when clicked.
      if (typeof r.slug !== "string" || typeof r.title !== "string") continue;
      designs.push({
        slug: r.slug,
        title: r.title,
        status: typeof r.status === "string" ? r.status : "draft",
        updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
        thumbnailSvg: typeof r.thumbnailSvg === "string" ? r.thumbnailSvg : null,
      });
    }
    return {
      ok: true,
      username: typeof body.username === "string" ? body.username : null,
      designs,
    };
  } catch {
    return { ok: false, reason: "error" };
  }
}

export type OpenMyDesignResult =
  | { ok: true; file: RcamFile; design: OwnedHubDesign }
  | { ok: false; reason: "signed-out" | "not-found" | "error"; message: string };

/**
 * Open one of your own designs, drafts included.
 *
 * Not {@link openFromHub}: that is the public download, which refuses a draft
 * and counts every fetch as a download. This is the signed-in read, which does
 * neither, and returns the version to save back against.
 */
export async function openMyDesign(slug: string): Promise<OpenMyDesignResult> {
  let res: Response;
  try {
    res = await hubRequest(`${HUB_ORIGIN}/api/designs/${encodeURIComponent(slug)}`);
  } catch {
    return { ok: false, reason: "error", message: "Could not reach rcamhub.com. Check your connection." };
  }
  if (res.status === 401) {
    return { ok: false, reason: "signed-out", message: "Sign in to rcamhub to open your designs." };
  }
  if (res.status === 404) {
    return {
      ok: false,
      reason: "not-found",
      message: "That design is no longer on your rcamhub account.",
    };
  }
  if (!res.ok) {
    return { ok: false, reason: "error", message: `rcamhub returned ${res.status} opening that design.` };
  }

  try {
    const body = (await res.json()) as Record<string, unknown>;
    if (typeof body.slug !== "string" || typeof body.rcam !== "object" || body.rcam === null) {
      return { ok: false, reason: "error", message: "rcamhub sent something that is not a design." };
    }
    return {
      ok: true,
      // The same upgrades as opening a local file or a public design, so all three
      // arrive in one shape.
      file: normalizeRcam(body.rcam),
      design: {
        username: typeof body.username === "string" ? body.username : "",
        slug: body.slug,
        title: typeof body.title === "string" ? body.title : body.slug,
        status: typeof body.status === "string" ? body.status : "draft",
        version: typeof body.version === "number" && body.version >= 1 ? body.version : 1,
      },
    };
  } catch {
    return { ok: false, reason: "error", message: "rcamhub sent something that is not a design." };
  }
}

export interface UpdateMyDesignInput {
  slug: string;
  file: RcamFile;
  /** The version this document was opened or last saved as. */
  baseVersion: number;
  status?: string;
  changelog?: string;
}

export type UpdateMyDesignResult =
  | { ok: true; version: number | null; url: string }
  | { ok: false; kind: "signed-out" }
  /** A newer version exists: it was saved after this one was opened. */
  | { ok: false; kind: "conflict"; latestVersion: number | null; error: string }
  /** The design is gone or no longer yours. */
  | { ok: false; kind: "gone" }
  | { ok: false; kind: "error"; error: string; details?: string[] };

/**
 * Save the open document as a new version of one of your own designs.
 *
 * The hub keeps the title, category, licence and tags as they are — those are
 * edited on rcamhub — and takes only the file, the status and a note.
 */
export async function updateMyDesign(input: UpdateMyDesignInput): Promise<UpdateMyDesignResult> {
  let res: Response;
  try {
    res = await hubRequest(`${HUB_ORIGIN}/api/designs/${encodeURIComponent(input.slug)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rcam: input.file,
        baseVersion: input.baseVersion,
        ...(input.status ? { status: input.status } : {}),
        ...(input.changelog?.trim() ? { changelog: input.changelog.trim() } : {}),
      }),
    });
  } catch {
    return { ok: false, kind: "error", error: "Could not reach rcamhub.com. Check your connection." };
  }

  if (res.status === 401) return { ok: false, kind: "signed-out" };
  if (res.status === 404) return { ok: false, kind: "gone" };

  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* A non-JSON body is handled by the status checks below. */
  }

  if (res.status === 409) {
    return {
      ok: false,
      kind: "conflict",
      latestVersion: typeof body.latestVersion === "number" ? body.latestVersion : null,
      error: typeof body.error === "string" ? body.error : "A newer version exists.",
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      kind: "error",
      error: typeof body.error === "string" ? body.error : `rcamhub returned ${res.status}.`,
      details: Array.isArray(body.details) ? (body.details as string[]) : undefined,
    };
  }

  return {
    ok: true,
    version: typeof body.version === "number" ? body.version : null,
    url: String(body.url ?? ""),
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

export type SignInResult =
  | { ok: true; identity: HubIdentity }
  /** The browser refused the popup. Only allowing pop-ups fixes it — a plain
   *  link to the hub would sign them in THERE and give this app no token. */
  | { ok: false; reason: "blocked" }
  /** This address is not registered with the OAuth client, so no window was opened:
   *  Supabase would have answered it with a bare `invalid redirect_uri` page. */
  | { ok: false; reason: "unregistered-origin" }
  /** They closed the window without signing in. */
  | { ok: false; reason: "cancelled" }
  /** Nothing happened for long enough that waiting stopped being useful. */
  | { ok: false; reason: "timeout" }
  /** They pressed "Not now" on the hub's consent page. */
  | { ok: false; reason: "denied" }
  /** The OAuth exchange failed; `message` says how. */
  | { ok: false; reason: "error"; message: string };

/**
 * Sign in to the hub without leaving the app: OAuth 2.1 + PKCE through a popup
 * (io/hubAuth.ts), then ask the hub who that is.
 *
 * The popup shows the hub's OWN login and consent pages, so this app never sees
 * a password and Google sign-in keeps working without being reimplemented here.
 * What it gets back is a token, which — unlike the `.rcamhub.com` cookie this
 * used to wait for — works from rapidcam.app, in Safari and Firefox, and in the
 * desktop app.
 *
 * MUST be called straight from a click handler: signInWithOAuth opens the popup
 * before its first `await`, and one `await` above it here would spend the user
 * gesture and let the popup blocker eat the window.
 */
export async function signInToHub(): Promise<SignInResult> {
  const result = await signInWithOAuth();
  if (!result.ok) return result;
  const identity = await hubIdentity();
  return identity
    ? { ok: true, identity }
    : {
        ok: false,
        reason: "error",
        message: "Signed in, but rcamhub did not recognise the account.",
      };
}
