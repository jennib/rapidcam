/**
 * "A new version of RapidCAM is out" for a browser tab that has been open since
 * before it shipped.
 *
 * A reload always gets the latest build, but a CAM tab stays open for days, and
 * nothing told it. Worse than stale: a deploy removes the old build's files, so a
 * dialog the tab had not opened yet can no longer be loaded.
 *
 * There is no version file to keep in step. Vite names each build's entry files by
 * their content, so the page asks for its own address again and compares the names
 * in the answer with the ones it is running. A deploy that changed nothing in the
 * app (a doc, an example) keeps the names and says nothing.
 *
 * Nothing here reloads. That is the user's click (ui/updates.ts).
 */

/** At most one look per this long, however often the tab is brought to the front. */
export const WEB_CHECK_INTERVAL_MS = 15 * 60 * 1000;

/**
 * The built files a page starts from: its module script and its stylesheets.
 * Empty on the dev server, where there is no build to compare.
 */
export function entryFiles(doc: Document): string[] {
  const els = doc.querySelectorAll('script[type="module"][src], link[rel="stylesheet"][href]');
  return [...els]
    .map((el) => el.getAttribute("src") ?? el.getAttribute("href") ?? "")
    .filter((path) => path.startsWith("/assets/"));
}

/**
 * The build now being served, when it is not the one running: a string that names
 * it, so "Later" can be remembered for that build only. Null when they are the
 * same, or when there is no telling (offline, a sign-in page, an error page).
 */
export async function newerWebBuild(
  running: Document = document,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const mine = entryFiles(running);
  if (mine.length === 0) return null;
  try {
    const res = await fetchFn("/", { cache: "no-store" });
    if (!res.ok) return null;
    const served = entryFiles(new DOMParser().parseFromString(await res.text(), "text/html"));
    // The page adds stylesheets of its own as dialogs load, so having MORE than
    // what is served is normal. Lacking any of it is not.
    return served.some((f) => !mine.includes(f)) ? served.join(" ") : null;
  } catch {
    return null;
  }
}
