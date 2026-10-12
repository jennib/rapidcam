import { t } from "../i18n";
import { HUB_AUTH_CHANGED, hubSignInAvailableHere, loadTokens } from "../io/hubAuth";
import { hubOrigin, listMyDesigns, signInToHub, type MyDesignSummary } from "../io/rcamhub";
import { makeFocusable } from "./focusableCard";
import { signInFailureMessage } from "./hubSignInMessages";

/**
 * "Your designs" on the start screen: the rcamhub half of the Recent section.
 *
 * It shares Recent's slot rather than adding a section, because that column is
 * already as tall as a populated start screen can be at the smallest window — a
 * third block there made it scroll — so the two are tabs of one fixed-height
 * area, and the height is locked to the Recent list's.
 *
 * Who sees it at all ({@link hubTabWanted}): anyone signed in, wherever this runs;
 * and a RETURNING user (one with recents) where signing in can work. A first-time
 * visitor sees nothing: they have no designs on rcamhub and nothing to sign in
 * for, and this is the screen where people already leave.
 */

/** Whether the rcamhub tab should exist on this start screen. */
export function hubTabWanted(hasRecents: boolean): boolean {
  if (loadTokens()) return true;
  return hasRecents && hubSignInAvailableHere();
}

/**
 * Thumbnails are the hub's own SVG, which draws in `currentColor`. As an <img>
 * that is black — invisible on this screen — so the ink is substituted first. An
 * image is also the reason it is safe to show server-supplied markup at all: a
 * script inside an <img> never runs.
 */
const THUMB_INK = "#8a96a8";
const SVG_NS = "http://www.w3.org/2000/svg";
/**
 * The hub's renderer writes the namespace, but a standalone SVG image is NOT
 * rendered without one (it shows as a broken image), whereas inline SVG in a page
 * needs none — so a thumbnail that was only ever inlined could lack it unnoticed.
 */
const withNamespace = (svg: string): string =>
  /<svg[^>]*\sxmlns=/.test(svg) ? svg : svg.replace("<svg", `<svg xmlns="${SVG_NS}"`);
