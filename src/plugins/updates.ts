/**
 * Where plugins come from besides a picked file: the curated list, and newer
 * releases of a plugin already installed.
 *
 * THE LIST is `public/plugins/index.json`, served with the app. Every entry pins
 * one exact file: its URL, version and SHA-256. A listed plugin is installed and
 * updated only to that file, and a download whose hash differs is refused, so
 * what was reviewed is what runs. Official plugins live beside the list
 * (`/plugins/…`); community ones are fetched from jsDelivr at a release tag
 * (`https://cdn.jsdelivr.net/gh/owner/repo@tag/…`), an immutable address.
 * Getting onto the list is a pull request that adds an entry.
 *
 * A PLUGIN NOT ON THE LIST that names its `repository` is offered that repo's
 * latest GitHub release: the API says which tag is latest, and the file is
 * `plugin.js` at that tag, through jsDelivr. (GitHub's own release downloads
 * send no CORS header, so a page cannot read them; the API and jsDelivr can be.)
 * There is no hash to check for those; the file still goes through the same
 * sandboxed install check, and must carry the plugin's id and the release's
 * version.
 *
 * Nothing here installs anything by itself. It finds what is newer; the user
 * clicks Update, and the install path asks before replacing.
 */

import { StorageKeys } from "../core/storageKeys";
import { isNewerVersion } from "../../electron/version";
import { PLUGIN_ID, REPOSITORY } from "./definition";
import type { StoredPlugin } from "./store";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** One plugin on the curated list. */
export interface CatalogEntry {
  id: string;
  name: string;
  author: string;
  description: string;
  tier: "official" | "community";
  version: string;
  /** Absolute, resolved against the list's own address. */
  url: string;
  sha256: string;
  repository?: string;
}

export class CatalogError extends Error {}

/** The list: this site's copy on the web; the website's from the desktop app, so it is never a release behind. */
export function catalogUrl(): string {
  const web = /^https?:$/.test(location.protocol);
  return web ? new URL("/plugins/index.json", location.origin).href : "https://rapidcam.app/plugins/index.json";
}

const JSDELIVR_GH = /^https:\/\/cdn\.jsdelivr\.net\/gh\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+@[A-Za-z0-9._-]+\/[A-Za-z0-9._\/-]+\.(js|zip)$/;

/**
 * Check the list. An entry that breaks a rule is dropped, not the whole list:
 * one bad pull request must not empty everyone's Browse tab. Throws only when
 * the file is not a list at all.
 */
export function parseCatalog(raw: unknown, base: string): CatalogEntry[] {
  if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { plugins?: unknown }).plugins)) {
    throw new CatalogError("the plugin list is not in the expected form");
  }
  const out: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const e of (raw as { plugins: unknown[] }).plugins) {
    if (typeof e !== "object" || e === null) continue;
    const o = e as Record<string, unknown>;
    const str = (k: string): string | null => (typeof o[k] === "string" && (o[k] as string).trim() ? (o[k] as string).trim() : null);
    const id = str("id");
    const name = str("name");
    const version = str("version");
    const url = str("url");
    const sha = str("sha256")?.toLowerCase() ?? null;
    const tier = o.tier === "official" || o.tier === "community" ? o.tier : null;
    if (!id || !PLUGIN_ID.test(id) || seen.has(id) || !name || !version || !url || !tier) continue;
    if (!sha || !/^[0-9a-f]{64}$/.test(sha)) continue;
    let abs: string;
    if (url.startsWith("/plugins/") && !url.includes("..")) abs = new URL(url, base).href;
    else if (JSDELIVR_GH.test(url)) abs = url;
    else continue;
    const repository = str("repository") ?? undefined;
    if (repository && !REPOSITORY.test(repository)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      version,
      url: abs,
      sha256: sha,
      tier,
      author: str("author") ?? "",
      description: str("description") ?? "",
      ...(repository ? { repository } : {}),
    });
  }
  return out;
}

export async function fetchCatalog(fetchFn: FetchLike, url = catalogUrl()): Promise<CatalogEntry[]> {
  const res = await fetchFn(url, { cache: "no-cache" });
  if (!res.ok) throw new CatalogError(`the plugin list could not be loaded (${res.status})`);
  return parseCatalog(await res.json(), url);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes.slice());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A newer version of an installed plugin, and where its file is. */
export interface PluginUpdate {
  id: string;
  version: string;
  url: string;
  /** Set for a listed plugin: the download must hash to this. */
  sha256?: string;
  /** The release page, for "What's new". */
  pageUrl?: string;
  notes?: string;
}

/** The latest GitHub release of `repo`, as an update to `current`, or null. */
export async function repositoryUpdate(
  fetchFn: FetchLike,
  p: { id: string; version: string; repository: string },
): Promise<PluginUpdate | null> {
  const res = await fetchFn(`https://api.github.com/repos/${p.repository}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) return null;
  const rel = (await res.json()) as { tag_name?: unknown; html_url?: unknown; body?: unknown };
  const tag = typeof rel.tag_name === "string" ? rel.tag_name : "";
  if (!/^[A-Za-z0-9._-]+$/.test(tag)) return null;
  const version = tag.replace(/^v/, "");
  if (!isNewerVersion(version, p.version)) return null;
  const update: PluginUpdate = {
    id: p.id,
    version,
    url: `https://cdn.jsdelivr.net/gh/${p.repository}@${tag}/plugin.js`,
  };
  if (typeof rel.html_url === "string" && rel.html_url.startsWith("https://github.com/")) update.pageUrl = rel.html_url;
  if (typeof rel.body === "string" && rel.body.trim()) update.notes = rel.body.trim().slice(0, 2000);
  return update;
}

