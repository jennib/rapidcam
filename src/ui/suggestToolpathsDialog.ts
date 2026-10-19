/**
 * The proposal list behind CAM ▸ Suggest Toolpaths: what the drawing rules would
 * cut, and each shape they could not place with the reason. Nothing is added
 * here. The caller receives the operations the user kept ticked.
 */
import type { CAMOperation } from "../cam/types";
import type { DrawingSkip, DrawingSuggestions } from "../generators/drawingSuggest";
import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import { registerModal } from "./modal";

/** The plain-language gloss beside each operation, so the kind is not guessed at. */
function kindGloss(op: CAMOperation): string {
  if (op.type === "vcarve") return t("cam.suggestGlossVCarve");
  if (op.type === "drill") return t("cam.suggestGlossDrill");
  if (op.side === "inside") return t("cam.suggestGlossInside");
  return t("cam.suggestGlossOutside");
}

function skipText(s: DrawingSkip): string {
  switch (s.reason) {
    case "open":
      return t("cam.suggestSkipOpen");
    case "text":
      return t("cam.suggestSkipText");
    case "image":
      return t("cam.suggestSkipImage");
    case "deep":
      return t("cam.suggestSkipDeep");
    case "tooSmall":
      return t("cam.suggestSkipTooSmall", { d: String(s.diameter ?? "") });
    case "parentCut":
      return t("cam.suggestSkipParentCut");
    case "partlyCut":
      return t("cam.suggestSkipPartlyCut");
  }
}

/**
 * Open the proposal list. `onAdd` receives only the operations the user kept
 * ticked, and is called after the dialog has closed.
 */
export function openSuggestToolpathsDialog(
  doc: CADDocument,
  suggestions: DrawingSuggestions,
  onAdd: (ops: CAMOperation[]) => void,
): void {
  const backdrop = document.createElement("div");
  backdrop.className = "welcome-backdrop";
  // Same layer as the other modal dialogs, so a confirm opened from here stacks above.
  backdrop.style.zIndex = "1000";

  // Every proposed shape stays lit on the canvas while the list is open.
  const litIds = suggestions.ops.flatMap((o) => o.entityIds);
  doc.toolpathHighlightIds = litIds.length > 0 ? new Set(litIds) : null;
  doc.emitChange();

  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    doc.toolpathHighlightIds = null;
    doc.emitChange();
    backdrop.remove();
  };

  const container = document.createElement("div");
  container.className = "about-dialog";
  container.style.maxWidth = "560px";
  container.style.maxHeight = "85vh";
  container.style.overflowY = "auto";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const title = document.createElement("h2");
  title.style.cssText = "margin:0 0 6px 0;font-size:18px;";
  title.textContent = t("cam.suggestTitle");

  const intro = document.createElement("p");
  intro.style.cssText = "font-size:13px;color:var(--text-dim);margin:0 0 14px 0;";
  intro.textContent = t("cam.suggestIntro");

  container.append(closeBtn, title, intro);

  const picks: { op: CAMOperation; box: HTMLInputElement }[] = [];

  const addBtn = document.createElement("button");
  addBtn.className = "cam-add-btn";

  const refreshAdd = () => {
    const n = picks.filter((p) => p.box.checked).length;
    addBtn.disabled = n === 0;
    addBtn.textContent = `${t("cam.suggestAdd")} (${n})`;
  };

  if (suggestions.ops.length === 0) {
    const none = document.createElement("p");
    none.style.cssText = "font-size:13px;margin:0 0 10px 0;";
    none.textContent = t("cam.suggestNoneProposed");
    container.appendChild(none);
  }

  for (const op of suggestions.ops) {
    const row = document.createElement("label");
    row.style.cssText =
      "display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--border);cursor:pointer;";

    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    box.style.marginTop = "3px";
    box.addEventListener("change", refreshAdd);

    const text = document.createElement("div");
    const name = document.createElement("div");
    name.style.cssText = "font-size:13px;font-weight:600;";
    name.textContent = op.name;
    const gloss = document.createElement("div");
    gloss.style.cssText = "font-size:12px;color:var(--text-dim);";
    gloss.textContent = kindGloss(op);
    text.append(name, gloss);

    row.append(box, text);
    container.appendChild(row);
    picks.push({ op, box });
  }

  if (suggestions.skipped.length > 0) {
    const heading = document.createElement("div");
    heading.style.cssText = "font-size:13px;font-weight:600;margin:16px 0 4px 0;";
    heading.textContent = t("cam.suggestSkippedTitle");
    container.appendChild(heading);
    for (const s of suggestions.skipped) {
      const line = document.createElement("div");
      line.style.cssText = "font-size:12px;color:var(--text-dim);padding:3px 0;";
      line.textContent = skipText(s);
      container.appendChild(line);
    }
  }

  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:16px;";

  const cancel = document.createElement("button");
  cancel.className = "cam-add-btn";
  cancel.textContent = t("cam.suggestCancel");
  cancel.addEventListener("click", () => close());

  addBtn.addEventListener("click", () => {
    const chosen = picks.filter((p) => p.box.checked).map((p) => p.op);
    close();
    if (chosen.length > 0) onAdd(chosen);
  });

  refreshAdd();
  footer.append(cancel, addBtn);
  container.appendChild(footer);
  backdrop.appendChild(container);
  document.body.appendChild(backdrop);

  unregister = registerModal(backdrop, close);
}
