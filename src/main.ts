import "./style.css";
import { installErrorCapture, startAnalytics } from "./analytics";
import { App } from "./app";
import { installLongTaskWatch, longTasks } from "./core/longTasks";
import { migrateLegacyStorage } from "./core/storageMigration";
import { readThreadSwitch } from "./core/threadSwitch";
import { applyUiScale, getUiScale } from "./core/uiScale";
import { onLocaleChange, t } from "./i18n";
import { desktopBridge, installDesktopFileOpen } from "./io/desktopBridge";
import { consumeOAuthCallback } from "./io/hubAuth";
import { installFileDrop } from "./ui/fileDrop";
import { currentScreenFacts, needsDesktopGate, showMobileGate } from "./ui/mobileGate";
import { PanelDock } from "./ui/panelDock";
import { initTooltips } from "./ui/tooltip";
import { closeWelcomeScreen } from "./ui/welcomeScreen";
import { syncColorsFromTheme } from "./view/colors";

declare global {
  interface Window {
    /** Dev-only inspection hook for automated UI verification (absent in prod builds). */
    __app?: App;
    /** Dev-only: blocks over 200ms this session, worst first. See core/longTasks.ts. */
    __longTasks?: typeof longTasks;
  }
}

function wireRightPanelTabs(): void {
  const tabs = document.querySelectorAll<HTMLButtonElement>(".rtab");
  const panels = document.querySelectorAll<HTMLElement>(".rtab-content");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      tabs.forEach((t) => {
        t.classList.toggle("active", t === tab);
      });
      panels.forEach((p) => {
        p.classList.toggle("active", p.dataset.panel === target);
      });
    });
  });

  const relabel = () => {
    tabs.forEach((tab) => {
      if (tab.dataset.tab === "draw") tab.textContent = t("tabs.design");
      else if (tab.dataset.tab === "cam") tab.textContent = t("tabs.toolpaths");
    });
    const f3d = document.getElementById("floating-3d-btn");
    if (f3d) {
      f3d.title = t("view.toggle3d");
      f3d.setAttribute("aria-label", t("view.toggle3d"));
    }
    const f3dClose = document.getElementById("floating-3d-close-btn");
    if (f3dClose) {
      f3dClose.title = t("view.close3d");
      f3dClose.setAttribute("aria-label", t("view.close3d"));
    }
  };
  relabel();
  onLocaleChange(relabel);
}

function showMobileWarning(): boolean {
  const screen = currentScreenFacts();
  if (!needsDesktopGate(screen)) return false;
  showMobileGate(bootApp, screen);
  return true;
}

