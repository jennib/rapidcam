/**
 * Autosave-draft store, backed by IndexedDB.
 *
 * A draft can be several MB — a design with an embedded engrave/relief image
 * carries the base64 pixels inline. The old localStorage-only cache dodged its
 * ~5 MB origin quota by stripping the embedded fonts *and images* before caching,
 * so an image-bearing design came back from "Restore draft" with its picture
 * gone. IndexedDB is the same kind of thing as localStorage (a local, on-disk,
 * per-origin store — nothing ever leaves the browser) but with a far larger,
 * browser-managed quota, so the whole document — images included — lives there
 * and restores faithfully.
 *
 * A tiny `{ name, savedAt }` *pointer* still lives in localStorage under the
 * historical `autosaveDraft` key. That lets the welcome screen decide
 * **synchronously**, at first paint, whether to offer "Restore draft" without
 * awaiting an async DB open — the full payload is only read (async) if the user
 * actually clicks restore.
 *
 * Degradations, all non-fatal:
 *   - IndexedDB unavailable (private mode / disabled): fall back to writing the
 *     whole draft into the localStorage pointer via `trySetItem` — exactly the
 *     old behaviour, so image-free drafts still autosave and large ones fail the
 *     same way they used to (no regression).
 *   - A pre-IndexedDB draft (whole draft in localStorage): `loadDraftData` falls
 *     back to the pointer's inline `data`, so an in-flight upgrade doesn't drop a
 *     draft the user left open.
 */

import { StorageKeys } from "../core/storageKeys";
import { trySetItem, stripEmbeddedFonts, type RcamFile } from "./fileio";
import { openDb, idbPut, idbGet, idbDelete, STORE_DRAFTS as STORE } from "./idb";
import { hubOrigin, readOwnedDesign, type OwnedHubDesign } from "./rcamhub";

/** Single-draft store: one row, always under this key. */
const DRAFT_KEY = "current";
/** localStorage pointer key — reused from the pre-IndexedDB design so existing
 *  drafts and the welcome screen's synchronous read keep working. */
const POINTER_KEY = StorageKeys.autosaveDraft;

/** Lightweight metadata the welcome screen reads synchronously at first paint. */
export interface DraftMeta {
  name: string;
  savedAt: number;
}

/**
 * Which rcamhub design of the user's the draft's document IS, stamped with the hub
 * it was written against. Kept in the record WITH the document, in the same write,
 * so the two can never disagree about which design this is.
 */
type StoredHubLink = OwnedHubDesign & { hub: string };

/** The full persisted draft: metadata plus the structured `.rcam` document. */
interface DraftRecord extends DraftMeta {
  data: RcamFile;
  hubLink?: StoredHubLink | null;
}

/**
 * A stored link, or null. Null for anything short of a whole link, and for one
 * written against a DIFFERENT hub: the same browser origin can run a build pointed
 * at a local hub on one day and the real one on another, and a link to a design on
 * the first names nothing on the second. A draft from before links existed has no
 * field at all, which reads as null too.
 */
function readStoredLink(raw: unknown): OwnedHubDesign | null {
  if (typeof raw !== "object" || raw === null) return null;
  if ((raw as { hub?: unknown }).hub !== hubOrigin()) return null;
  return readOwnedDesign(raw);
}

function writePointer(meta: DraftMeta): void {
  trySetItem(POINTER_KEY, JSON.stringify(meta));
}

/**
 * The draft's metadata, read synchronously from the localStorage pointer.
 * Returns null when there is no draft (or the pointer is corrupt). Tolerates a
 * legacy full-draft value (which also carries `name`/`savedAt`).
 */
export function getDraftMeta(): DraftMeta | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(POINTER_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.name === "string" && typeof parsed.savedAt === "number") {
      return { name: parsed.name, savedAt: parsed.savedAt };
    }
  } catch {
    /* corrupt pointer — treat as no draft */
  }
  return null;
}

