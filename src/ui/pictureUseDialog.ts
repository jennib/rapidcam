/**
 * What an imported picture is for: outlines to cut, or tones to carve.
 *
 * A picture used to go straight to the carving dialog. Someone who dropped a photo
 * of their tools to make a drawer insert had to place it as a carving first and
 * then find Trace Outline in Properties. Neither answer can be guessed from the
 * pixels, so it is asked, once, before anything is added.
 */

import { t } from "../i18n";
import { registerModal } from "./modal";

export type PictureUse = "trace" | "tone";

/**
 * Resolves to the choice, or null if the user backed out (Escape, a click outside,
 * or Cancel), which cancels the import. `laser` picks the words: a laser engraves
 * tones, a router carves them.
 */
export function choosePictureUse(opts: {
  fileName: string;
  laser: boolean;
}): Promise<PictureUse | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.id = "picture-use-backdrop";
    backdrop.className = "tp-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "tp-dialog";
    dialog.style.width = "400px";
    dialog.addEventListener("click", (e) => e.stopPropagation());
    backdrop.appendChild(dialog);

    const hdr = document.createElement("div");
    hdr.className = "tp-dialog-header";
    const h3 = document.createElement("h3");
    h3.textContent = t("pictureUse.title");
    hdr.appendChild(h3);
    dialog.appendChild(hdr);

    const body = document.createElement("div");
    body.className = "tp-dialog-body";
    const intro = document.createElement("div");
    intro.style.cssText = "font-size:13px;color:var(--text);line-height:1.5";
    intro.textContent = t("pictureUse.intro", { name: opts.fileName });
    body.appendChild(intro);

    let settled = false;
    const finish = (use: PictureUse | null) => {
      if (settled) return;
      settled = true;
      dispose();
      backdrop.remove();
      resolve(use);
    };
    const dispose = registerModal(backdrop, () => finish(null));

    const choice = (use: PictureUse, title: string, gloss: string): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.className = "btn";
      btn.dataset.use = use;
      btn.style.cssText =
        "display:block;width:100%;text-align:left;margin-top:10px;padding:9px 12px;line-height:1.4";
      const head = document.createElement("div");
      head.style.cssText = "font-weight:600;font-size:13px";
      head.textContent = title;
      const sub = document.createElement("div");
      sub.style.cssText = "font-size:12px;opacity:0.75;white-space:normal";
      sub.textContent = gloss;
      btn.append(head, sub);
      btn.addEventListener("click", () => finish(use));
      body.appendChild(btn);
      return btn;
    };
    const first = choice("trace", t("pictureUse.trace"), t("pictureUse.traceNote"));
    if (opts.laser) choice("tone", t("pictureUse.engrave"), t("pictureUse.engraveNote"));
    else choice("tone", t("pictureUse.carve"), t("pictureUse.carveNote"));
    dialog.appendChild(body);

    const ftr = document.createElement("div");
    ftr.className = "tp-dialog-footer";
    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.textContent = t("importScale.cancelImport");
    cancel.addEventListener("click", () => finish(null));
    ftr.appendChild(cancel);
    dialog.appendChild(ftr);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(null);
    });

    document.body.appendChild(backdrop);
    // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
    first.focus();
  });
}
