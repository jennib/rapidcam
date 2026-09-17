import { getRecents, type RecentEntry } from "../io/fileio";
import {
  getExamples,
  getExampleKind,
  type ExampleEntry,
  type ExampleKindInfo,
} from "../io/examples";
import { renderThumbnailSvg } from "./entityThumbnail";
import { getDraftMeta } from "../io/draftStore";
import { registerModal } from "./modal";
import { formatCanvasSize, type Unit } from "../core/units";

/**
 * A persisted `displayUnit` is typed `string` (see fileio's RcamFile), so narrow
 * it rather than casting: anything that isn't "in" renders as mm, which is what
 * the geometry actually is.
 */
function unitOf(displayUnit: string | undefined): Unit {
  return displayUnit === "in" ? "in" : "mm";
}

function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const secs = Math.floor(diff / 1000);
  if (secs < 60) return "Just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

/**
 * Make a click-only card reachable from the keyboard: role=button plus
 * Enter/Space activation, so a keyboard user can start or open a project from
 * the welcome screen. The cards stay <div>s because a <button> cannot hold the
 * block-level icon/details markup.
 */
function makeFocusable(card: HTMLElement): void {
  card.setAttribute("role", "button");
  card.tabIndex = 0;
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      card.click();
    }
  });
}

export function showWelcomeScreen(
  onNew: () => void,
  onOpen: () => void,
  onOpenRecent: (entry: RecentEntry) => void,
  onRestoreDraft: () => void,
  onOpenExample: (entry: ExampleEntry) => void,
  opts: { dismissable?: boolean } = {},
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
  const closeSplash = (): void => {
    unregister();
    backdrop.remove();
  };

  const container = document.createElement("div");
  container.className = "welcome-container";

  // Header row: logo beside the intro copy. Stacking them (and parking the
  // intro below the columns) made the card ~150px taller than a 768px laptop
  // viewport can show.
  const header = document.createElement("div");
  header.className = "welcome-header";

  const logo = document.createElement("img");
  logo.src = "/rcam-logo.svg";
  logo.alt = "rcam";
  logo.className = "welcome-logo";

  const welcome = document.createElement("div");
  welcome.className = "welcome-intro";
  welcome.innerHTML = `
    <p class="welcome-intro-heading">Welcome to rcam</p>
    <p class="welcome-intro-body">rcam is a parametric 2D CAD/CAM editor built for CNC and laser.
    Draw with fully constrained geometry and variables to keep your design exact as you iterate. 
    When you're ready, generate G-code for profiles, pockets, V-carving, 3D relief carving, 
    rotary 4th-axis, and laser engraving directly from your drawing.</p>
  `;

  const content = document.createElement("div");
  content.className = "welcome-content";

  // Left column (Actions)
  const leftCol = document.createElement("div");
  leftCol.className = "welcome-section";

  const leftTitle = document.createElement("div");
  leftTitle.className = "welcome-section-title";
  leftTitle.textContent = "Quick Start";
  leftCol.appendChild(leftTitle);

  const cards = document.createElement("div");
  cards.className = "welcome-cards";

  // Restore Draft Card (if it exists)
  if (draft) {
    const restoreCard = document.createElement("div");
    restoreCard.className = "welcome-card welcome-card-restore";
    restoreCard.innerHTML = `
      <div class="welcome-card-icon welcome-card-icon-restore">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M23 4v6h-6"></path>
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
        </svg>
      </div>
      <div class="welcome-card-details">
        <div class="welcome-card-title">Restore Unsaved Draft</div>
        <div class="welcome-card-desc">Recover "${draft.name}" (${formatRelativeTime(draft.savedAt)})</div>
      </div>
    `;
    restoreCard.addEventListener("click", () => {
      closeSplash();
      onRestoreDraft();
    });
    makeFocusable(restoreCard);
    cards.appendChild(restoreCard);
  }

  // Resume Last Project Card (if recents exist)
  if (recents.length > 0) {
    const lastProject = recents[0];
    const resumeCard = document.createElement("div");
    resumeCard.className = "welcome-card welcome-card-resume";
    resumeCard.innerHTML = `
      <div class="welcome-card-icon welcome-card-icon-resume">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="5 3 19 12 5 21 5 3"></polygon>
        </svg>
      </div>
      <div class="welcome-card-details">
        <div class="welcome-card-title">Resume Last Project</div>
        <div class="welcome-card-desc">Open "${lastProject.name}"</div>
      </div>
    `;
    resumeCard.addEventListener("click", () => {
      closeSplash();
      onOpenRecent(lastProject);
    });

    // Geometry preview on the right of the card, mirroring the example gallery —
    // makes "resume" concrete rather than a bare filename.
    const resumeSvg = renderThumbnailSvg(lastProject.data);
    if (resumeSvg) {
      const thumb = document.createElement("div");
      thumb.className = "welcome-card-thumb";
      thumb.innerHTML = resumeSvg;
      resumeCard.appendChild(thumb);
    }

    makeFocusable(resumeCard);
    cards.appendChild(resumeCard);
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
      <div class="welcome-card-title">New Project</div>
      <div class="welcome-card-desc">Start a new drawing from scratch</div>
    </div>
  `;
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
      <div class="welcome-card-title">Open File</div>
      <div class="welcome-card-desc">Load an existing rcam project</div>
    </div>
  `;
  openCard.addEventListener("click", () => {
    closeSplash();
    onOpen();
  });

  makeFocusable(newCard);
  cards.appendChild(newCard);
  makeFocusable(openCard);
  cards.appendChild(openCard);
  leftCol.appendChild(cards);

  // Right column (Recent files + Examples)
  const rightCol = document.createElement("div");
  rightCol.className = "welcome-section";

  // Recent Projects — only shown when there are some.
  if (recents.length > 0) {
    const rightTitle = document.createElement("div");
    rightTitle.className = "welcome-section-title";
    rightTitle.textContent = "Recent Projects";
    rightCol.appendChild(rightTitle);

    const recentsContainer = document.createElement("div");
    recentsContainer.className = "welcome-recents";
    for (const r of recents) {
      const item = document.createElement("div");
      item.className = "welcome-recent-item";

      // Geometry thumbnail — recents carry the full document, so no extra
      // async load is needed to draw it.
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

      const header = document.createElement("div");
      header.className = "welcome-recent-header";

      const nameSpan = document.createElement("span");
      nameSpan.className = "welcome-recent-name";
      nameSpan.textContent = r.name;
      nameSpan.title = r.name;

      const timeSpan = document.createElement("span");
      timeSpan.className = "welcome-recent-time";
      timeSpan.textContent = formatRelativeTime(r.savedAt);

      header.appendChild(nameSpan);
      header.appendChild(timeSpan);

      const meta = document.createElement("div");
      meta.className = "welcome-recent-meta";
      meta.textContent = formatCanvasSize(
        r.data.canvas.width,
        r.data.canvas.height,
        unitOf(r.data.displayUnit),
      );

      body.appendChild(header);
      body.appendChild(meta);

      item.appendChild(thumb);
      item.appendChild(body);

      item.addEventListener("click", () => {
        backdrop.remove();
        onOpenRecent(r);
      });

      makeFocusable(item);
      recentsContainer.appendChild(item);
    }
    rightCol.appendChild(recentsContainer);
  }

  // Examples — always offered, so a first-time user has a one-click way into a
  // real project instead of a blank canvas.
  if (examples.length > 0) {
    const exHeader = document.createElement("div");
    exHeader.className = "welcome-section-header";

    const exTitle = document.createElement("div");
    exTitle.className = "welcome-section-title";
    exTitle.textContent = "Examples";
    exHeader.appendChild(exTitle);

    const filterContainer = document.createElement("div");
    filterContainer.className = "welcome-example-filters";

    type ProcessFilter = "all" | "cnc" | "laser";
    type StockFilter = "all" | "flat" | "rotary";

    let selectedProcess: ProcessFilter = "all";
    let selectedStock: StockFilter = "all";

    const cardItems: { card: HTMLElement; kind: ExampleKindInfo }[] = [];
    const processButtons: HTMLButtonElement[] = [];
    const stockButtons: HTMLButtonElement[] = [];

    const applyFilter = () => {
      let visibleCount = 0;
      for (const item of cardItems) {
        const matchProcess = selectedProcess === "all" || item.kind.process === selectedProcess;
        const matchStock = selectedStock === "all" || item.kind.stock === selectedStock;
        const visible = matchProcess && matchStock;
        item.card.style.display = visible ? "" : "none";
        if (visible) visibleCount++;
      }
      if (emptyNotice) {
        emptyNotice.style.display = visibleCount === 0 ? "flex" : "none";
      }
    };

    // Process filter group: All | CNC | Laser
    const processGroup = document.createElement("div");
    processGroup.className = "welcome-filter-group";
    processGroup.setAttribute("role", "group");
    processGroup.setAttribute("aria-label", "Filter by process");

    const processLabel = document.createElement("span");
    processLabel.className = "welcome-filter-label";
    processLabel.textContent = "Process:";
    processGroup.appendChild(processLabel);

    const processDefs: { key: ProcessFilter; label: string }[] = [
      { key: "all", label: "All" },
      { key: "cnc", label: "CNC" },
      { key: "laser", label: "Laser" },
    ];

    for (const def of processDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "welcome-filter-btn";
      if (def.key === "all") btn.classList.add("welcome-filter-btn--active");
      btn.dataset.filterType = "process";
      btn.dataset.value = def.key;
      btn.textContent = def.label;
      btn.addEventListener("click", () => {
        selectedProcess = def.key;
        for (const b of processButtons) {
          b.classList.toggle("welcome-filter-btn--active", b.dataset.value === def.key);
        }
        applyFilter();
      });
      processButtons.push(btn);
      processGroup.appendChild(btn);
    }

    // Stock filter group: All | Flat | Rotary
    const stockGroup = document.createElement("div");
    stockGroup.className = "welcome-filter-group";
    stockGroup.setAttribute("role", "group");
    stockGroup.setAttribute("aria-label", "Filter by stock");

    const stockLabel = document.createElement("span");
    stockLabel.className = "welcome-filter-label";
    stockLabel.textContent = "Stock:";
    stockGroup.appendChild(stockLabel);

    const stockDefs: { key: StockFilter; label: string }[] = [
      { key: "all", label: "All" },
      { key: "flat", label: "Flat" },
      { key: "rotary", label: "Rotary" },
    ];

    for (const def of stockDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "welcome-filter-btn";
      if (def.key === "all") btn.classList.add("welcome-filter-btn--active");
      btn.dataset.filterType = "stock";
      btn.dataset.value = def.key;
      btn.textContent = def.label;
      btn.addEventListener("click", () => {
        selectedStock = def.key;
        for (const b of stockButtons) {
          b.classList.toggle("welcome-filter-btn--active", b.dataset.value === def.key);
        }
        applyFilter();
      });
      stockButtons.push(btn);
      stockGroup.appendChild(btn);
    }

    filterContainer.appendChild(processGroup);
    filterContainer.appendChild(stockGroup);
    exHeader.appendChild(filterContainer);
    rightCol.appendChild(exHeader);

    const exContainer = document.createElement("div");
    exContainer.className = "welcome-example-grid";

    const emptyNotice = document.createElement("div");
    emptyNotice.className = "welcome-recents-empty";
    emptyNotice.style.display = "none";
    emptyNotice.style.gridColumn = "1 / -1";
    emptyNotice.textContent = "No examples match the selected filters.";
    exContainer.appendChild(emptyNotice);
    for (const ex of examples) {
      const kindInfo = getExampleKind(ex.file);
      const card = document.createElement("div");
      card.className = "welcome-example-card";
      if (ex.featured) card.classList.add("welcome-example-card--featured");
      card.dataset.process = kindInfo.process;
      card.dataset.stock = kindInfo.stock;
      card.dataset.machineKind = kindInfo.machineKind;

      // Geometry preview — drops a first-time user straight into "I could make that".
      const thumb = document.createElement("div");
      thumb.className = "welcome-example-thumb";
      const svg = renderThumbnailSvg(ex.file);
      if (svg) thumb.innerHTML = svg;

      // Machine & stock kind badge
      const kindBadge = document.createElement("span");
      kindBadge.className = `welcome-example-kind-badge ${kindInfo.badgeClass}`;
      kindBadge.textContent = kindInfo.label;
      thumb.appendChild(kindBadge);

      if (ex.featured) {
        const badge = document.createElement("span");
        badge.className = "welcome-example-badge";
        badge.textContent = "Featured";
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

      if (ex.description) {
        const desc = document.createElement("div");
        desc.className = "welcome-example-desc";
        desc.textContent = ex.description;
        info.appendChild(desc);
      }

      const meta = document.createElement("div");
      meta.className = "welcome-example-meta";
      const size = formatCanvasSize(
        ex.file.canvas.width,
        ex.file.canvas.height,
        unitOf(ex.file.displayUnit),
      );
      const opCount = ex.file.operations?.length ?? 0;
      meta.textContent =
        opCount > 0 ? `${size} · ${opCount} toolpath${opCount !== 1 ? "s" : ""}` : size;
      info.appendChild(meta);
      card.appendChild(info);

      card.addEventListener("click", () => {
        backdrop.remove();
        onOpenExample(ex);
      });

      makeFocusable(card);
      exContainer.appendChild(card);
      cardItems.push({ card, kind: kindInfo });
    }
    rightCol.appendChild(exContainer);
  }

  // Nothing to show at all (no recents, no bundled examples) — keep a hint.
  if (recents.length === 0 && examples.length === 0) {
    const emptyState = document.createElement("div");
    emptyState.className = "welcome-recents-empty";
    emptyState.textContent = "No recent files. Start by creating a new project!";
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
  aiHint.textContent = "AI agents: docs at rcamhub.com/llms.txt";
  footer.appendChild(aiHint);

  header.appendChild(logo);
  header.appendChild(welcome);
  container.appendChild(header);
  container.appendChild(content);
  container.appendChild(footer);
  backdrop.appendChild(container);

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
}
