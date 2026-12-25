/**
 * Updates, from "there is one" to installed. What happens depends on where this
 * copy of RapidCAM came from (electron/updater.ts `UpdateMethod`):
 *
 *  - an installed desktop app downloads the new version here, with progress, then
 *    closes itself and starts the installer;
 *  - the Microsoft Store version asks the Store, and opens the Store's page;
 *  - a browser tab offers to refresh.
 *
 * Each step is a button. Nothing downloads, closes or reloads by itself, and
 * unsaved work is dealt with first (leaveForUpdate.ts).
 */
import { t } from "../i18n";
import { type DesktopBridge, desktopBridge, type UpdateFailure } from "../io/desktopBridge";
import { desktopDownloadUrl } from "../io/desktopDownload";
import { type DesktopUpdate, dismissUpdate, lookForDesktopUpdate } from "../io/updateCheck";
import { newerWebBuild, WEB_CHECK_INTERVAL_MS } from "../io/webUpdate";
import { type OpenProject, readyToLeave } from "./leaveForUpdate";
import { toast } from "./toast";
import { UpdateNotice } from "./updateNotice";

/** `ProjectManager`, as far as updating is concerned. */
export interface UpdatableProject extends OpenProject {
  /** The user has already answered for the unsaved work: don't ask on the way out. */
  allowLeaving(): void;
}

/** After start-up, so the check never competes with it. */
const FIRST_CHECK_MS = 5000;
/**
 * How often a desktop app left open sees whether a check is due: once a day, or the
 * next time round after one that reached nobody (io/updateCheck.ts).
 */
const DESKTOP_RECHECK_MS = 60 * 60 * 1000;

const notice = new UpdateNotice();
let project: UpdatableProject | null = null;
/** A download is running or waiting to be installed: a check must not cover it up. */
let busy = false;

/** Start watching for updates. Returns a function that stops. */
export function startUpdateChecks(open: UpdatableProject): () => void {
  project = open;
  const bridge = desktopBridge();
  return bridge ? watchDesktop(bridge) : watchWeb();
}

// ─── Desktop ─────────────────────────────────────────────────────────────────

function watchDesktop(bridge: DesktopBridge): () => void {
  const check = (starting: boolean) => void checkDesktop(bridge, { starting }).catch(() => {});
  const first = setTimeout(() => check(true), FIRST_CHECK_MS);
  const again = setInterval(() => check(false), DESKTOP_RECHECK_MS);
  return () => {
    clearTimeout(first);
    clearInterval(again);
  };
}

/** Help ▸ Check for Updates. Asks now, and always answers. */
export async function checkForUpdatesNow(): Promise<void> {
  const bridge = desktopBridge();
  if (bridge) await checkDesktop(bridge, { asked: true });
}

async function checkDesktop(
  bridge: DesktopBridge,
  { asked = false, starting = false }: { asked?: boolean; starting?: boolean },
): Promise<void> {
  if (busy) return;
  const { update, reached } = await lookForDesktopUpdate(__APP_VERSION__, { asked, starting });
  // The user can have pressed Update during a slow check.
  if (busy) return;
  if (update) offer(bridge, update);
  else if (asked) {
    toast(reached ? t("update.none", { version: __APP_VERSION__ }) : t("update.checkFailed"), 5000);
  }
}

function offer(bridge: DesktopBridge, update: DesktopUpdate): void {
  const updates = bridge.updates;
  const later = {
    label: t("export.later"),
    run: () => {
      dismissUpdate(update.version);
      notice.close();
    },
  };
  const whatsNew = { label: t("update.whatsNew"), href: update.url };

  if (update.method === "store" && updates) {
    notice.show({
      title: t("update.available", { version: update.version }),
      detail: t("update.storeHow"),
      main: { label: t("update.openStore"), run: () => void openStore(updates) },
      other: later,
    });
    return;
  }
  if (update.method === "none" || !updates) {
    notice.show({
      title: t("update.available", { version: update.version }),
      detail: update.message,
      main: { label: t("update.download"), href: update.url },
      other: later,
    });
    return;
  }
  notice.show({
    title: t("update.available", { version: update.version }),
    detail: update.message,
    link: whatsNew,
    main: { label: t("update.now"), run: () => void download(updates, update) },
    other: later,
  });
}

type Updates = NonNullable<DesktopBridge["updates"]>;

async function download(updates: Updates, update: DesktopUpdate): Promise<void> {
  if (busy) return;
  busy = true;
  notice.show({
    title: t("update.downloading", { version: update.version }),
    progress: true,
    other: { label: t("common.cancel"), run: () => void updates.cancel() },
  });
  const stop = updates.onProgress((p) => notice.progress(p.received, p.total));
  const result = await updates
    .download(update.version)
    .catch(() => ({ ok: false, reason: "failed" }) as const);
  stop();
  if (result.ok) {
    offerInstall(updates, update);
    return;
  }
  busy = false;
  if (result.reason === "cancelled") notice.close();
  else failed(updates, update, result.reason);
}

