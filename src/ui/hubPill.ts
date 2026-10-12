/**
 * The way out to rcamhub: a chrome pill carrying the hub's own mark and
 * wordmark. One element, built here, for every place the app links to the hub —
 * the editor's top bar and the start screen's header — so the two cannot drift
 * (the pill's paint is `.hub-link` in style.css).
 */
import { HUB_AUTH_CHANGED, loadTokens } from "../io/hubAuth";
import { hubIdentity, hubOrigin } from "../io/rcamhub";
import { t } from "../i18n";

/**
 * rcamhub's logo, copied from that project's `app/icon.svg` — the same drawing
 * its own header renders.
 *
 * `currentColor` on the outer ring and the ticks, exactly as the site's `Mark`
 * does, so the pill colours them; the inner ring keeps a blue of its own. The
 * hub's file hard-codes `#0284C7` there, which is the right blue against its
 * near-black page and too dark against this toolbar's metal, so the stylesheet
 * paints it `--accent` — the app's own blue, which is what that ring means on
 * the site. Through a CLASS, not `stroke="var(--accent)"`: a `var()` inside a
 * presentation attribute is not something every engine resolves.
 *
 * The two stroke weights are heavier than the source file's 3.5 and 2.5.
 * The hub draws this at 28px and can afford them; at the 20px this pill
 * gives it, 2.5 units is 0.78 of a pixel and the inner ring antialiases to
 * a smudge — measured, not guessed. They move together, so the drawing
 * keeps its proportions.
 */
const HUB_MARK = `<svg class="hub-link-mark" viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <circle cx="32" cy="32" r="23" stroke="currentColor" stroke-width="4.5" />
  <circle class="hub-mark-inner" cx="32" cy="32" r="14" stroke-width="3.5" />
  <line x1="5" y1="32" x2="16" y2="32" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line x1="48" y1="32" x2="59" y2="32" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line x1="32" y1="5" x2="32" y2="16" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line x1="32" y1="48" x2="32" y2="59" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" />
  <line class="hub-mark-inner" x1="28" y1="32" x2="36" y2="32" stroke-width="3.5" stroke-linecap="round" />
  <line class="hub-mark-inner" x1="32" y1="28" x2="32" y2="36" stroke-width="3.5" stroke-linecap="round" />
</svg>`;

/**
 * A real link to the hub's home page, opening in a new tab (the desktop shell
 * hands it to the system browser). Clicking it navigates nothing in this
 * window, so a caller never has to dismiss anything for it.
 */
export function createHubPill(): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = "hub-link";
  a.href = hubOrigin();
  a.target = "_blank";
  a.rel = "noopener";
  a.innerHTML = `${HUB_MARK}<span class="hub-link-word">rcam<span class="hub-link-hub">hub</span></span><span class="hub-link-user" hidden></span><span class="hub-link-arrow" aria-hidden="true">↗</span>`;
  relabelHubPill(a);
  followSignIn(a);
  return a;
}

/** Re-read the pill's tooltip and accessible name in the current language. */
export function relabelHubPill(a: HTMLAnchorElement): void {
  const who = a.dataset.user;
  const tip = t("topbar.rcamhubTooltip");
  // Who you are signed in as, said where it is hovered and read out — the pill is
  // otherwise the same link whether or not you have an account.
  a.title = who ? `${tip}
${t("hub.signedInAs", { who })}` : tip;
  const aria = t("topbar.rcamhubAria");
  a.setAttribute("aria-label", who ? `${aria} — ${t("hub.signedInAs", { who })}` : aria);
}

function showUser(a: HTMLAnchorElement, name: string | null): void {
  const el = a.querySelector<HTMLElement>(".hub-link-user");
  if (name) a.dataset.user = name;
  else delete a.dataset.user;
  if (el) {
    el.textContent = name ?? "";
    el.hidden = !name;
  }
  relabelHubPill(a);
}

/**
 * Show the signed-in username on the pill, and keep it right as that changes.
 *
 * Signed out costs nothing: no token, no request. Signed in asks the hub who that
 * is once (the hub is the authority — a stored token says nothing about the
 * account), and again only when signing in or out happens. The answer is applied
 * only if the pill still wants it, so a slow reply cannot paint a name after a
 * sign-out.
 *
 * ONE listener serves every pill, and only the pills that are on the page are
 * refreshed. A listener per pill would outlive the welcome screen's (removed when
 * it closes) and keep asking the hub on behalf of an element nobody can see.
 */
const followed = new Set<HTMLAnchorElement>();
const wasOnPage = new WeakSet<HTMLAnchorElement>();
let listening = false;

async function refreshPill(a: HTMLAnchorElement): Promise<void> {
  if (!loadTokens()) return showUser(a, null);
  const me = await hubIdentity();
  if (loadTokens()) showUser(a, me?.username ?? null);
}

function refreshAll(): void {
  for (const a of [...followed]) {
    if (a.isConnected) {
      wasOnPage.add(a);
      void refreshPill(a);
    } else if (wasOnPage.has(a)) {
      followed.delete(a); // it was on the page and has left it
    }
  }
}

function followSignIn(a: HTMLAnchorElement): void {
  followed.add(a);
  if (!listening) {
    listening = true;
    window.addEventListener(HUB_AUTH_CHANGED, refreshAll);
  }
  void refreshPill(a);
}
