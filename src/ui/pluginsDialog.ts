/**
 * The Plugins dialog (Plugins ▸ Manage plugins…, Browse plugins…, Install from
 * file…; also Insert ▸ Plugins…): what is installed, the curated list,
 * installing, updating and removing.
 *
 * Plugins enter the app here and nowhere else, each on a click: a file the user
 * picks (a `.js` or a `.zip` package), an entry on the curated list, or a newer
 * release of a plugin already installed (src/plugins/updates.ts says where each
 * file may come from, and checks a listed one's hash). Whatever the source, the
 * file then goes through the same sandboxed install check and the same "Install
 * plugin?" question.
 *
 * The dialog says plainly what a plugin can and cannot do — the sandbox makes
 * the "cannot" true (src/plugins/sandboxHost.ts; e2e/plugins.e2e.ts drives a
 * hostile plugin against it) — and that a plugin is someone else's code, so its
 * shapes are worth a look before cutting.
 */

import { t } from "../i18n";
import { isNewerVersion } from "../../electron/version";
import type { PluginManifest } from "../plugins/definition";
import type { PluginManager } from "../plugins/manager";
import { readPluginPackage } from "../plugins/package";
import {
  type CatalogEntry,
  downloadPluginFile,
  type FetchLike,
  listedFor,
  type PluginUpdate,
  type PluginUpdates,
} from "../plugins/updates";
import { confirmDialog, registerModal } from "./modal";
import type { PluginsDialogOpen } from "./pluginsMenu";
import { toast } from "./toast";

/** Where "How to write a plugin" points: this site's copy, or the website's from the desktop app. */
function guideUrl(anchor = ""): string {
  const local = /^https?:$/.test(location.protocol);
  return `${local ? location.origin : "https://rapidcam.app"}/docs/plugins.md${anchor}`;
}

/** What a plugin adds: its Insert menu parts, then its controllers. */
const generatorNames = (m: PluginManifest): string =>
  [
    ...m.generators.map((g) => g.name),
    ...(m.posts ?? []).map((p) => t("plugins.postName", { name: p.name })),
    ...(m.toolImporters ?? []).map((r) => t("plugins.importerName", { name: r.name })),
    ...(m.commands ?? []).map((c) => t("plugins.commandName", { name: c.name })),
  ].join(", ");

/** A plugin with commands is the one kind that reads part of a design: say so wherever it is offered. */
const commandsNote = (m: PluginManifest): string => (m.commands?.length ? t("plugins.installCommands") : "");

const DIM = "font-size:12px;color:var(--text-dim);";

function lineDiv(text: string, css = ""): HTMLDivElement {
  const d = document.createElement("div");
  d.textContent = text;
  if (css) d.style.cssText = css;
  return d;
}

function button(label: string, primary = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = primary ? "btn tp-apply-btn" : "btn";
  b.textContent = label;
  return b;
}

function rowShell(id: string): { row: HTMLDivElement; text: HTMLDivElement; actions: HTMLDivElement } {
  const row = document.createElement("div");
  row.className = "tp-plugin-row";
  row.dataset.pluginId = id;
  row.style.cssText =
    "display:flex;align-items:flex-start;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:5px;";
  const text = document.createElement("div");
  text.style.cssText = `flex:1;min-width:0;${DIM}`;
  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;flex-direction:column;gap:4px;align-items:stretch;";
  row.append(text, actions);
  return { row, text, actions };
}

