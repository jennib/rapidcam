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
  // The left-aligned, scrolling card Machine Settings uses. On its own, About's
  // card centres everything in it, tick boxes and all.
  container.className = "about-dialog post-settings-dialog";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const title = document.createElement("h2");
  title.className = "post-settings-title";
  title.textContent = t("cam.suggestTitle");

  const intro = document.createElement("p");
  intro.className = "post-settings-note";
  intro.textContent = t("cam.suggestIntro");

  container.append(closeBtn, title, intro);

  const picks: { op: CAMOperation; box: HTMLInputElement }[] = [];

  const addBtn = document.createElement("button");
  addBtn.className = "btn btn-primary";

  const refreshAdd = () => {
    const n = picks.filter((p) => p.box.checked).length;
    addBtn.disabled = n === 0;
    addBtn.textContent = `${t("cam.suggestAdd")} (${n})`;
  };

  if (suggestions.ops.length === 0) {
    const none = document.createElement("p");
    none.style.cssText = "font-size:13px;margin:0;";
    none.textContent = t("cam.suggestNoneProposed");
    container.appendChild(none);
  }

  const list = document.createElement("div");

  for (const op of suggestions.ops) {
    const row = document.createElement("label");
    row.className = "suggest-row";

    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    box.addEventListener("change", refreshAdd);

    const text = document.createElement("div");
    const name = document.createElement("div");
    name.className = "suggest-name";
    name.textContent = op.name;
    const gloss = document.createElement("div");
    gloss.className = "post-settings-note";
    gloss.textContent = kindGloss(op);
    text.append(name, gloss);

    row.append(box, text);
    list.appendChild(row);
    picks.push({ op, box });
  }
  if (picks.length > 0) container.appendChild(list);

  if (suggestions.skipped.length > 0) {
    const skipped = document.createElement("div");
    const heading = document.createElement("div");
    heading.className = "suggest-name";
    heading.textContent = t("cam.suggestSkippedTitle");
    skipped.appendChild(heading);
    for (const s of suggestions.skipped) {
      const line = document.createElement("div");
      line.className = "suggest-skipped";
      line.textContent = skipText(s);
      skipped.appendChild(line);
    }
    container.appendChild(skipped);
  }

  const footer = document.createElement("div");
  footer.className = "post-settings-buttons";

  const cancel = document.createElement("button");
  cancel.className = "btn";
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
