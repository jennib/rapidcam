/**
 * The top bar's way to the desktop app: an icon and two words, linking to the
 * download page, which picks the visitor's system by itself.
 *
 * Quiet on purpose, and the first thing to give way: a narrow window drops the
 * words, then the whole button. The Help menu keeps the same link at every width.
 */
import { t } from "../i18n";
import { desktopDownloadUrl, shouldOfferDesktopApp } from "../io/desktopDownload";

const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 13v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h6"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="M17 3v7"/><path d="m14 7.5 3 3 3-3"/></svg>`;

/** The button, or null inside the desktop app: nobody needs what they are running. */
export function createDesktopAppButton(): HTMLAnchorElement | null {
  if (!shouldOfferDesktopApp()) return null;
  const a = document.createElement("a");
  a.className = "desktop-app-btn";
  a.href = desktopDownloadUrl();
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.innerHTML = `${ICON}<span class="desktop-app-word"></span>`;
  relabelDesktopAppButton(a);
  return a;
}

/** Re-read the button's words in the current language. */
export function relabelDesktopAppButton(a: HTMLAnchorElement): void {
  const word = a.querySelector(".desktop-app-word");
  if (word) word.textContent = t("topbar.desktopApp");
  a.title = t("topbar.desktopAppTip");
  // The words can be hidden, so the name never depends on them.
  a.setAttribute("aria-label", t("topbar.desktopApp"));
}

/**
 * Show as much of the button as there is room for beside everything else in the
 * bar at its full width, and keep it so.
 *
 * Measured rather than set by a window width: the same menus need 1080 px in
 * English and 1180 in German, more in a tall window, and more again with a
 * larger interface size or a long project name.
 */
export function keepDesktopAppButtonFitting(bar: HTMLElement, a: HTMLAnchorElement): void {
  const fit = () => {
    bar.classList.add("measuring");
    for (const room of ["words", "icon", "none"]) {
      a.dataset.room = room;
      if (bar.scrollWidth <= bar.clientWidth) break;
    }
    bar.classList.remove("measuring");
  };
  // The rest of the bar changes width too: the language, the controller's name,
  // the project's name, who is signed in.
  const seen = new ResizeObserver(fit);
  seen.observe(bar);
  for (const child of bar.children) if (child !== a) seen.observe(child);
  fit();
}
