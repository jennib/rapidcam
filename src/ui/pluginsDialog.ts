/**
 * Insert ▸ Plugins…: what is installed, installing from a file, removing.
 *
 * The one place plugins enter the app is the file picker here. The dialog says
 * plainly what a plugin can and cannot do — the sandbox makes the "cannot" true
 * (src/plugins/sandboxHost.ts; e2e/plugins.e2e.ts drives a hostile plugin
 * against it) — and that a plugin is someone else's code, so its shapes are
 * worth a look before cutting.
 */

import { t } from "../i18n";
import type { PluginManifest } from "../plugins/definition";
import type { PluginManager } from "../plugins/manager";
import { confirmDialog, registerModal } from "./modal";
import { toast } from "./toast";

/** Where "How to write a plugin" points: this site's copy, or the website's from the desktop app. */
function guideUrl(): string {
  const local = /^https?:$/.test(location.protocol);
  return `${local ? location.origin : "https://rapidcam.app"}/docs/plugins.md`;
}

const generatorNames = (m: PluginManifest): string => m.generators.map((g) => g.name).join(", ");

export function openPluginsDialog(manager: PluginManager): void {
  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog tp-plugins";
  dialog.style.width = "460px";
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

  const list = document.createElement("div");
  list.className = "tp-plugins-list";
  list.style.cssText = "display:flex;flex-direction:column;gap:6px;max-height:280px;overflow:auto;";
  body.appendChild(list);

  const status = document.createElement("div");
  status.setAttribute("role", "status");
  status.style.cssText = "font-size:12px;min-height:16px;white-space:pre-line;";
  body.appendChild(status);
  const say = (text: string, error = false): void => {
    status.textContent = text;
    status.style.color = error ? "#e05555" : "var(--text-dim)";
  };

  const render = (): void => {
    list.replaceChildren();
    const plugins = manager.list();
    if (plugins.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = "padding:10px;font-size:12px;color:var(--text-dim);";
      empty.textContent = t("plugins.empty");
      list.appendChild(empty);
      return;
    }
    for (const p of plugins) {
      const m = p.manifest;
      const row = document.createElement("div");
      row.className = "tp-plugin-row";
      row.dataset.pluginId = m.id;
      row.style.cssText =
        "display:flex;align-items:flex-start;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:5px;";
      const text = document.createElement("div");
      text.style.cssText = "flex:1;min-width:0;font-size:12px;color:var(--text-dim);";
      const title = document.createElement("div");
      title.style.cssText = "font-size:13px;color:var(--text);";
      title.textContent = `${m.name} ${m.version}`;
      text.appendChild(title);
      const lines = [
        m.author ? t("plugins.by", { author: m.author }) : "",
        m.description ?? "",
        t("plugins.adds", { names: generatorNames(m) }),
      ].filter(Boolean);
      for (const line of lines) {
        const d = document.createElement("div");
        d.textContent = line;
        text.appendChild(d);
      }
      const removeBtn = document.createElement("button");
      removeBtn.className = "btn";
      removeBtn.textContent = t("plugins.remove");
      removeBtn.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: t("plugins.removeTitle"),
          message: t("plugins.removeConfirm", { name: m.name }),
          confirmLabel: t("plugins.remove"),
          danger: true,
        });
        if (!ok) return;
        await manager.uninstall(m.id);
        toast(t("plugins.removed", { name: m.name }));
      });
      row.append(text, removeBtn);
      list.appendChild(row);
    }
  };

  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".js,text/javascript,application/javascript";
  file.style.display = "none";
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    installBtn.disabled = true;
    say(t("plugins.checking"));
    try {
      const source = await f.text();
      const manifest = await manager.inspect(source);
      const prev = manager.list().find((p) => p.manifest.id === manifest.id)?.manifest;
      say("");
      const ok = await confirmDialog({
        title: t("plugins.installTitle"),
        message: prev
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
            }),
        confirmLabel: t("plugins.installButton"),
      });
      if (!ok) return;
      await manager.install(source);
      toast(t("plugins.installed", { name: manifest.name }));
    } catch (e) {
      say(t("plugins.invalid", { message: (e as Error).message }), true);
    } finally {
      installBtn.disabled = false;
    }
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
  const installBtn = document.createElement("button");
  installBtn.className = "btn tp-apply-btn";
  installBtn.textContent = t("plugins.install");
  installBtn.addEventListener("click", () => file.click());
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn";
  closeBtn.textContent = t("common.close");
  ftr.append(guide, installBtn, closeBtn);
  dialog.appendChild(ftr);

  const stopListening = manager.onChange(render);
  let unregister: () => void = () => {};
  const close = (): void => {
    stopListening();
    unregister();
    backdrop.remove();
  };
  unregister = registerModal(backdrop, close);
  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", close);

  render();
  document.body.appendChild(backdrop);
  installBtn.focus();
}