function bootApp(): void {
  readThreadSwitch(window.location.search);
  // Pull the CSS theme tokens into the canvas palette before anything renders.
  syncColorsFromTheme();
  // Before the panels are built, so a saved interface size is what the first
  // frame paints rather than something that jumps a moment after it appears.
  applyUiScale(getUiScale());
  initTooltips();

  const canvas = document.getElementById("scene") as HTMLCanvasElement | null;
  const palette = document.getElementById("toolpalette");
  const designtree = document.getElementById("design-tree-container");
  const topbar = document.getElementById("topbar");
  const layersbar = document.getElementById("layersbar");
  const settingsbar = document.getElementById("settingsbar");
  const propertiesbar = document.getElementById("propertiesbar");
  const cambar = document.getElementById("cambar");
  const variablesbar = document.getElementById("variablesbar");
  const constraintbar = document.getElementById("constraintbar");
  const alignbar = document.getElementById("alignbar");
  const comparebar = document.getElementById("comparebar");
  const comparelist = document.getElementById("comparelist");
  const statusbar = document.getElementById("statusbar");
  const canvasHost = document.getElementById("canvas-host");
  const webglHost = document.getElementById("webgl-host");
  const splitDivider = document.getElementById("split-divider");

  if (
    !canvas ||
    !palette ||
    !designtree ||
    !topbar ||
    !layersbar ||
    !settingsbar ||
    !propertiesbar ||
    !cambar ||
    !variablesbar ||
    !constraintbar ||
    !alignbar ||
    !comparebar ||
    !comparelist ||
    !statusbar ||
    !canvasHost ||
    !webglHost ||
    !splitDivider
  ) {
    throw new Error("rcam: required DOM elements are missing");
  }

  const app = new App(canvas, {
    palette,
    designtree,
    topbar,
    layersbar,
    settingsbar,
    propertiesbar,
    cambar,
    variablesbar,
    constraintbar,
    alignbar,
    comparebar,
    comparelist,
    statusbar,
    canvasHost,
    webglHost,
    splitDivider,
  });
  wireRightPanelTabs();
  // After App: the panels must have built their titles, and the stock card its place above them.
  new PanelDock({
    rightPanel: document.getElementById("right-panel")!,
    tabs: {
      draw: {
        button: document.querySelector<HTMLElement>('.rtab[data-tab="draw"]')!,
        content: document.querySelector<HTMLElement>('.rtab-content[data-panel="draw"]')!,
      },
      cam: {
        button: document.querySelector<HTMLElement>('.rtab[data-tab="cam"]')!,
        content: document.querySelector<HTMLElement>('.rtab-content[data-panel="cam"]')!,
      },
    },
    leftDock: document.getElementById("left-dock")!,
    leftColumn: document.querySelector<HTMLElement>(".left-dock-column")!,
    floatLayer: document.getElementById("float-dock")!,
    mainArea: document.getElementById("main-area")!,
    panels: { propertiesbar, variablesbar, layersbar, settingsbar, cambar },
  });
  // Desktop app only: files opened from the OS (double-click, "Open with").
  installDesktopFileOpen(async (text, name, handle) => {
    if (await app.project.openFileText(text, name, handle)) closeWelcomeScreen();
  });
  // A file dropped on the window runs the same importer as the menu item for it.
  installFileDrop({
    onFile: async (kind, file) => {
      // The start screen is for choosing what to open; a dropped file is the
      // answer, so take it down first (a no-op when it isn't showing).
      if (kind === "rcam") {
        if (await app.project.openDropped(file)) closeWelcomeScreen();
        return;
      }
      // The start screen is a browser-level modal: nothing can be shown over it.
      closeWelcomeScreen();
      if (kind === "setup") return app.loadSetupFile(file);
      await app.project.importFile(kind, file);
    },
  });
  startAnalytics();
  // Desktop direct downloads only: a quiet "RapidCAM x.y.z is available".
  // Deferred so it never competes with startup, and loaded lazily so the web
  // build doesn't carry it in the startup bundle. Silent on any failure.
  if (desktopBridge()) {
    setTimeout(() => {
      void (async () => {
        const [{ findDesktopUpdate }, { showUpdateNotice }] = await Promise.all([
          import("./io/updateCheck"),
          import("./ui/updateNotice"),
        ]);
        const update = await findDesktopUpdate(__APP_VERSION__);
        if (update) showUpdateNotice(update);
      })().catch(() => {});
    }, 5000);
  }
  // Dev-only inspection hook for automated UI verification (stripped from prod builds).
  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) {
    window.__app = app;
    window.__longTasks = longTasks;
  }
}

// Before everything, the one case that is not the editor at all: this page load
// is the rcamhub sign-in popup coming back with an OAuth code. It relays the
// code to the window that asked and closes — booting a whole editor inside a
// sign-in popup would be slow, and would run a second autosave against the
// first window's storage. See io/hubAuth.ts.
const isOAuthCallback = consumeOAuthCallback();

// FIRST, ahead of every other statement here: move the RapidCAM rename's legacy
// localStorage keys to their new addresses. Nothing in this module's imports
// reads storage at import time, so this is genuinely the earliest read.
//
// The ordering against `installErrorCapture` below is load-bearing, not
// stylistic. Analytics consent is one of the migrated keys, and consent is
// three-state: granted, denied, and never-asked. Reading it before the move
// would find the new address empty and treat a user who had already answered as
// never-asked — re-prompting someone who granted, and, far worse, quietly
// reopening the question for someone who DENIED.
if (!isOAuthCallback) bootEverything();

function bootEverything(): void {
  migrateLegacyStorage();

  // Before anything runs, so a failure during App construction or draft restore is
  // reported too. Consent-gated internally — installing early captures nothing on
  // its own.
  installErrorCapture();
  // Likewise early: boot and document restore are themselves candidates for the
  // blocks this watches for.
  installLongTaskWatch();

  if (!showMobileWarning()) bootApp();
}