/**
 * Persist the current working document as the autosave draft: the full document
 * — embedded fonts and images included — to IndexedDB, a small pointer to
 * localStorage. IndexedDB's roomy quota is what lets the draft keep its image
 * pixels, so an image-bearing design restores faithfully.
 *
 * Falls back to a whole-draft localStorage write when IndexedDB is unavailable;
 * there the embedded fonts/images are stripped (`stripEmbeddedFonts`) to fit the
 * ~5 MB quota — a lossy-but-non-fatal degradation, exactly the pre-existing
 * behaviour.
 */
export async function saveDraft(
  name: string,
  data: RcamFile,
  /**
   * The rcamhub design this document is, or null. REQUIRED, not optional: every
   * write says, and a write that says nothing means "none". An optional parameter
   * would let one caller forget it and quietly leave the previous write's link
   * standing over a document it has nothing to do with.
   */
  hubLink: OwnedHubDesign | null,
): Promise<void> {
  await pendingDelete;
  const meta: DraftMeta = { name, savedAt: Date.now() };
  const stored: StoredHubLink | null = hubLink ? { ...hubLink, hub: hubOrigin() } : null;
  const db = await openDb();
  if (db) {
    try {
      await idbPut(db, STORE, DRAFT_KEY, { ...meta, data, hubLink: stored } satisfies DraftRecord);
      writePointer(meta);
      return;
    } catch {
      /* IndexedDB write failed mid-flight — fall through to localStorage */
    } finally {
      db.close();
    }
  }
  // No IndexedDB: stash a font/image-stripped draft in the pointer (old
  // behaviour). May still fail for a large geometry-only draft, and non-fatal.
  trySetItem(
    POINTER_KEY,
    JSON.stringify({ ...meta, data: stripEmbeddedFonts(data), hubLink: stored }),
  );
}

export interface LoadedDraft {
  data: RcamFile;
  /** The rcamhub design the document was linked to when the draft was written, or null. */
  hubLink: OwnedHubDesign | null;
}

/**
 * The full draft — document and the link that was written with it — or null when
 * there's nothing to restore. Reads IndexedDB first, then falls back to a legacy
 * inline-`data` pointer so a draft left open across the upgrade isn't lost.
 */
export async function loadDraft(): Promise<LoadedDraft | null> {
  const db = await openDb();
  if (db) {
    try {
      const rec = await idbGet<DraftRecord>(db, STORE, DRAFT_KEY);
      if (rec?.data) return { data: rec.data, hubLink: readStoredLink(rec.hubLink) };
    } catch {
      /* fall through to the legacy pointer */
    } finally {
      db.close();
    }
  }
  try {
    const raw = localStorage.getItem(POINTER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.data && typeof parsed.data === "object") {
        return { data: parsed.data as RcamFile, hubLink: readStoredLink(parsed.hubLink) };
      }
    }
  } catch {
    /* no legacy payload */
  }
  return null;
}

/** Just the document, for callers that have no use for the link. */
export async function loadDraftData(): Promise<RcamFile | null> {
  return (await loadDraft())?.data ?? null;
}

/**
 * The IndexedDB delete that clearDraft started, until it has run. A save waits for
 * it: a delete that lands AFTER a later save's write erases that save's record,
 * while the pointer the save wrote still says a draft exists, and "Restore
 * Unsaved Draft" then restores nothing (test/draftStoreClearRace.test.ts).
 */
let pendingDelete: Promise<void> = Promise.resolve();

/**
 * Drop the draft — pointer and payload both. Synchronous return (the localStorage
 * pointer, which gates the welcome-screen card, clears immediately); the
 * IndexedDB delete runs in the background, and the next save waits for it.
 */
export function clearDraft(): void {
  try {
    localStorage.removeItem(POINTER_KEY);
  } catch {
    /* storage disabled — nothing to clear */
  }
  pendingDelete = openDb()
    .then(async (db) => {
      if (!db) return;
      try {
        await idbDelete(db, STORE, DRAFT_KEY);
      } finally {
        db.close();
      }
    })
    // A closed database is not an error here. The pointer above is already gone, so
    // no restore is offered, and the row left behind is overwritten by the next save.
    // Nothing awaits this chain until that save, so a rejection would surface as an
    // unhandled one; whatever fails, it has to end here.
    .catch(() => {
      /* see above */
    });
}
