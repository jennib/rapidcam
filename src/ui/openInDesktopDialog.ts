/**
 * File ▸ Open in Desktop App: hand the open design to RapidCAM on this computer.
 *
 * It goes as a file. The installers register `.rcam`, so opening the copy from the
 * browser's list of downloads opens the app. A `rapidcam://` link would save that
 * one click, but a browser passes only about 2,000 characters through such a link,
 * a published desktop app would not know it, and a page cannot tell that nothing
 * happened. This works in every browser, with every desktop app already installed.
 *
 * The copy is saved at once and the dialog says what to do with it, so the usual
 * case is one click here and one on the download.
 */
import { t } from "../i18n";
import { desktopAppLink } from "../io/desktopDownload";
import { registerModal } from "./modal";

/** `save` writes the copy and answers with its file name. */
export function openInDesktopApp(save: () => string): void {
  const name = save();

  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog open-in-desktop";
  dialog.style.width = "420px";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", t("openInDesktop.title"));
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("openInDesktop.title");
  hdr.appendChild(h);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  const line = (text: string, main = false): HTMLElement => {
    const p = document.createElement("p");
    p.style.cssText = main
      ? "margin:0 0 10px;font-size:13px;color:var(--text);line-height:1.45;overflow-wrap:anywhere;"
      : "margin:0 0 8px;font-size:12px;color:var(--text-dim);line-height:1.4;";
    p.textContent = text;
    body.appendChild(p);
    return p;
  };
  line(t("openInDesktop.saved", { name }), true);
  // Firefox can open the next one by itself, and says so only in a right-click menu.
  if (/firefox/i.test(navigator.userAgent)) line(t("openInDesktop.firefox"));
  line(t("openInDesktop.fallback"));
  line(`${t("openInDesktop.separate")} ${t("openInDesktop.setup")}`);
  const get = line(`${t("openInDesktop.without")} `);
  get.appendChild(desktopAppLink(t("menu.downloadDesktop")));

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const again = document.createElement("button");
  again.className = "btn";
  again.textContent = t("openInDesktop.again");
  again.addEventListener("click", () => save());
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn tp-apply-btn";
  closeBtn.textContent = t("common.close");
  ftr.append(again, closeBtn);
  dialog.append(hdr, body, ftr);

  const close = (): void => {
    dispose();
    backdrop.remove();
  };
  const dispose = registerModal(backdrop, close);
  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  closeBtn.focus();
}
