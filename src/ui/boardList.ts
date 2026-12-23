/**
 * The boards beside the stock, in Project Settings under Material: how thick each
 * is, how big, and what it is made of. What a board is for is in cam/boards.ts.
 */

import { adoptBoards, keepBoardsClear, newBoard, removeBoard } from "../cam/boards";
import { isMaterialId } from "../cam/materials";
import { formatLength, parseLength } from "../core/units";
import { usualThinner } from "../generators/boxSizes";
import { t, tPlural } from "../i18n";
import type { Board, CADDocument } from "../model/document";
import { boardName } from "./boardNames";
import { fillMaterialSelect } from "./materialLabels";
import { toast } from "./toast";

export class BoardList {
  readonly el = document.createElement("div");
  private readonly title = document.createElement("div");
  private readonly rows = document.createElement("div");
  private readonly addBtn = document.createElement("button");
  /** Which are open. Kept by name, so a rebuild does not close what someone is editing. */
  private readonly open = new Set<string>();
  private shown = "";

  constructor(
    private readonly doc: CADDocument,
    private readonly pushHistory: () => void,
    /** Re-drives what reads a thickness, as a change to the stock's does. */
    private readonly onChanged: () => void,
  ) {
    this.el.className = "board-list";
    this.title.className = "board-list-title";
    this.addBtn.className = "btn board-list-add";
    this.addBtn.type = "button";
    this.addBtn.addEventListener("click", () => this.add());
    this.el.append(this.title, this.rows, this.addBtn);
    this.relabel();
  }

  relabel(): void {
    this.title.textContent = t("boards.title");
    this.title.title = t("boards.titleTip");
    this.addBtn.textContent = t("boards.add");
    this.addBtn.title = t("boards.titleTip");
    this.shown = "";
    this.refresh();
  }

  refresh(): void {
    const { doc } = this;
    // A cylinder and a frame of cloth are the only stock there is.
    this.el.style.display = doc.isRotary || doc.isTufting ? "none" : "";
    this.title.style.display = doc.boards.length > 0 ? "" : "none";
    // Rebuilt only when a board changed: a rebuild under a click loses the click.
    const now = JSON.stringify([doc.boards, doc.displayUnit, doc.isLaser]);
    if (now === this.shown) return;
    this.shown = now;
    this.rows.replaceChildren(...doc.boards.map((b) => this.row(b)));
  }

  private commit(change: () => void): void {
    this.pushHistory();
    change();
    keepBoardsClear(this.doc);
    this.onChanged();
    this.doc.emitChange();
  }

  private add(): void {
    const board = newBoard(this.doc, usualThinner(this.doc.stockThickness));
    this.open.add(board.id);
    this.commit(() => adoptBoards(this.doc, [board]));
    const field = this.rows.querySelector<HTMLInputElement>(`[data-board="${board.id}"] input`);
    field?.focus();
    field?.select();
  }

  private row(board: Board): HTMLElement {
    const { doc } = this;
    const fold = document.createElement("details");
    fold.className = "settings-fold board-row";
    fold.dataset.board = board.id;
    fold.open = this.open.has(board.id);
    fold.addEventListener("toggle", () => {
      if (fold.open) this.open.add(board.id);
      else this.open.delete(board.id);
    });
    const summary = document.createElement("summary");
    summary.textContent = boardName(doc, board);
    summary.title = t("boards.nameTip", { id: board.id });
    fold.appendChild(summary);

    const live = () => doc.boards.find((b) => b.id === board.id);
    const length = (label: string, key: "thickness" | "width" | "height") => {
      const input = document.createElement("input");
      input.className = "dim";
      input.type = "text";
      input.spellcheck = false;
      const shown = formatLength(board[key], doc.displayUnit);
      input.value = shown;
      input.addEventListener("change", () => {
        const mm = parseLength(input.value, doc.displayUnit);
        const now = live();
        // Untouched text is the rounded figure, not a new one.
        if (!now || input.value === shown) return;
        if (mm === null || !Number.isFinite(mm) || mm <= 0) {
          input.value = shown;
          return;
        }
        this.commit(() => {
          now[key] = mm;
        });
      });
      fold.appendChild(this.field(label, input));
    };
    length(t("projectSettings.thickness"), "thickness");
    length(t("projectSettings.width"), "width");
    length(t("projectSettings.height"), "height");

    if (!doc.isLaser) {
      const type = document.createElement("select");
      type.className = "unit";
      fillMaterialSelect(type, board.material);
      type.options[0].textContent = t("boards.typeSame");
      type.addEventListener("change", () => {
        const now = live();
        if (!now) return;
        const { value } = type;
        this.commit(() => {
          if (isMaterialId(value)) now.material = value;
          else delete now.material;
        });
      });
      const field = this.field(t("projectSettings.materialType"), type);
      field.title = t("boards.typeTip");
      fold.appendChild(field);
    }

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn board-remove";
    remove.textContent = t("boards.remove");
    remove.addEventListener("click", () => this.remove(board));
    fold.appendChild(remove);
    return fold;
  }

  private remove(board: Board): void {
    const why = removeBoard(this.doc, board.id, true);
    if (why && why.reason === "shapes") toast(tPlural("boards.removeHasParts", why.count), 6000);
    else if (why) toast(t("boards.removeRead", { id: board.id }), 6000);
    else this.commit(() => removeBoard(this.doc, board.id));
  }

  private field(label: string, control: HTMLElement): HTMLElement {
    const group = document.createElement("label");
    group.className = "settings-field-group";
    const text = document.createElement("span");
    text.textContent = label;
    group.append(text, control);
    return group;
  }
}
