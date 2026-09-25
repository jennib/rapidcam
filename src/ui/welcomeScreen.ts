import { getRecents, type RecentEntry } from "../io/fileio";
import { getExamples, type ExampleEntry } from "../io/examples";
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

/**
 * One style of date down the whole Recent list. It used to switch from "3d ago"
 * to "9/16/2026" at a week, so neighbouring rows read as two different formats.
 */
export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const secs = Math.floor((now - timestamp) / 1000);
  if (secs < 60) return "Just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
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
    if (closeCurrent === closeSplash) closeCurrent = null;
  };
  closeCurrent = closeSplash;

  const container = document.createElement("div");
  container.className = "welcome-container";

  // Header row: logo beside the intro copy. Stacking them (and parking the
  // intro below the columns) made the card ~150px taller than a 768px laptop
  // viewport can show.
  const header = document.createElement("div");
  header.className = "welcome-header";

  const logo = document.createElement("img");
  logo.src = "/rapidcam-logo.svg";
  logo.alt = "RapidCAM";
  logo.className = "welcome-logo";

  const welcome = document.createElement("div");
  welcome.className = "welcome-intro";
  // The introduction is for someone meeting the app. A returning user — anyone
  // with a recent project — gets the title alone, and the room goes to their work.
  welcome.innerHTML =
    recents.length > 0
      ? `<p class="welcome-intro-heading">Welcome back</p>`
      : `
    <p class="welcome-intro-heading">Welcome to RapidCAM</p>
    <p class="welcome-intro-body">RapidCAM is a parametric 2D CAD/CAM editor built for CNC and laser.
    Draw with fully constrained geometry and variables to keep your design exact as you iterate.
    When you're ready, generate G-code for profiles, pockets, V-carving, 3D relief carving,
    rotary 4th-axis, and laser engraving directly from your drawing.</p>
  `;

  const content = document.createElement("div");
  content.className = "welcome-content";

  // Left column: Start actions, then Recent — the convention of VS Code's
  // welcome page, Vectric's start screen and Office's Home. Your own work sits
  // directly under New/Open; the gallery on the right is for trying things.
  const leftCol = document.createElement("div");
  leftCol.className = "welcome-section welcome-section--start";

  const leftTitle = document.createElement("div");
  leftTitle.className = "welcome-section-title";
  leftTitle.textContent = "Start";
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

  // No "Resume Last Project" card: it was the first Recent row again, as a
  // bigger card. The Recent list below starts with that project.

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
      <div class="welcome-card-desc">Load an existing RapidCAM project</div>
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

  // Right column: the example gallery, the one part of the card that scrolls.
  const rightCol = document.createElement("div");
  rightCol.className = "welcome-section welcome-section--examples";

  // Recent — only shown when there are some. At most five (fileio's
  // MAX_RECENTS), so it never needs a scroll box of its own.
  if (recents.length > 0) {
    const recentTitle = document.createElement("div");
    recentTitle.className = "welcome-section-title";
    recentTitle.textContent = "Recent";
    leftCol.appendChild(recentTitle);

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

      const nameSpan = document.createElement("span");
      nameSpan.className = "welcome-recent-name";
      nameSpan.textContent = r.name;
      nameSpan.title = r.name;

      // Size and date on one quiet line under the name.
      const meta = document.createElement("div");
      meta.className = "welcome-recent-meta";
      const size = formatCanvasSize(
        r.data.canvas.width,
        r.data.canvas.height,
        unitOf(r.data.displayUnit),
      );
      const time = document.createElement("span");
      time.className = "welcome-recent-time";
      time.textContent = formatRelativeTime(r.savedAt);
      meta.append(`${size} · `, time);

      body.appendChild(nameSpan);
      body.appendChild(meta);

      item.appendChild(thumb);
      item.appendChild(body);

      item.addEventListener("click", () => {
        // closeSplash, not backdrop.remove(): a bare remove left the modal
        // stack registration and `closeCurrent` behind after File → Start Screen.
        closeSplash();
        onOpenRecent(r);
      });

      makeFocusable(item);
      recentsContainer.appendChild(item);
    }
    leftCol.appendChild(recentsContainer);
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
      label: string,
      filterType: string,
      defs: { key: T; label: string }[],
      onSelect: (val: T) => void,
    ) => {
      const group = document.createElement("div");
      group.className = "welcome-filter-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", `Filter by ${filterType}`);

      const span = document.createElement("span");
      span.className = "welcome-filter-label";
      span.textContent = label;
      group.appendChild(span);

      const buttons: HTMLButtonElement[] = [];
      for (const def of defs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "welcome-filter-btn";
        if (def.key === "all") btn.classList.add("welcome-filter-btn--active");
        btn.dataset.filterType = filterType;
        btn.dataset.value = def.key;
        btn.textContent = def.label;
        btn.addEventListener("click", () => {
          for (const b of buttons) {
            b.classList.toggle("welcome-filter-btn--active", b.dataset.value === def.key);
          }
          onSelect(def.key);
        });
        buttons.push(btn);
        group.appendChild(btn);
      }
      return group;
    };

    const processGroup = createFilterGroup(
      "Process:",
      "process",
      [
        { key: "all", label: "All" },
        { key: "cnc", label: "CNC" },
        { key: "laser", label: "Laser" },
      ],
      (val) => {
        selectedProcess = val;
        applyFilter();
      },
    );

    const stockGroup = createFilterGroup(
      "Stock:",
      "stock",
      [
        { key: "all", label: "All" },
        { key: "flat", label: "Flat" },
        { key: "rotary", label: "Rotary" },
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

    const emptyNotice = document.createElement("div");
    emptyNotice.className = "welcome-recents-empty";
    emptyNotice.style.display = "none";
    emptyNotice.style.gridColumn = "1 / -1";
    emptyNotice.textContent = "No examples match the selected filters.";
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

      // Machine & stock kind, under the name rather than printed over the
      // drawing — on the thumbnail it covered the top-left of every part.
      const meta = document.createElement("div");
      meta.className = "welcome-example-meta";
      const kindBadge = document.createElement("span");
      kindBadge.className = `welcome-example-kind-badge ${ex.kind.badgeClass}`;
      kindBadge.textContent = ex.kind.label;
      const size = formatCanvasSize(
        ex.file.canvas.width,
        ex.file.canvas.height,
        unitOf(ex.file.displayUnit),
      );
      const opCount = ex.file.operations?.length ?? 0;
      meta.append(
        kindBadge,
        opCount > 0 ? `${size} · ${opCount} toolpath${opCount !== 1 ? "s" : ""}` : size,
      );
      info.appendChild(meta);
      card.appendChild(info);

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