export function openPluginsDialog(
  manager: PluginManager,
  updates: PluginUpdates,
  fetchFn: FetchLike = (u, i) => fetch(u, i),
  /** Which tab to open on, and whether to go straight to the file picker (Plugins menu). */
  how: PluginsDialogOpen = { tab: "installed" },
): void {
  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog tp-plugins";
  dialog.style.width = "500px";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", t("plugins.title"));
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("plugins.title");
  hdr.appendChild(h);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;";
  dialog.appendChild(body);

  const intro = document.createElement("p");
  intro.style.cssText = "margin:0;font-size:12px;line-height:1.45;color:var(--text);";
  intro.textContent = t("plugins.intro");
  const caution = document.createElement("p");
  caution.style.cssText = "margin:0;font-size:12px;line-height:1.45;color:var(--text-dim);";
  caution.textContent = t("plugins.caution");
  const notKept = document.createElement("p");
  notKept.style.cssText = "margin:0;font-size:12px;color:#e0a555;display:none;";
  notKept.textContent = t("plugins.notPersistent");
  body.append(intro, caution, notKept);
  void manager.persistent().then((kept) => {
    notKept.style.display = kept ? "none" : "";
  });

  // ── Tabs ──
  const tabs = document.createElement("div");
  tabs.className = "tp-plugins-tabs";
  tabs.setAttribute("role", "tablist");
  const installedTab = button(t("plugins.tabInstalled"));
  const browseTab = button(t("plugins.tabBrowse"));
  for (const b of [installedTab, browseTab]) {
    b.className = "tp-plugins-tab";
    b.setAttribute("role", "tab");
    tabs.appendChild(b);
  }
  body.appendChild(tabs);

  const list = document.createElement("div");
  list.className = "tp-plugins-list";
  list.setAttribute("role", "tabpanel");
  list.style.cssText = "display:flex;flex-direction:column;gap:6px;max-height:300px;overflow:auto;";
  const browse = document.createElement("div");
  browse.className = "tp-plugins-browse";
  browse.setAttribute("role", "tabpanel");
  browse.style.cssText = "display:none;flex-direction:column;gap:6px;max-height:300px;overflow:auto;";
  body.append(list, browse);

  const status = document.createElement("div");
  status.setAttribute("role", "status");
  status.style.cssText = "font-size:12px;min-height:16px;white-space:pre-line;";
  body.appendChild(status);
  const say = (text: string, error = false): void => {
    status.textContent = text;
    status.style.color = error ? "#e05555" : "var(--text-dim)";
  };

  let tab: "installed" | "browse" = "installed";
  let catalog: CatalogEntry[] | null = null;
  let catalogProblem: string | null = null;
  let busy = false;

  const select = (which: typeof tab): void => {
    tab = which;
    installedTab.classList.toggle("tp-plugins-tab--active", which === "installed");
    browseTab.classList.toggle("tp-plugins-tab--active", which === "browse");
    installedTab.setAttribute("aria-selected", String(which === "installed"));
    browseTab.setAttribute("aria-selected", String(which === "browse"));
    list.style.display = which === "installed" ? "flex" : "none";
    browse.style.display = which === "browse" ? "flex" : "none";
    if (which === "browse" && !catalog && !catalogProblem) void loadCatalog();
    render();
  };

  const loadCatalog = async (): Promise<void> => {
    renderBrowse();
    try {
      catalog = await updates.list();
      catalogProblem = null;
    } catch (e) {
      catalogProblem = (e as Error).message;
    }
    renderBrowse();
  };

  /**
   * The one install path: read the file (a `.js` or a package), run the
   * sandboxed check, ask, install. `expect` pins the id and version a download
   * was offered under.
   */
  const installBytes = async (
    getBytes: () => Promise<Uint8Array>,
    expect?: { id: string; version: string },
    notes?: string,
  ): Promise<void> => {
    if (busy) return;
    busy = true;
    setButtonsDisabled(true);
    say(t("plugins.checking"));
    try {
      const pkg = await readPluginPackage(await getBytes());
      const manifest = await manager.inspect(pkg.source);
      if (expect && (manifest.id !== expect.id || manifest.version !== expect.version)) {
        throw new Error(t("plugins.notAsOffered", { got: `${manifest.id} ${manifest.version}`, want: `${expect.id} ${expect.version}` }));
      }
      const prev = manager.list().find((p) => p.manifest.id === manifest.id)?.manifest;
      say("");
      const base = prev
        ? t("plugins.replaceConfirm", {
            name: manifest.name,
            old: prev.version,
            version: manifest.version,
            names: generatorNames(manifest),
          })
        : t("plugins.installConfirm", {
            name: manifest.name,
            version: manifest.version,
            names: generatorNames(manifest),
          });
      const reads = commandsNote(manifest);
      const told = reads ? `${base}\n\n${reads}` : base;
      const ok = await confirmDialog({
        title: t("plugins.installTitle"),
        message: notes ? `${told}\n\n${t("plugins.whatsNew")}\n${notes.slice(0, 600)}` : told,
        confirmLabel: t("plugins.installButton"),
      });
      if (!ok) return;
      await manager.install(pkg.source, { readme: pkg.readme, expect });
      updates.settle();
      toast(prev ? t("plugins.updated", { name: manifest.name, version: manifest.version }) : t("plugins.installed", { name: manifest.name }));
    } catch (e) {
      say(t("plugins.invalid", { message: (e as Error).message }), true);
    } finally {
      busy = false;
      setButtonsDisabled(false);
    }
  };

  const installUpdate = (u: PluginUpdate): Promise<void> =>
    installBytes(() => downloadPluginFile(fetchFn, u), { id: u.id, version: u.version }, u.notes);

  const installListed = (e: CatalogEntry): Promise<void> =>
    installBytes(() => downloadPluginFile(fetchFn, e), { id: e.id, version: e.version });

  const actionButtons = new Set<HTMLButtonElement>();
  const setButtonsDisabled = (off: boolean): void => {
    for (const b of actionButtons) if (b.isConnected) b.disabled = off || b.dataset.locked === "1";
    installBtn.disabled = off;
    checkBtn.disabled = off;
  };
  const action = (b: HTMLButtonElement): HTMLButtonElement => {
    actionButtons.add(b);
    b.disabled = busy || b.dataset.locked === "1";
    return b;
  };

  const renderInstalled = (): void => {
    list.replaceChildren();
    const plugins = manager.list();
    const pending = updates.available().length;
    installedTab.textContent = pending > 0 ? `${t("plugins.tabInstalled")} (${pending})` : t("plugins.tabInstalled");
    if (plugins.length === 0) {
      list.appendChild(lineDiv(t("plugins.empty"), `padding:10px;${DIM}`));
      return;
    }
    for (const p of plugins) {
      const m = p.manifest;
      const { row, text, actions } = rowShell(m.id);
      text.appendChild(lineDiv(`${m.name} ${m.version}`, "font-size:13px;color:var(--text);"));
      for (const line of [
        m.author ? t("plugins.by", { author: m.author }) : "",
        m.description ?? "",
        t("plugins.adds", { names: generatorNames(m) }),
        commandsNote(m),
      ].filter(Boolean)) {
        text.appendChild(lineDiv(line));
      }
      if (p.readme) {
        const details = document.createElement("details");
        details.style.cssText = "margin-top:4px;";
        const summary = document.createElement("summary");
        summary.textContent = t("plugins.readme");
        summary.style.cssText = "cursor:pointer;";
        const pre = document.createElement("div");
        pre.className = "tp-plugin-readme";
        pre.style.cssText =
          "white-space:pre-wrap;max-height:160px;overflow:auto;margin-top:4px;padding:6px;border:1px solid var(--border);border-radius:4px;";
        pre.textContent = p.readme;
        details.append(summary, pre);
        text.appendChild(details);
      }
      const u = updates.for(m.id);
      if (u) {
        const up = action(button(t("plugins.updateTo", { version: u.version }), true));
        up.classList.add("tp-plugin-update");
        up.addEventListener("click", () => void installUpdate(u));
        actions.appendChild(up);
        if (u.pageUrl) {
          const link = document.createElement("a");
          link.href = u.pageUrl;
          link.target = "_blank";
          link.rel = "noopener";
          link.textContent = t("plugins.whatsNew");
          link.style.cssText = "font-size:11px;text-align:center;";
          actions.appendChild(link);
        }
      }
      const removeBtn = action(button(t("plugins.remove")));
      removeBtn.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: t("plugins.removeTitle"),
          message: t("plugins.removeConfirm", { name: m.name }),
          confirmLabel: t("plugins.remove"),
          danger: true,
        });
        if (!ok) return;
        await manager.uninstall(m.id);
        updates.settle();
        toast(t("plugins.removed", { name: m.name }));
      });
      actions.appendChild(removeBtn);
      list.appendChild(row);
    }
  };

  const renderBrowse = (): void => {
    browse.replaceChildren();
    if (catalogProblem) {
      browse.appendChild(lineDiv(t("plugins.listUnavailable", { message: catalogProblem }), "padding:10px;font-size:12px;color:#e05555;"));
      return;
    }
    if (!catalog) {
      browse.appendChild(lineDiv(t("plugins.listLoading"), `padding:10px;${DIM}`));
      return;
    }
    const installed = manager.list();
    for (const tier of ["official", "community"] as const) {
      const heading = lineDiv(t(tier === "official" ? "plugins.official" : "plugins.community"),
        "font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--text-dim);margin-top:4px;");
      heading.className = "tp-plugins-tier";
      browse.appendChild(heading);
      const entries = catalog.filter((e) => e.tier === tier);
      if (entries.length === 0 && tier === "official") {
        heading.remove();
        continue;
      }
      if (entries.length === 0) {
        const none = lineDiv(t("plugins.noCommunity"), `padding:4px 9px;${DIM}`);
        const link = document.createElement("a");
        link.href = guideUrl("#getting-onto-the-plugin-list");
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = ` ${t("plugins.addYours")}`;
        none.appendChild(link);
        browse.appendChild(none);
        continue;
      }
      for (const e of entries) {
        const { row, text, actions } = rowShell(e.id);
        row.classList.add("tp-plugin-listed");
        text.appendChild(lineDiv(`${e.name} ${e.version}`, "font-size:13px;color:var(--text);"));
        if (e.author) text.appendChild(lineDiv(t("plugins.by", { author: e.author })));
        if (e.description) text.appendChild(lineDiv(e.description));
        const have = installed.find((p) => p.manifest.id === e.id);
        let b: HTMLButtonElement;
        if (!have) {
          b = button(t("plugins.installButton"), true);
          b.addEventListener("click", () => void installListed(e));
        } else if (!listedFor(have, catalog)) {
          // A different plugin that shares the id: the list must not replace it.
          b = button(t("plugins.idTaken"));
          b.dataset.locked = "1";
        } else if (isNewerVersion(e.version, have.manifest.version)) {
          b = button(t("plugins.updateTo", { version: e.version }), true);
          b.addEventListener("click", () => void installListed(e));
        } else {
          b = button(t("plugins.isInstalled"));
          b.dataset.locked = "1";
        }
        actions.appendChild(action(b));
        browse.appendChild(row);
      }
    }
  };

  const render = (): void => {
    renderInstalled();
    if (tab === "browse") renderBrowse();
  };

  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".js,.zip,text/javascript,application/javascript,application/zip";
  file.style.display = "none";
  file.addEventListener("change", () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    void installBytes(async () => new Uint8Array(await f.arrayBuffer()));
  });
  dialog.appendChild(file);

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const guide = document.createElement("a");
  guide.href = guideUrl();
  guide.target = "_blank";
  guide.rel = "noopener";
  guide.textContent = t("plugins.howTo");
  guide.style.cssText = "margin-right:auto;font-size:12px;align-self:center;";
  const checkBtn = button(t("plugins.checkUpdates"));
  checkBtn.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    setButtonsDisabled(true);
    say(t("plugins.checkingUpdates"));
    try {
      const found = await updates.checkNow();
      catalog = await updates.list();
      catalogProblem = null;
      say(found.length === 0 ? t("plugins.upToDate") : t("plugins.updatesFound", { count: found.length }));
    } catch (e) {
      say(t("plugins.checkFailed", { message: (e as Error).message }), true);
    } finally {
      busy = false;
      setButtonsDisabled(false);
      render();
    }
  });
  const installBtn = button(t("plugins.install"), true);
  installBtn.addEventListener("click", () => file.click());
  const closeBtn = button(t("common.close"));
  ftr.append(guide, checkBtn, installBtn, closeBtn);
  dialog.appendChild(ftr);

  installedTab.addEventListener("click", () => select("installed"));
  browseTab.addEventListener("click", () => select("browse"));

  const stopManager = manager.onChange(render);
  const stopUpdates = updates.onChange(render);
  let unregister: () => void = () => {};
  const close = (): void => {
    stopManager();
    stopUpdates();
    unregister();
    backdrop.remove();
  };
  unregister = registerModal(backdrop, close);
  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", close);

  select(how.tab);
  document.body.appendChild(backdrop);
  installBtn.focus();
  // Plugins ▸ Install from file…: the picker opens over the dialog, which then
  // asks "Install plugin?" exactly as its own button does.
  if (how.pickFile) file.click();
}