const thumbUrl = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    withNamespace(svg).replaceAll("currentColor", THUMB_INK),
  )}`;

type State =
  | { kind: "idle" }
  | { kind: "signed-out" }
  | { kind: "loading" }
  | { kind: "list"; username: string | null; designs: MyDesignSummary[] }
  | { kind: "empty" }
  | { kind: "error" };

interface PanelDeps {
  /** Open one. Resolves true when it opened (the caller then closes the start screen). */
  open: (design: MyDesignSummary) => Promise<boolean>;
  formatTime: (timestamp: number) => string;
  /** The hub has no such endpoint (it is older than this app): the tab should go. */
  onUnavailable: () => void;
  /**
   * Where "See all on rcamhub" goes. In the heading row, NOT under the list: the
   * list is held to Recent's height, and a line under five rows is the pixel that
   * made the Start column scroll at the smallest window (e2e/welcome-hub-designs).
   */
  setHeaderLink: (link: HTMLAnchorElement | null) => void;
}

interface Panel {
  el: HTMLElement;
  /** The tab was shown: load if nothing has been. */
  show(): void;
  relabel(): void;
  dispose(): void;
}

function statusWord(status: string): string {
  if (status === "published") return t("hub.wordPublished");
  if (status === "unlisted") return t("hub.wordUnlisted");
  return t("hub.wordDraft");
}

function createPanel(deps: PanelDeps): Panel {
  const el = document.createElement("div");
  el.className = "welcome-hub-panel";

  let state: State = { kind: "idle" };
  let busy = false; // a sign-in popup is open, or a design is being fetched
  let signInNote = "";
  let disposed = false;

  const note = (text: string, extra = ""): HTMLElement => {
    const p = document.createElement("p");
    p.className = `welcome-hub-note ${extra}`.trim();
    p.textContent = text;
    return p;
  };

  function renderSignedOut(): void {
    const row = document.createElement("div");
    row.className = "welcome-recent-item welcome-hub-signin";
    row.innerHTML = `
      <div class="welcome-recent-thumb welcome-recent-thumb--empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path>
          <polyline points="10 17 15 12 10 7"></polyline>
          <line x1="15" y1="12" x2="3" y2="12"></line>
        </svg>
      </div>
      <div class="welcome-recent-body">
        <span class="welcome-recent-name"></span>
        <div class="welcome-recent-meta"></div>
      </div>`;
    (row.querySelector(".welcome-recent-name") as HTMLElement).textContent = t("welcome.hubSignIn");
    (row.querySelector(".welcome-recent-meta") as HTMLElement).textContent = t(
      "welcome.hubSignInDesc",
    );
    makeFocusable(row);

    // Said now rather than after a window opens on a bare error page: where this
    // address is not registered with the hub's OAuth client, sign-in can only end
    // in "invalid redirect_uri".
    const unavailable = !hubSignInAvailableHere();
    if (unavailable) {
      row.classList.add("is-disabled");
      row.setAttribute("aria-disabled", "true");
      signInNote = t("hub.signInUnavailableHere", { host: location.host });
    }

    row.addEventListener("click", () => {
      if (unavailable || busy) return;
      busy = true;
      signInNote = t("hub.windowOpened");
      renderNote();
      // signInToHub() opens the popup before its first await, which is what keeps
      // the browser's popup blocker from eating it: nothing may be awaited above.
      void (async () => {
        const result = await signInToHub();
        busy = false;
        if (disposed) return;
        if (result.ok) {
          signInNote = "";
          void load();
          return;
        }
        signInNote = signInFailureMessage(result);
        renderNote();
      })();
    });

    el.append(row, note(signInNote, "welcome-hub-signin-note"));
    if (!signInNote) (el.lastElementChild as HTMLElement).hidden = true;
  }

  function renderNote(): void {
    const n = el.querySelector<HTMLElement>(".welcome-hub-signin-note");
    if (!n) return;
    n.textContent = signInNote;
    n.hidden = !signInNote;
  }

  function renderList(username: string | null, designs: MyDesignSummary[]): void {
    const list = document.createElement("div");
    list.className = "welcome-recents";
    for (const d of designs) {
      const item = document.createElement("div");
      item.className = "welcome-recent-item";
      item.dataset.slug = d.slug;

      const thumb = document.createElement("div");
      thumb.className = "welcome-recent-thumb";
      if (d.thumbnailSvg) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = thumbUrl(d.thumbnailSvg);
        thumb.appendChild(img);
      } else {
        thumb.classList.add("welcome-recent-thumb--empty");
        thumb.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>`;
      }

      const body = document.createElement("div");
      body.className = "welcome-recent-body";
      const name = document.createElement("span");
      name.className = "welcome-recent-name";
      name.textContent = d.title;
      name.title = d.title;
      const meta = document.createElement("div");
      meta.className = "welcome-recent-meta";
      const when = Date.parse(d.updatedAt);
      const metaText = () =>
        [statusWord(d.status), Number.isNaN(when) ? "" : deps.formatTime(when)]
          .filter(Boolean)
          .join(" · ");
      meta.textContent = metaText();
      body.append(name, meta);
      item.append(thumb, body);

      item.addEventListener("click", () => {
        if (busy) return;
        busy = true;
        item.classList.add("is-opening");
        meta.textContent = t("welcome.hubOpening");
        void (async () => {
          const ok = await deps.open(d);
          busy = false;
          if (disposed || ok) return;
          // It did not open (the error was already shown): put the row back.
          item.classList.remove("is-opening");
          meta.textContent = metaText();
        })();
      });
      makeFocusable(item);
      list.appendChild(item);
    }
    el.appendChild(list);

    if (username) {
      const all = document.createElement("a");
      all.className = "welcome-hub-all";
      all.href = `${hubOrigin()}/u/${encodeURIComponent(username)}`;
      all.target = "_blank";
      all.rel = "noopener";
      // Short: the heading row is a 240px column that also holds both tabs, and
      // "See all on rcamhub ↗" wrapped onto a second line there. The full sentence
      // is the tooltip.
      all.textContent = `${t("welcome.hubSeeAll")} ↗`;
      all.title = t("welcome.hubSeeAllTitle");
      deps.setHeaderLink(all);
    }
  }

  function render(): void {
    el.replaceChildren();
    deps.setHeaderLink(null);
    switch (state.kind) {
      case "idle":
        break;
      case "signed-out":
        renderSignedOut();
        break;
      case "loading":
        el.appendChild(note(t("welcome.hubLoading")));
        break;
      case "empty":
        el.appendChild(note(t("welcome.hubEmpty")));
        break;
      case "error": {
        el.appendChild(note(t("welcome.hubError")));
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "welcome-hub-retry";
        retry.textContent = t("welcome.hubRetry");
        retry.addEventListener("click", () => void load());
        el.appendChild(retry);
        break;
      }
      case "list":
        renderList(state.username, state.designs);
        break;
    }
  }

  async function load(): Promise<void> {
    if (disposed) return;
    if (!loadTokens()) {
      state = { kind: "signed-out" };
      render();
      return;
    }
    state = { kind: "loading" };
    render();
    const result = await listMyDesigns(5);
    if (disposed) return;
    // Signed out in the meantime (another tab, a refused refresh): say so rather
    // than showing a list that no longer belongs to anyone.
    if (!loadTokens()) {
      state = { kind: "signed-out" };
    } else if (result.ok) {
      state = result.designs.length
        ? { kind: "list", username: result.username, designs: result.designs }
        : { kind: "empty" };
    } else if (result.reason === "signed-out") {
      state = { kind: "signed-out" };
    } else if (result.reason === "unavailable") {
      deps.onUnavailable();
      return;
    } else {
      state = { kind: "error" };
    }
    render();
  }

  // Signing in or out elsewhere (the Save dialog, another tab) changes what this
  // tab should show.
  const onAuth = () => {
    if (state.kind !== "idle") void load();
  };
  window.addEventListener(HUB_AUTH_CHANGED, onAuth);

  return {
    el,
    show() {
      if (state.kind === "idle" || state.kind === "error") void load();
    },
    relabel() {
      render();
    },
    dispose() {
      disposed = true;
      window.removeEventListener(HUB_AUTH_CHANGED, onAuth);
    },
  };
}

