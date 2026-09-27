/**
 * The saved-block library dialog: list saved blocks, pick a uniform scale, and
 * insert one as a fresh rigid block at the chosen origin.
 *
 * Kept self-contained (like the tool library picker it mirrors) — no shared
 * dialog shell, so the DOM here can't drift from the commands that open it.
 */

import type { Vec2 } from "../core/vec2";
import { t, tPlural } from "../i18n";
import {
  deleteBlock,
  insertBlockAsGroup,
  insertLinkedBlock,
  listBlocks,
  renameBlock,
} from "../model/blockLibrary";
import type { CADDocument } from "../model/document";
import { promptDialog } from "./modal";
import { toast } from "./toast";

export interface BlockLibraryDialogOptions {
  /** Where the inserted block's origin lands, in world mm. */
  origin: Vec2;
  /** Called right before an insert, so the caller can open a history step. */
  begin(): void;
}

/** Open the dialog. `onInserted` runs after each successful insert. */
export function openBlockLibraryDialog(
  doc: CADDocument,
  opts: BlockLibraryDialogOptions,
  onInserted: () => void,
): void {
  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog tp-block-library";
  dialog.style.width = "440px";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h = document.createElement("h3");
  h.textContent = t("blocks.insertTitle");
  hdr.appendChild(h);
  dialog.appendChild(hdr);

  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;";

  // Uniform scale — the plan's explicit insert-time factor.
  const scaleRow = document.createElement("div");
  scaleRow.style.cssText = "display:flex;align-items:center;gap:8px;";
  const scaleLabel = document.createElement("label");
  scaleLabel.textContent = t("blocks.scale");
  scaleLabel.style.cssText = "font-size:13px;color:var(--text);";
  const scaleInput = document.createElement("input");
  scaleInput.type = "number";
  scaleInput.min = "0.1";
  scaleInput.step = "0.1";
  scaleInput.value = "1";
  scaleInput.className = "tp-input";
  scaleInput.style.cssText =
    "width:90px;background:var(--panel);border:1px solid var(--border);border-radius:4px;color:var(--text);font-size:13px;padding:6px 8px;";
  scaleRow.append(scaleLabel, scaleInput);
  body.appendChild(scaleRow);

  // Linked instance — inserts share a document-local definition, so editing the
  // definition updates every instance (Phase 2b). Off = the 2a copy-on-insert.
  const linkedRow = document.createElement("label");
  linkedRow.style.cssText =
    "display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text);cursor:pointer;";
  const linkedInput = document.createElement("input");
  linkedInput.type = "checkbox";
  const linkedText = document.createElement("span");
  linkedText.textContent = t("blocks.linkedInstance");
  linkedRow.append(linkedInput, linkedText);
  body.appendChild(linkedRow);

  const list = document.createElement("div");
  list.style.cssText = "display:flex;flex-direction:column;gap:6px;max-height:300px;overflow:auto;";

  const blocks = listBlocks();
  if (blocks.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:10px;font-size:12px;color:var(--text-dim);";
    empty.textContent = t("blocks.emptyHint");
    list.appendChild(empty);
  } else {
    for (const def of blocks) {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:5px;";

      const name = document.createElement("div");
      name.style.cssText =
        "flex:1;font-size:13px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      name.textContent = def.name;
      name.title = tPlural("blocks.members", def.entities.length, { name: def.name });

      const insertBtn = document.createElement("button");
      insertBtn.className = "btn tp-apply-btn";
      insertBtn.textContent = t("blocks.insert");
      insertBtn.addEventListener("click", () => {
        const scale = Number.parseFloat(scaleInput.value);
        opts.begin();
        const insOpts = {
          origin: { ...opts.origin },
          scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
        };
        const inserted = linkedInput.checked
          ? insertLinkedBlock(doc, def, insOpts)
          : insertBlockAsGroup(doc, def, insOpts);
        backdrop.remove();
        if (inserted.length === 0) {
          // The only way this happens: the block would contain itself.
          toast(t("blocks.containsItself", { name: def.name }));
          return;
        }
        onInserted();
      });

      const renBtn = document.createElement("button");
      renBtn.className = "btn";
      renBtn.textContent = t("blocks.rename");
      renBtn.title = t("blocks.renameTip");
      renBtn.addEventListener("click", async () => {
        const next = await promptDialog({
          title: t("blocks.renamePromptTitle"),
          label: t("blocks.renamePromptLabel"),
          initial: def.name,
          confirmLabel: t("blocks.rename"),
        });
        if (next === null) return;
        renameBlock(def.id, next);
        def.name = next.trim() || t("designTree.block");
        name.textContent = def.name;
        name.title = tPlural("blocks.members", def.entities.length, { name: def.name });
        toast(t("blocks.renamed", { name: def.name }));
      });

      const delBtn = document.createElement("button");
      delBtn.className = "btn";
      delBtn.textContent = t("blocks.delete");
      delBtn.title = t("blocks.deleteTip");
      delBtn.addEventListener("click", () => {
        deleteBlock(def.id);
        row.remove();
        if (list.children.length === 0) {
          const empty = document.createElement("div");
          empty.textContent = t("blocks.emptyShort");
          list.appendChild(empty);
        }
        toast(t("blocks.deleted", { name: def.name }));
      });

      row.append(name, insertBtn, renBtn, delBtn);
      list.appendChild(row);
    }
  }
  body.appendChild(list);
  dialog.appendChild(body);

  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn";
  closeBtn.textContent = t("common.close");
  closeBtn.addEventListener("click", () => backdrop.remove());
  ftr.appendChild(closeBtn);
  dialog.appendChild(ftr);

  document.body.appendChild(backdrop);
  closeBtn.focus();
}
