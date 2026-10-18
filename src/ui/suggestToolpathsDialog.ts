/**
 * The proposal list behind CAM ▸ Suggest Toolpaths: what the drawing rules would
 * cut, and each shape they could not place with the reason. On the desktop app
 * the list can also be refined by the model, with the user's own key (see
 * generators/aiPlan.ts). Nothing is added here. The caller receives the
 * operations the user kept ticked.
 */
import type { AiFailure } from "../../electron/aiRequest";
import { opsFromPlan, PLAN_MAX_SHAPES, parsePlanReply, planRequest, planSummary } from "../generators/aiPlan";
import type { CAMOperation } from "../cam/types";
import type { DrawingSkip, DrawingSuggestions } from "../generators/drawingSuggest";
import { desktopBridge } from "../io/desktopBridge";
import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import { confirmAiSend, ensureAiKey } from "./aiKeyPrompt";
import { registerModal } from "./modal";
import { toast } from "./toast";

/** The plain-language gloss beside each operation, so the kind is not guessed at. */
function kindGloss(op: CAMOperation): string {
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

function aiFailureText(reason: AiFailure): string {
  switch (reason) {
    case "no-key":
      return t("cam.aiErrNoKey");
    case "rejected-key":
      return t("cam.aiErrRejectedKey");
    case "rate-limit":
      return t("cam.aiErrRate");
    case "overloaded":
      return t("cam.aiErrOverloaded");
    case "server":
      return t("cam.aiErrServer");
    case "network":
      return t("cam.aiErrNetwork");
    case "bad-request":
      return t("cam.aiErrBadRequest");
    default:
      return t("cam.aiErrParse");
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

  // The shapes the list currently offers stay lit on the canvas while it is open.
  const litFor = (ops: CAMOperation[]) => {
    const ids = ops.flatMap((o) => o.entityIds);
    doc.toolpathHighlightIds = ids.length > 0 ? new Set(ids) : null;
    doc.emitChange();
  };
  litFor(suggestions.ops);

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

  let picks: { op: CAMOperation; box: HTMLInputElement }[] = [];

  const addBtn = document.createElement("button");
  addBtn.className = "cam-add-btn";

  const refreshAdd = () => {
    const n = picks.filter((p) => p.box.checked).length;
    addBtn.disabled = n === 0;
    addBtn.textContent = `${t("cam.suggestAdd")} (${n})`;
  };

  // The rows, rebuilt whenever the offered list changes (rules, or the AI's plan).
  const list = document.createElement("div");
  container.appendChild(list);

  const renderList = (ops: CAMOperation[]) => {
    list.replaceChildren();
    picks = [];
    if (ops.length === 0) {
      const none = document.createElement("p");
      none.style.cssText = "font-size:13px;margin:0 0 10px 0;";
      none.textContent = t("cam.suggestNoneProposed");
      list.appendChild(none);
    }
    for (const op of ops) {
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
      list.appendChild(row);
      picks.push({ op, box });
    }
    litFor(ops);
    refreshAdd();
  };
  renderList(suggestions.ops);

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

  // Refine with AI: desktop only. Absent in the browser, and in shells older than the feature.
  const bridge = desktopBridge();
  if (bridge?.ai) {
    const ai = bridge.ai;
    const section = document.createElement("div");
    section.style.cssText = "margin-top:16px;padding-top:12px;border-top:1px solid var(--border);";

    const noteLabel = document.createElement("label");
    noteLabel.style.cssText = "display:block;font-size:13px;font-weight:600;margin-bottom:4px;";
    noteLabel.textContent = t("cam.aiNoteLabel");
    const note = document.createElement("textarea");
    note.rows = 2;
    note.placeholder = t("cam.aiNotePlaceholder");
    note.style.cssText = "width:100%;box-sizing:border-box;font-size:13px;padding:6px;";
    noteLabel.appendChild(note);

    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.style.cssText = "font-size:12px;color:var(--text-dim);min-height:16px;margin:6px 0;";

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;";
    const refineBtn = document.createElement("button");
    refineBtn.className = "cam-add-btn";
    refineBtn.textContent = t("cam.aiRefine");
    const backBtn = document.createElement("button");
    backBtn.className = "cam-add-btn";
    backBtn.textContent = t("cam.aiBackToRules");
    backBtn.hidden = true;
    const removeBtn = document.createElement("button");
    removeBtn.className = "cam-add-btn";
    removeBtn.textContent = t("cam.aiKeyRemove");
    removeBtn.hidden = true;
    actions.append(refineBtn, backBtn, removeBtn);
    section.append(noteLabel, status, actions);
    container.appendChild(section);

    const refreshRemove = () => {
      ai.status()
        .then((s) => {
          removeBtn.hidden = !s.configured;
        })
        .catch(() => {
          removeBtn.hidden = true;
        });
    };
    refreshRemove();

    removeBtn.addEventListener("click", () => {
      void ai
        .clearKey()
        .then(() => toast(t("cam.aiKeyRemoved"), 3000))
        .finally(refreshRemove);
    });

    backBtn.addEventListener("click", () => {
      renderList(suggestions.ops);
      status.textContent = "";
      backBtn.hidden = true;
    });

    refineBtn.addEventListener("click", async () => {
      // Checked before anything is sent: a drawing over the cap is refused, not cut short.
      const summary = planSummary(doc, suggestions);
      if (summary === null) {
        status.textContent = t("cam.aiErrTooMany", { n: String(PLAN_MAX_SHAPES) });
        return;
      }
      if (!(await ensureAiKey(ai))) {
        refreshRemove();
        return;
      }
      if (!(await confirmAiSend())) return;

      refineBtn.disabled = true;
      status.textContent = t("cam.aiWorking");
      try {
        const reply = await ai.suggest(planRequest(summary, note.value));
        if (!reply.ok) {
          status.textContent = aiFailureText(reply.reason);
          return;
        }
        const parsed = parsePlanReply(reply.text, summary);
        if (parsed === null) {
          status.textContent = t("cam.aiErrParse");
          return;
        }
        const built = opsFromPlan(doc, parsed);
        renderList(built.ops);
        backBtn.hidden = false;
        const left = built.rejected.length;
        status.textContent =
          t("cam.aiPlaced", { n: String(built.ops.length) }) +
          (left > 0 ? ` ${t("cam.aiRejected", { n: String(left) })}` : "");
      } catch {
        status.textContent = t("cam.aiErrNetwork");
      } finally {
        refineBtn.disabled = false;
        refreshRemove();
      }
    });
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

  footer.append(cancel, addBtn);
  container.appendChild(footer);
  backdrop.appendChild(container);
  document.body.appendChild(backdrop);

  unregister = registerModal(backdrop, close);
}
