/**
 * Opening a rcamhub design from the URL: `#hub=username/slug`.
 *
 * Distinct from a share link (`#d=…`), which carries the entire document in the
 * fragment and therefore works offline, forever, with no server. This carries a
 * reference instead, which is shorter, survives a design being edited, and —
 * unlike a share link — can fail, because it needs the network.
 *
 * A reference and not a URL, deliberately. Accepting a URL here would turn this
 * app into something that fetches whatever address a link hands it, on a page
 * where someone's designs are open.
 */

import { showError } from "../ui/errorNotice";
import {
  hubIdentity,
  openFromHub,
  openMyDesign,
  parseHubRef,
  type HubRef,
  type OwnedHubDesign,
} from "./rcamhub";
import { loadTokens } from "./hubAuth";
import type { RcamFile } from "./fileio";

const HASH_KEY = "hub";

/**
 * The design this session opened from the hub, if any.
 *
 * Remembered so that saving it back can offer to record the lineage. Module
 * state rather than anything persisted: it describes what is open NOW, and a
 * stale one would attribute somebody's own work to a design they looked at
 * yesterday. Cleared whenever a different document is loaded — see
 * {@link forgetHubOrigin}.
 */
let openedFrom: HubRef | null = null;

/** Record that this hub design is now open. Called after the document loads. */
export function rememberHubOrigin(ref: HubRef): void {
  openedFrom = ref;
}

/** The hub design currently open, as `username/slug`, or null. */
export function hubOriginRef(): string | null {
  return openedFrom ? `${openedFrom.username}/${openedFrom.slug}` : null;
}

/**
 * The open document IS one of the signed-in author's own hub designs, so Save to
 * rcamhub can write a new version of it instead of making a duplicate.
 *
 * Module state, cleared by the same {@link forgetHubOrigin} as the remix origin.
 * The failure to avoid is a STALE link: a link that outlives its document, or is
 * paired with a different one, makes the next Save write over the wrong design.
 *
 * It does survive a reload, but only the one way that cannot pair it with the wrong
 * document: it is written INTO the autosave draft's record, in the same write as
 * the document (io/draftStore.ts), and restored from that record by restoreDraft()
 * — never from a free-standing key a different tab, build or account could have
 * left behind. What is read back is strictly checked and stamped with the hub it
 * was written against; anything less is no link, and no link means the next Save
 * is a new design (a visible duplicate) instead of an overwrite.
 */
let owned: OwnedHubDesign | null = null;

/** Record that the open document is this design of yours, at this version. */
export function rememberOwnedDesign(design: OwnedHubDesign): void {
  owned = design;
}

/** The hub design of yours the open document is, or null. */
export function ownedHubDesign(): OwnedHubDesign | null {
  return owned;
}

/**
 * Forget it. Called when any other document is opened or created, because from
 * that moment the thing in front of the person is not the hub's design and a
 * remix attribution would be a lie — and a Save to rcamhub must not write over a
 * design the open document has nothing to do with.
 */
export function forgetHubOrigin(): void {
  openedFrom = null;
  owned = null;
}

/**
 * Your own design, if `ref` names one and you are signed in as its author.
 *
 * Only attempted with a token (signed in through the app): a visitor who never
 * signed in pays no extra request for a public link. Anything short of a clean
 * open returns null and the caller falls back to the public route, which is the
 * right answer for someone else's design and a published copy of your own.
 */
async function openOwnDesign(
  ref: HubRef,
): Promise<{ file: RcamFile; owned: OwnedHubDesign } | null> {
  if (!loadTokens()) return null;
  const me = await hubIdentity();
  if (!me?.username || me.username !== ref.username) return null;
  const opened = await openMyDesign(ref.slug);
  if (!opened.ok) return null;
  return { file: opened.file, owned: { ...opened.design, username: ref.username } };
}

export async function consumeHubLink(): Promise<{
  file: RcamFile;
  name: string;
  ref: HubRef;
  /** Set when the design is yours: Save can then write a new version of it. */
  owned?: OwnedHubDesign;
} | null> {
  const raw = location.hash.replace(/^#/, "");
  const value = new URLSearchParams(raw).get(HASH_KEY);
  if (!value) return null;

  // Cleared before the fetch, the way the share link does it: the reference has
  // been taken, and leaving it in the bar means a reload re-opens it over
  // whatever the person has done since.
  history.replaceState(null, "", location.pathname + location.search);

  const ref = parseHubRef(value);
  if (!ref) {
    showError("That rcamhub link does not look right. Expected a design like user/design-name.");
    return null;
  }

  try {
    const mine = await openOwnDesign(ref);
    if (mine) {
      return {
        file: mine.file,
        name: mine.file.name || mine.owned.title,
        ref,
        owned: mine.owned,
      };
    }
    const file = await openFromHub(ref);
    return { file, name: file.name || `${ref.username}/${ref.slug}`, ref };
  } catch (e) {
    showError(e instanceof Error ? e.message : "Could not open that design from rcamhub.");
    return null;
  }
}
