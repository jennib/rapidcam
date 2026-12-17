import { getRecents, type RecentEntry } from "../io/fileio";
import { getExamples, type ExampleEntry } from "../io/examples";
import { renderThumbnailSvg } from "./entityThumbnail";
import { getDraftMeta } from "../io/draftStore";
import { createHubPill, relabelHubPill } from "./hubPill";
import { registerModal } from "./modal";
import { formatCanvasSize, type Unit } from "../core/units";
import { onLocaleChange, t, tPlural } from "../i18n";
import { LanguageMenu } from "./languageMenu";
import { makeFocusable } from "./focusableCard";
import { hubTabWanted, mountRecentAndHub, type RecentAndHub } from "./welcomeHubDesigns";
import type { MyDesignSummary } from "../io/rcamhub";
import type { MachineKind } from "../model/document";
import { PROCESS_ICONS } from "./processIcons";

/**
 * A persisted `displayUnit` is typed `string` (see fileio's RcamFile), so narrow
 * it rather than casting: anything that isn't "in" renders as mm, which is what
 * the geometry actually is.
 */
function unitOf(displayUnit: string | undefined): Unit {
  return displayUnit === "in" ? "in" : "mm";
}

/**
 * One style of date down the whole Recent list. It used to switch from "3d ago"
 * to "9/16/2026" at a week, so neighbouring rows read as two different formats.
 */