export interface RecentAndHub {
  relabel(): void;
  dispose(): void;
  /** Once the start screen is on screen: hold the area at the Recent list's height. */
  lockHeight(): void;
}

/**
 * Put the Recent list and the rcamhub list into one tabbed area under Start.
 *
 * `recentsEl` is the existing Recent list, or null for someone with no recents —
 * who then gets the rcamhub list on its own, under its own heading, with no tabs
 * to choose between.
 */
export function mountRecentAndHub(args: {
  leftCol: HTMLElement;
  recentsEl: HTMLElement | null;
  open: PanelDeps["open"];
  formatTime: PanelDeps["formatTime"];
}): RecentAndHub {
  const { leftCol, recentsEl } = args;

  const stack = document.createElement("div");
  stack.className = "welcome-tab-stack";

  const header = document.createElement("div");
  header.className = "welcome-section-title welcome-title-row";
  const linkSlot = document.createElement("span");
  linkSlot.className = "welcome-hub-all-slot";

  let recentTab: HTMLButtonElement | null = null;
  let hubTab: HTMLButtonElement | null = null;
  let fellBack = false;

  const panel = createPanel({
    open: args.open,
    formatTime: args.formatTime,
    onUnavailable: fallBack,
    setHeaderLink: (link) => linkSlot.replaceChildren(...(link ? [link] : [])),
  });

  function select(which: "recent" | "hub"): void {
    if (recentsEl) recentsEl.hidden = which !== "recent";
    panel.el.hidden = which !== "hub";
    linkSlot.hidden = which !== "hub";
    recentTab?.setAttribute("aria-selected", String(which === "recent"));
    hubTab?.setAttribute("aria-selected", String(which === "hub"));
    recentTab?.classList.toggle("welcome-tab--active", which === "recent");
    hubTab?.classList.toggle("welcome-tab--active", which === "hub");
    if (which === "hub") panel.show();
  }

  function tabButton(): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "welcome-tab";
    b.setAttribute("role", "tab");
    return b;
  }

  if (recentsEl) {
    header.classList.add("welcome-tabs");
    header.setAttribute("role", "tablist");
    recentTab = tabButton();
    hubTab = tabButton();
    hubTab.textContent = "rcamhub";
    recentTab.addEventListener("click", () => select("recent"));
    hubTab.addEventListener("click", () => select("hub"));
    header.append(recentTab, hubTab, linkSlot);
    stack.append(recentsEl, panel.el);
  } else {
    header.textContent = "rcamhub";
    header.append(linkSlot);
    stack.append(panel.el);
  }
  leftCol.append(header, stack);
  select(recentsEl ? "recent" : "hub");

  /**
   * The hub is older than this app and has no list endpoint: drop the tab and
   * leave the start screen as it was before this feature.
   */
  function fallBack(): void {
    panel.dispose();
    if (recentsEl) {
      recentsEl.hidden = false;
      leftCol.insertBefore(recentsEl, stack);
      header.classList.remove("welcome-tabs", "welcome-title-row");
      header.removeAttribute("role");
      header.replaceChildren();
      header.textContent = t("welcome.recent");
      fellBack = true;
      stack.remove();
    } else {
      header.remove();
      stack.remove();
    }
  }

  return {
    relabel() {
      if (fellBack) {
        header.textContent = t("welcome.recent");
        return;
      }
      if (recentTab) recentTab.textContent = t("welcome.recent");
      panel.relabel();
    },
    dispose: () => panel.dispose(),
    lockHeight() {
      if (!recentsEl || fellBack) return;
      // Measured, not guessed: the rows' height depends on the font and the UI scale.
      // offsetHeight, not getBoundingClientRect(): the card is still scaling in
      // (welcomeScaleUp), and a rect is that animation's height, not the layout's.
      const was = recentsEl.hidden;
      recentsEl.hidden = false;
      const h = recentsEl.offsetHeight;
      recentsEl.hidden = was;
      if (h > 0) stack.style.minHeight = `${h}px`;
    },
  };
}
