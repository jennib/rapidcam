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
import { openFromHub, parseHubRef } from "./rcamhub";
import type { RcamFile } from "./fileio";

const HASH_KEY = "hub";

export async function consumeHubLink(): Promise<{ file: RcamFile; name: string } | null> {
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
    const file = await openFromHub(ref);
    return { file, name: file.name || `${ref.username}/${ref.slug}` };
  } catch (e) {
    showError(e instanceof Error ? e.message : "Could not open that design from rcamhub.");
    return null;
  }
}