export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const secs = Math.floor((now - timestamp) / 1000);
  if (secs < 60) return t("welcome.timeJustNow");
  const mins = Math.floor(secs / 60);
  if (mins < 60) return t("welcome.timeMinAgo", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("welcome.timeHourAgo", { n: hours });
  const days = Math.floor(hours / 24);
  if (days === 1) return t("welcome.timeYesterday");
  if (days < 7) return t("welcome.timeDaysAgo", { n: days });
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function getExampleKindBadgeText(kind: MachineKind, defaultLabel: string): string {
  switch (kind) {
    case "mill":
      return t("welcome.badgeFlatCnc");
    case "mill-rotary":
      return t("welcome.badgeRotaryCnc");
    case "laser":
      return t("welcome.badgeFlatLaser");
    case "laser-rotary":
      return t("welcome.badgeRotaryLaser");
    case "tufting":
      return t("welcome.badgeTufting");
    default:
      return defaultLabel;
  }
}

/** Closes the splash on screen, if any — set while one is showing. */
let closeCurrent: (() => void) | null = null;

/**
 * Take the start screen down because a document arrived by another route — the
 * desktop app's double-click. Opening a file from the OS must land in that
 * file, as it does in every desktop CAD app, not behind a splash asking what to
 * open. No-op when no splash is showing.
 */
export function closeWelcomeScreen(): void {
  closeCurrent?.();
}

export function showWelcomeScreen(
  onNew: () => void,
  onOpen: () => void,
  onOpenRecent: (entry: RecentEntry) => void,
  onRestoreDraft: () => void,
  onOpenExample: (entry: ExampleEntry) => void,
  opts: {
    dismissable?: boolean;
    /**
     * Open one of the signed-in user's rcamhub designs; resolves true once it has.
     * Without it the start screen has no rcamhub tab at all (every caller that
     * predates it, and every test that does not care).
     */
    onOpenHubDesign?: (design: MyDesignSummary) => Promise<boolean>;
    /** Import a drawing or picture: the row under Open File. Hidden without it. */
    onImport?: () => void;
  } = {},
): void {
  // Dedup: never stack two splashes (e.g. re-opened from the File menu).
  document.querySelector(".welcome-backdrop")?.remove();

  const recents = getRecents();
  const examples = getExamples();

  const draft = getDraftMeta();

  // A native <dialog> in the top layer; the inline styles defeat the UA's
  // dialog defaults (auto margins, fit-content sizing) so the element fills
  // the viewport and the CSS class handles layout. Scrolling lives on the
  // dialog itself: the card centres via margin:auto when it fits and stays
  // fully reachable on short laptop viewports when it doesn't.
  const backdrop = document.createElement("dialog");
  backdrop.className = "welcome-backdrop";
  backdrop.style.border = "none";
  backdrop.style.margin = "0";
  backdrop.style.maxWidth = "none";
  backdrop.style.maxHeight = "none";
  backdrop.style.width = "100%";
  backdrop.style.height = "100%";
  backdrop.style.display = "flex";
  backdrop.style.overflowY = "auto";
  backdrop.style.background = "rgba(15, 17, 23, 0.85)";

  // One close funnel: dismissable mode registers with the modal stack (the
  // stack's capture-phase Escape handler swallows the key before the native
  // <dialog> cancel can fire, so dismissal MUST go through it), and the
  // registration is disposed however the splash goes away.
  let unregister: () => void = () => {};
  let unsubLocale: () => void = () => {};
  let hubTabs: RecentAndHub | null = null;
  const closeSplash = (): void => {
    unsubLocale();
    hubTabs?.dispose();
    langMenu.dispose();
    unregister();
    backdrop.remove();
    if (closeCurrent === closeSplash) closeCurrent = null;
  };
  closeCurrent = closeSplash;

  const container = document.createElement("div");
  container.className = "welcome-container";

  // Header row: logo beside the intro copy, plus language menu on top-right.
  const header = document.createElement("div");
  header.className = "welcome-header";

  const logo = document.createElement("img");
  logo.src = "/rapidcam-logo.svg";
  logo.alt = "RapidCAM";
  logo.className = "welcome-logo";

  const welcome = document.createElement("div");
  welcome.className = "welcome-intro";
  welcome.style.flex = "1 1 auto";
  const welcomeHeading = document.createElement("p");
  welcomeHeading.className = "welcome-intro-heading";
  const welcomeBody = document.createElement("p");
  welcomeBody.className = "welcome-intro-body";
  welcome.append(welcomeHeading);
  if (recents.length === 0) welcome.append(welcomeBody);

  const langWrap = document.createElement("div");
  langWrap.className = "welcome-lang-wrap";
  langWrap.style.flex = "0 0 auto";
  const langMenu = new LanguageMenu(langWrap, backdrop);

  // The way out to rcamhub: the editor's own pill, in the same place the top bar
  // puts it (just left of the language menu). Up here, not a card under Start —
  // that column is already the tallest thing on a populated screen at the
  // smallest window, and a third card made it scroll (welcome-gallery e2e).
  const hubPill = createHubPill();
  const actions = document.createElement("div");
  actions.className = "welcome-header-actions";
  actions.append(hubPill, langWrap);

  header.append(logo, welcome, actions);

  const content = document.createElement("div");
  content.className = "welcome-content";

  // Left column: Start actions, then Recent — the convention of VS Code's
  // welcome page, Vectric's start screen and Office's Home. Your own work sits
  // directly under New/Open; the gallery on the right is for trying things.
  const leftCol = document.createElement("div");
  leftCol.className = "welcome-section welcome-section--start";

  const leftTitle = document.createElement("div");
  leftTitle.className = "welcome-section-title";
  leftCol.appendChild(leftTitle);

  const cards = document.createElement("div");
  cards.className = "welcome-cards";

  // Restore Draft Card (if it exists)
  let restoreCard: HTMLElement | null = null;
  let restoreTitle: HTMLElement | null = null;
  let restoreDesc: HTMLElement | null = null;
  if (draft) {
    restoreCard = document.createElement("div");
    restoreCard.className = "welcome-card welcome-card-restore";
    restoreCard.innerHTML = `
      <div class="welcome-card-icon welcome-card-icon-restore">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M23 4v6h-6"></path>
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
        </svg>
      </div>
      <div class="welcome-card-details">
        <div class="welcome-card-title"></div>
        <div class="welcome-card-desc"></div>
      </div>
    `;
    restoreTitle = restoreCard.querySelector(".welcome-card-title") as HTMLElement;
    restoreDesc = restoreCard.querySelector(".welcome-card-desc") as HTMLElement;
    restoreCard.addEventListener("click", () => {
      closeSplash();
      onRestoreDraft();
    });
    makeFocusable(restoreCard);
    cards.appendChild(restoreCard);
  }

  // New Project Card
  const newCard = document.createElement("div");
  newCard.className = "welcome-card";
  newCard.innerHTML = `
    <div class="welcome-card-icon">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
        <line x1="12" y1="8" x2="12" y2="16"></line>
        <line x1="8" y1="12" x2="16" y2="12"></line>
      </svg>
    </div>
    <div class="welcome-card-details">
      <div class="welcome-card-title"></div>
      <div class="welcome-card-desc"></div>
    </div>
  `;
  const newTitle = newCard.querySelector(".welcome-card-title") as HTMLElement;
  const newDesc = newCard.querySelector(".welcome-card-desc") as HTMLElement;
  newCard.addEventListener("click", () => {
    closeSplash();
    onNew();
  });

  // Open Project Card
  const openCard = document.createElement("div");
  openCard.className = "welcome-card";
  openCard.innerHTML = `
    <div class="welcome-card-icon">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
      </svg>
    </div>
    <div class="welcome-card-details">
      <div class="welcome-card-title"></div>
      <div class="welcome-card-desc"></div>
    </div>
  `;
  const openTitle = openCard.querySelector(".welcome-card-title") as HTMLElement;
  const openDesc = openCard.querySelector(".welcome-card-desc") as HTMLElement;
  openCard.addEventListener("click", () => {
    closeSplash();
    onOpen();
  });

  makeFocusable(newCard);
  cards.appendChild(newCard);
  makeFocusable(openCard);
  cards.appendChild(openCard);
  leftCol.appendChild(cards);

  // Import: a drawing or picture you already have. It sits on the Start heading's
  // line (CSS), not in the column's flow, because the column must not grow: it
  // scrolls on the smallest window. The formats are the tooltip.
  // Kept so a live language switch relabels it (relabel below), like every other label here.
  let importBtn: HTMLButtonElement | undefined;
  if (opts.onImport) {
    const onImport = opts.onImport;
    importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.className = "welcome-import";
    importBtn.textContent = t("welcome.importFile");
    importBtn.title = t("welcome.importFileDesc");
    importBtn.addEventListener("click", () => {
      closeSplash();
      onImport();
    });
    leftCol.appendChild(importBtn);
  }

  // Right column: the example gallery, the one part of the card that scrolls.
  const rightCol = document.createElement("div");
  rightCol.className = "welcome-section welcome-section--examples";

  // Recent — only shown when there are some. At most five (fileio's
  // MAX_RECENTS), so it never needs a scroll box of its own.
  //
  // With the rcamhub tab (see ui/welcomeHubDesigns.ts) the heading becomes the tab
  // strip and both lists share this slot, so it is mounted below, once the Recent
  // list exists.
  let recentTitle: HTMLElement | null = null;
  const recentTimeEls: { el: HTMLElement; timestamp: number }[] = [];
  const withHubTab = Boolean(opts.onOpenHubDesign) && hubTabWanted(recents.length > 0);
  let recentsList: HTMLElement | null = null;
  if (recents.length > 0) {
    if (!withHubTab) {
      recentTitle = document.createElement("div");
      recentTitle.className = "welcome-section-title";
      leftCol.appendChild(recentTitle);
    }

    const recentsContainer = document.createElement("div");
    recentsContainer.className = "welcome-recents";
    for (const r of recents) {
      const item = document.createElement("div");
      item.className = "welcome-recent-item";

      const thumb = document.createElement("div");
      thumb.className = "welcome-recent-thumb";
      const thumbSvg = renderThumbnailSvg(r.data);
      if (thumbSvg) {
        thumb.innerHTML = thumbSvg;
      } else {
        thumb.classList.add("welcome-recent-thumb--empty");
        thumb.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
        `;
      }

      const body = document.createElement("div");
      body.className = "welcome-recent-body";

      const nameSpan = document.createElement("span");
      nameSpan.className = "welcome-recent-name";
      nameSpan.textContent = r.name;
      nameSpan.title = r.name;

      const meta = document.createElement("div");
      meta.className = "welcome-recent-meta";
      const size = formatCanvasSize(
        r.data.canvas.width,
        r.data.canvas.height,
        unitOf(r.data.displayUnit),
      );
      const time = document.createElement("span");
      time.className = "welcome-recent-time";
      recentTimeEls.push({ el: time, timestamp: r.savedAt });
      meta.append(`${size} · `, time);

      body.appendChild(nameSpan);
      body.appendChild(meta);

      item.appendChild(thumb);
      item.appendChild(body);

      item.addEventListener("click", () => {
        closeSplash();
        onOpenRecent(r);
      });

      makeFocusable(item);
      recentsContainer.appendChild(item);
    }
    if (!withHubTab) leftCol.appendChild(recentsContainer);
    recentsList = recentsContainer;
  }
  if (withHubTab) {
    hubTabs = mountRecentAndHub({
      leftCol,
      recentsEl: recentsList,
      // The start screen stays up until the design has actually opened: at launch
      // nothing is behind it, so closing first and failing would strand an empty
      // editor.
      open: async (design) => {
        const opened = await opts.onOpenHubDesign?.(design);
        if (opened) closeSplash();
        return Boolean(opened);
      },
      formatTime: formatRelativeTime,
    });
  }

  // Examples — always offered, so a first-time user has a one-click way into a
  // real project instead of a blank canvas.
  let exTitle: HTMLElement | null = null;
  let emptyNotice: HTMLElement | null = null;
  const filterGroupRelabels: (() => void)[] = [];
  const exampleCardRelabels: (() => void)[] = [];

  if (examples.length > 0) {
    const exHeader = document.createElement("div");
    exHeader.className = "welcome-section-header";

    exTitle = document.createElement("div");
    exTitle.className = "welcome-section-title";
    exHeader.appendChild(exTitle);

    const filterContainer = document.createElement("div");
    filterContainer.className = "welcome-example-filters";

    type ProcessFilter = "all" | "cnc" | "laser" | "tufting";
    type StockFilter = "all" | "flat" | "rotary";

    let selectedProcess: ProcessFilter = "all";
    let selectedStock: StockFilter = "all";

    const cardItems: { card: HTMLElement; entry: ExampleEntry }[] = [];

    const applyFilter = () => {
      let visibleCount = 0;
      for (const item of cardItems) {
        const matchProcess =
          selectedProcess === "all" || item.entry.kind.process === selectedProcess;
        const matchStock = selectedStock === "all" || item.entry.kind.stock === selectedStock;
        const visible = matchProcess && matchStock;
        item.card.style.display = visible ? "" : "none";
        if (visible) visibleCount++;
      }
      if (emptyNotice) {
        emptyNotice.style.display = visibleCount === 0 ? "flex" : "none";
      }
    };

    const createFilterGroup = <T extends string>(
      getLabel: () => string,
      filterType: string,
      getAriaLabel: () => string,
      defs: { key: T; getBtnLabel: () => string; icon?: string }[],
      onSelect: (val: T) => void,
    ) => {
      const group = document.createElement("div");
      group.className = "welcome-filter-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", getAriaLabel());

      const span = document.createElement("span");
      span.className = "welcome-filter-label";
      span.textContent = getLabel();
      group.appendChild(span);

      const buttons: { btn: HTMLButtonElement; text: HTMLSpanElement; getBtnLabel: () => string; key: T }[] =
        [];
      for (const def of defs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "welcome-filter-btn";
        if (def.key === "all") btn.classList.add("welcome-filter-btn--active");
        btn.dataset.filterType = filterType;
        btn.dataset.value = def.key;
        // The label lives in its own span so a relabel (language change) can
        // replace the words without wiping the icon beside them.
        const text = document.createElement("span");
        text.textContent = def.getBtnLabel();
        if (def.icon) {
          const icon = document.createElement("span");
          icon.className = "welcome-filter-icon";
          icon.innerHTML = def.icon;
          btn.appendChild(icon);
        }
        btn.appendChild(text);
        btn.addEventListener("click", () => {
          for (const b of buttons) {
            b.btn.classList.toggle("welcome-filter-btn--active", b.key === def.key);
          }
          onSelect(def.key);
        });
        buttons.push({ btn, text, getBtnLabel: def.getBtnLabel, key: def.key });
        group.appendChild(btn);
      }

      filterGroupRelabels.push(() => {
        group.setAttribute("aria-label", getAriaLabel());
        span.textContent = getLabel();
        for (const b of buttons) {
          b.text.textContent = b.getBtnLabel();
        }
      });

      return group;
    };

    const processGroup = createFilterGroup(
      () => t("welcome.process"),
      "process",
      () => t("welcome.filterByProcess"),
      [
        { key: "all", getBtnLabel: () => t("welcome.filterAll") },
        { key: "cnc", getBtnLabel: () => t("welcome.filterCnc"), icon: PROCESS_ICONS.cnc },
        { key: "laser", getBtnLabel: () => t("welcome.filterLaser"), icon: PROCESS_ICONS.laser },
        // Only when there is a tufting example to show: a filter that always
        // empties the list is a button that lies about what is there.
        ...(examples.some((ex) => ex.kind.process === "tufting")
          ? [
              {
                key: "tufting" as const,
                getBtnLabel: () => t("welcome.filterTufting"),
                icon: PROCESS_ICONS.tufting,
              },
            ]
          : []),
      ],
      (val) => {
        selectedProcess = val;
        applyFilter();
      },
    );

    const stockGroup = createFilterGroup(
      () => t("welcome.stock"),
      "stock",
      () => t("welcome.filterByStock"),
      [
        { key: "all", getBtnLabel: () => t("welcome.filterAll") },
        { key: "flat", getBtnLabel: () => t("welcome.filterFlat") },
        { key: "rotary", getBtnLabel: () => t("welcome.filterRotary") },
      ],
      (val) => {
        selectedStock = val;
        applyFilter();
      },
    );

    filterContainer.appendChild(processGroup);
    filterContainer.appendChild(stockGroup);
    exHeader.appendChild(filterContainer);
    rightCol.appendChild(exHeader);

    const exContainer = document.createElement("div");
    exContainer.className = "welcome-example-grid";

    emptyNotice = document.createElement("div");
    emptyNotice.className = "welcome-recents-empty";
    emptyNotice.style.display = "none";
    emptyNotice.style.gridColumn = "1 / -1";
    exContainer.appendChild(emptyNotice);

    for (const ex of examples) {
      const card = document.createElement("div");
      card.className = "welcome-example-card";
      if (ex.featured) card.classList.add("welcome-example-card--featured");
      card.dataset.process = ex.kind.process;
      card.dataset.stock = ex.kind.stock;
      card.dataset.machineKind = ex.kind.machineKind;

      // Geometry preview — drops a first-time user straight into "I could make that".
      const thumb = document.createElement("div");
      thumb.className = "welcome-example-thumb";
      const svg = renderThumbnailSvg(ex.file);
      if (svg) thumb.innerHTML = svg;

      let badge: HTMLSpanElement | null = null;
      if (ex.featured) {
        badge = document.createElement("span");
        badge.className = "welcome-example-badge";
        thumb.appendChild(badge);
      }
      card.appendChild(thumb);

      const info = document.createElement("div");
      info.className = "welcome-example-info";

      const nameSpan = document.createElement("div");
      nameSpan.className = "welcome-example-name";
      nameSpan.textContent = ex.name;
      nameSpan.title = ex.name;
      info.appendChild(nameSpan);

      let desc: HTMLDivElement | null = null;
      if (ex.description) {
        desc = document.createElement("div");
        desc.className = "welcome-example-desc";
        desc.textContent = ex.description;
        info.appendChild(desc);
      }

      // Machine & stock kind, under the name rather than printed over the
      // drawing — on the thumbnail it covered the top-left of every part.
      const meta = document.createElement("div");
      meta.className = "welcome-example-meta";
      const kindBadge = document.createElement("span");
      kindBadge.className = `welcome-example-kind-badge ${ex.kind.badgeClass}`;
      const size = formatCanvasSize(
        ex.file.canvas.width,
        ex.file.canvas.height,
        unitOf(ex.file.displayUnit),
      );
      const opCount = ex.file.operations?.length ?? 0;
      const metaText = document.createTextNode("");
      meta.append(kindBadge, metaText);
      info.appendChild(meta);
      card.appendChild(info);

      exampleCardRelabels.push(() => {
        // Keyed by the file's stem: t() splits keys on ".", so "x.rcam" never resolved.
        const fn = ex.filename?.replace(/\.rcam$/i, "");
        const translatedName = fn ? t(`examples.${fn}.name`) : "";
        const displayName =
          translatedName && translatedName !== `examples.${fn}.name`
            ? translatedName
            : ex.name;
        nameSpan.textContent = displayName;
        nameSpan.title = displayName;

        if (desc) {
          const translatedDesc = fn ? t(`examples.${fn}.description`) : "";
          const displayDesc =
            translatedDesc && translatedDesc !== `examples.${fn}.description`
              ? translatedDesc
              : (ex.description ?? "");
          desc.textContent = displayDesc;
        }

        if (badge) badge.textContent = t("welcome.featured");
        kindBadge.textContent = getExampleKindBadgeText(ex.kind.machineKind, ex.kind.label);
        const opStr =
          opCount > 0
            ? `${size} · ${tPlural("welcome.toolpathCount", opCount)}`
            : size;
        metaText.nodeValue = opStr;
      });

      card.addEventListener("click", () => {
        closeSplash(); // see the Recent rows: never a bare backdrop.remove()
        onOpenExample(ex);
      });

      makeFocusable(card);
      exContainer.appendChild(card);
      cardItems.push({ card, entry: ex });
    }
    rightCol.appendChild(exContainer);
  }

  // Nothing to show at all (no recents, no bundled examples) — keep a hint.
  let emptyState: HTMLElement | null = null;
  if (recents.length === 0 && examples.length === 0) {
    emptyState = document.createElement("div");
    emptyState.className = "welcome-recents-empty";
    rightCol.appendChild(emptyState);
  }

  content.appendChild(leftCol);
  content.appendChild(rightCol);

  const footer = document.createElement("div");
  footer.className = "welcome-footer";

  // Deliberately visible (not display:none): screenshot-driven agents can only
  // discover what a human can see. Kept dim so humans skim past it.
  const aiHint = document.createElement("a");
  aiHint.className = "welcome-ai-hint";
  aiHint.href = "/llms.txt";
  aiHint.target = "_blank";
  aiHint.rel = "noopener noreferrer";
  footer.appendChild(aiHint);

  container.appendChild(header);
  container.appendChild(content);
  container.appendChild(footer);
  backdrop.appendChild(container);

  const relabel = () => {
    if (recents.length > 0) {
      welcomeHeading.textContent = t("welcome.welcomeBack");
    } else {
      welcomeHeading.textContent = t("welcome.welcomeTitle");
      welcomeBody.textContent = t("welcome.welcomeDesc");
    }

    leftTitle.textContent = t("welcome.start");
    if (restoreCard && restoreTitle && restoreDesc && draft) {
      restoreTitle.textContent = t("welcome.restoreDraft");
      restoreDesc.textContent = t("welcome.restoreDraftDesc", {
        name: draft.name,
        time: formatRelativeTime(draft.savedAt),
      });
    }
    newTitle.textContent = t("welcome.newProject");
    newDesc.textContent = t("welcome.newProjectDesc");
    openTitle.textContent = t("welcome.openFile");
    openDesc.textContent = t("welcome.openFileDesc");
    if (importBtn) {
      importBtn.textContent = t("welcome.importFile");
      importBtn.title = t("welcome.importFileDesc");
    }
    relabelHubPill(hubPill);

    if (recentTitle) recentTitle.textContent = t("welcome.recent");
    hubTabs?.relabel();
    for (const rt of recentTimeEls) {
      rt.el.textContent = formatRelativeTime(rt.timestamp);
    }

    if (exTitle) exTitle.textContent = t("welcome.examples");
    for (const r of filterGroupRelabels) r();
    if (emptyNotice) emptyNotice.textContent = t("welcome.noExamplesMatch");
    for (const r of exampleCardRelabels) r();
    if (emptyState) emptyState.textContent = t("welcome.noRecents");

    aiHint.textContent = t("welcome.aiDocsHint");
  };

  relabel();
  unsubLocale = onLocaleChange(() => relabel());

  if (opts.dismissable) {
    // Reopened mid-session (File → Start Screen): every card on the splash
    // replaces the current document, so the user needs a way to back out and
    // keep working — Escape (via the modal stack) or a click on the dimmed
    // area outside the card.
    unregister = registerModal(backdrop, closeSplash);
    backdrop.addEventListener("cancel", (e) => {
      e.preventDefault(); // the stack owns Escape; keep one close path
      closeSplash();
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeSplash();
    });
  } else {
    // At launch there is nothing behind the splash — strict modal: no Escape,
    // no click-outside. The user must choose an option to proceed.
    backdrop.addEventListener("cancel", (e) => e.preventDefault());
  }

  document.body.appendChild(backdrop);
  backdrop.showModal();
  // Now there is layout to measure: hold the Recent | rcamhub area at the Recent
  // list's height so switching tabs never moves the examples beside it.
  hubTabs?.lockHeight();
}