function offerInstall(updates: Updates, update: DesktopUpdate): void {
  notice.show({
    title: t("update.ready", { version: update.version }),
    detail: t(
      update.method === "dmg"
        ? "update.howDmg"
        : update.method === "restart"
          ? "update.howRestart"
          : "update.howInstaller",
    ),
    main: {
      label: update.method === "restart" ? t("update.restart") : t("update.install"),
      run: () => void install(updates, update),
    },
    // Not `dismissUpdate`: it is downloaded, so ask again next time.
    other: {
      label: t("export.later"),
      run: () => {
        busy = false;
        notice.close();
      },
    },
  });
}

let installing = false;

async function install(updates: Updates, update: DesktopUpdate): Promise<void> {
  if (!project || installing) return;
  installing = true;
  try {
    const go = await readyToLeave(project, {
      title: t("update.ready", { version: update.version }),
      saveAndGo: t("update.saveAndInstall"),
      goWithoutSaving: t("update.installWithoutSaving"),
    });
    if (!go) return; // The notice is still there for when they are ready.
    // On success the app is closing and this never answers.
    const result = await updates.install().catch(() => ({ ok: false, reason: "failed" }) as const);
    if (!result.ok) {
      busy = false;
      failed(updates, update, result.reason);
    }
  } finally {
    installing = false;
  }
}

function failed(updates: Updates, update: DesktopUpdate, reason: UpdateFailure): void {
  notice.show({
    title: t("update.failed", { version: update.version }),
    detail: t(
      reason === "network"
        ? "update.failedNetwork"
        : reason === "damaged"
          ? "update.failedDamaged"
          : "update.failedOther",
    ),
    link: { label: t("update.getItYourself"), href: desktopDownloadUrl() },
    main: { label: t("update.tryAgain"), run: () => void download(updates, update) },
    other: { label: t("common.close"), run: () => notice.close() },
  });
}

/** The Store closes RapidCAM when it updates it, so the work is saved before it opens. */
async function openStore(updates: Updates): Promise<void> {
  if (!project || installing) return;
  installing = true;
  try {
    const go = await readyToLeave(project, {
      title: t("update.openStore"),
      saveAndGo: t("update.saveAndOpenStore"),
      goWithoutSaving: t("update.openStoreWithoutSaving"),
    });
    if (!go) return;
    await updates.openStore();
    notice.close();
  } finally {
    installing = false;
  }
}

// ─── Web ─────────────────────────────────────────────────────────────────────

function watchWeb(): () => void {
  let lastLook = Date.now(); // The page is new: it just loaded the latest.
  let saidLaterTo: string | null = null;

  const look = async (force = false) => {
    if (document.visibilityState === "hidden") return;
    if (!force && Date.now() - lastLook < WEB_CHECK_INTERVAL_MS) return;
    lastLook = Date.now();
    const build = await newerWebBuild();
    if (!build || build === saidLaterTo || notice.isOpen) return;
    notice.show({
      title: t("update.webAvailable"),
      detail: t("update.webHow"),
      main: { label: t("update.refresh"), run: () => void refresh() },
      other: {
        label: t("export.later"),
        run: () => {
          saidLaterTo = build;
          notice.close();
        },
      },
    });
  };
  const onFront = () => void look();
  // Vite's own event: part of the app could not be loaded. After a deploy that is
  // because the old build's files are gone, so say why the click did nothing.
  const onMissingPart = () => {
    saidLaterTo = null;
    void look(true);
  };
  document.addEventListener("visibilitychange", onFront);
  window.addEventListener("focus", onFront);
  window.addEventListener("vite:preloadError", onMissingPart);
  const timer = setInterval(onFront, WEB_CHECK_INTERVAL_MS);
  return () => {
    document.removeEventListener("visibilitychange", onFront);
    window.removeEventListener("focus", onFront);
    window.removeEventListener("vite:preloadError", onMissingPart);
    clearInterval(timer);
  };
}

async function refresh(): Promise<void> {
  if (!project || installing) return;
  installing = true;
  try {
    const go = await readyToLeave(project, {
      title: t("update.refresh"),
      saveAndGo: t("update.saveAndRefresh"),
      goWithoutSaving: t("update.refreshWithoutSaving"),
    });
    if (!go) return;
    project.allowLeaving();
    window.location.reload();
  } finally {
    installing = false;
  }
}