/**
 * The listed entry that may update or replace `p`, if any. A listed plugin is
 * only ever updated from the list. The entry must come from the same place as
 * what is installed — same `repository`, or neither has one — so an entry can
 * not take over a different author's plugin that happens to share its id.
 */
export function listedFor(p: StoredPlugin, catalog: readonly CatalogEntry[]): CatalogEntry | null {
  const e = catalog.find((c) => c.id === p.manifest.id);
  if (!e) return null;
  return (e.repository ?? null) === (p.manifest.repository ?? null) ? e : null;
}

/** Updates for `installed`: from the list for listed plugins, from their repository otherwise. */
export async function findUpdates(
  installed: readonly StoredPlugin[],
  catalog: readonly CatalogEntry[] | null,
  fetchFn: FetchLike,
): Promise<Map<string, PluginUpdate>> {
  const out = new Map<string, PluginUpdate>();
  for (const p of installed) {
    const m = p.manifest;
    const onList = catalog?.some((c) => c.id === m.id) ?? false;
    if (onList) {
      const e = listedFor(p, catalog ?? []);
      if (e && isNewerVersion(e.version, m.version)) {
        out.set(m.id, { id: m.id, version: e.version, url: e.url, sha256: e.sha256 });
      }
      continue;
    }
    if (!m.repository) continue;
    try {
      const u = await repositoryUpdate(fetchFn, { id: m.id, version: m.version, repository: m.repository });
      if (u) out.set(m.id, u);
    } catch {
      // Offline, rate-limited, a repo that moved: no update to offer, no error to show.
    }
  }
  return out;
}

/** Fetch an update's or a listed plugin's file, refusing one whose hash is not the pinned one. */
export async function downloadPluginFile(
  fetchFn: FetchLike,
  target: { url: string; sha256?: string },
): Promise<Uint8Array> {
  const res = await fetchFn(target.url);
  if (!res.ok) throw new Error(`the download failed (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (target.sha256 && (await sha256Hex(bytes)) !== target.sha256) {
    throw new Error("the downloaded file is not the one on the plugin list, so it was not installed");
  }
  return bytes;
}

/** Check at most this often on start-up. The Plugins dialog's button checks now. */
export const PLUGIN_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

interface CheckState {
  checkedAt?: number;
  /** Updates found then, so the dialog can show them without asking again. */
  updates?: PluginUpdate[];
}

function readState(): CheckState {
  try {
    const raw = localStorage.getItem(StorageKeys.pluginUpdateCheck);
    return raw ? (JSON.parse(raw) as CheckState) : {};
  } catch {
    return {};
  }
}

function writeState(s: CheckState): void {
  try {
    localStorage.setItem(StorageKeys.pluginUpdateCheck, JSON.stringify(s));
  } catch {
    // Blocked storage: the check runs again next start. Harmless.
  }
}

/**
 * The app's view of plugin updates: what was found, when, and checking again.
 * The installed list comes from a function so a plugin removed or updated since
 * the last check stops being offered at once.
 */
export class PluginUpdates {
  private found = new Map<string, PluginUpdate>();
  private catalog: CatalogEntry[] | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly installed: () => StoredPlugin[],
    private readonly fetchFn: FetchLike = (u, i) => fetch(u, i),
    private readonly now: () => number = Date.now,
    private readonly listUrl: () => string = catalogUrl,
  ) {
    for (const u of readState().updates ?? []) this.found.set(u.id, u);
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** The update on offer for `id`, if it is still newer than what is installed. */
  for(id: string): PluginUpdate | null {
    const u = this.found.get(id);
    const p = this.installed().find((x) => x.manifest.id === id);
    return u && p && isNewerVersion(u.version, p.manifest.version) ? u : null;
  }

  available(): PluginUpdate[] {
    return this.installed()
      .map((p) => this.for(p.manifest.id))
      .filter((u): u is PluginUpdate => u !== null);
  }

  /** The curated list, loaded once per page; rejects with {@link CatalogError}. */
  async list(reload = false): Promise<CatalogEntry[]> {
    if (!this.catalog || reload) this.catalog = await fetchCatalog(this.fetchFn, this.listUrl());
    return this.catalog;
  }

  /**
   * Check every installed plugin now. Resolves with what is newer. Without the
   * list nothing is checked: whether a plugin is listed decides where its file
   * may come from, so guessing would be the one wrong answer. Rejects with
   * {@link CatalogError} then, and what the last check found stays.
   */
  async checkNow(): Promise<PluginUpdate[]> {
    const catalog = await this.list(true);
    this.found = await findUpdates(this.installed(), catalog, this.fetchFn);
    writeState({ checkedAt: this.now(), updates: [...this.found.values()] });
    for (const cb of this.listeners) cb();
    return this.available();
  }

  /** On start-up: check if the last check is a day old and something could have an update. */
  async checkIfDue(): Promise<PluginUpdate[]> {
    if (this.installed().length === 0) return [];
    const last = readState().checkedAt;
    if (last !== undefined && this.now() - last < PLUGIN_CHECK_INTERVAL_MS) return this.available();
    try {
      return await this.checkNow();
    } catch {
      return this.available();
    }
  }

  /** After an install or removal: forget an offer that no longer applies. */
  settle(): void {
    for (const id of [...this.found.keys()]) if (!this.for(id)) this.found.delete(id);
    const s = readState();
    writeState({ ...s, updates: [...this.found.values()] });
    for (const cb of this.listeners) cb();
  }
}
