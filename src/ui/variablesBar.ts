import { builtinContext, type CADDocument, formulaNames } from "../model/document";
import {
  makeVariable,
  isValidName,
  isDuplicateName,
  varMap,
  variableValue,
} from "../model/variables";
import { dashedInches, shownFormula, typedFormula, typedLength } from "../core/inchFormula";
import { parseLength, tidyNumbers } from "../core/units";
import { confirmDialog } from "./modal";
import { onLocaleChange, t } from "../i18n";

export class VariablesBar {
  private content!: HTMLElement;
  private listEl!: HTMLElement;
  private titleEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private addBtn!: HTMLButtonElement;
  private isCollapsed = false;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private runSolve: () => void,
    private pushHistory: () => void,
  ) {
    this.build();
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.doc.onChange(() => this.render());
    this.render();
  }

  private build(): void {
    this.host.innerHTML = "";

    const header = document.createElement("div");
    header.className = "vars-header";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "vars-title";
    this.titleEl.textContent = t("variables.title");
    header.appendChild(this.titleEl);

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.className = "vars-toggle";
    this.toggleBtn.textContent = "›";
    this.toggleBtn.title = t("common.collapseExpand");
    this.toggleBtn.addEventListener("click", () => this.toggleCollapse());
    header.appendChild(this.toggleBtn);

    this.host.appendChild(header);

    this.content = document.createElement("div");
    this.content.className = "vars-content";

    this.listEl = document.createElement("div");
    this.listEl.style.cssText = "display:flex;flex-direction:column;gap:4px;";
    this.content.appendChild(this.listEl);

    this.addBtn = document.createElement("button");
    this.addBtn.className = "vars-add";
    this.addBtn.textContent = t("variables.addVariable");
    this.addBtn.onclick = () => this.addVariable();
    this.content.appendChild(this.addBtn);

    this.host.appendChild(this.content);
  }

  relabel(): void {
    if (this.titleEl) this.titleEl.textContent = t("variables.title");
    if (this.toggleBtn) this.toggleBtn.title = t("common.collapseExpand");
    if (this.addBtn) this.addBtn.textContent = t("variables.addVariable");
    this.render();
  }

  /**
   * Open the panel, bring it into view and put the cursor in the first value, or
   * on Add Variable when there is none yet. It never adds one by itself.
   */
  reveal(): void {
    if (this.isCollapsed) this.toggleCollapse();
    this.host.scrollIntoView({ block: "nearest" });
    const first = this.listEl.querySelector<HTMLInputElement>('input[data-field="val"]');
    (first ?? this.addBtn).focus();
  }

  private toggleCollapse(): void {
    this.isCollapsed = !this.isCollapsed;
    this.host.classList.toggle("collapsed", this.isCollapsed);
    this.host.addEventListener(
      "transitionend",
      () => {
        window.dispatchEvent(new Event("resize"));
      },
      { once: true },
    );
  }

  private render(): void {
    let focusVid: string | null = null;
    let focusField: string | null = null;
    if (document.activeElement instanceof HTMLElement) {
      focusVid = document.activeElement.dataset.vid || null;
      focusField = document.activeElement.dataset.field || null;
    }

    this.listEl.innerHTML = "";

    for (const v of this.doc.variables) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;gap:4px;";

      // Name input
      const nameInput = document.createElement("input");
      nameInput.className = "dim";
      nameInput.value = v.name;
      nameInput.dataset.vid = v.id;
      nameInput.dataset.field = "name";
      nameInput.style.cssText = "flex:1 0 48px;min-width:0;font-family:var(--mono);";
      nameInput.setAttribute("aria-label", t("variables.nameTip"));
      const syncName = () => {
        nameInput.title = nameInput.value || t("variables.nameTip");
      };
      syncName();
      nameInput.addEventListener("input", syncName);

      let selectNameOnMouseUp = false;
      nameInput.addEventListener("focus", () => {
        nameInput.select();
        selectNameOnMouseUp = true;
      });
      nameInput.addEventListener("mouseup", (e) => {
        if (selectNameOnMouseUp) {
          e.preventDefault();
          selectNameOnMouseUp = false;
        }
      });

      const eq = document.createElement("span");
      eq.textContent = "=";
      eq.style.color = "var(--text-dim)";

      // Value/expression input
      const valInput = document.createElement("input");
      valInput.className = "dim";
      // A plain number follows the drawing's unit; only a formula's are millimetres.
      const unit = this.doc.displayUnit;
      const isFormula = v.kind !== "scalar" && parseLength(v.expr, unit) === null;
      const shown = isFormula ? shownFormula(v.expr, unit, formulaNames(this.doc)) : v.expr;
      valInput.value = shown;
      valInput.dataset.vid = v.id;
      valInput.dataset.field = "val";
      valInput.style.cssText =
        "flex:0 1 auto;min-width:3ch;box-sizing:content-box;font-family:var(--mono);";
      valInput.setAttribute("aria-label", t("variables.valTip"));

      let selectValOnMouseUp = false;
      valInput.addEventListener("focus", () => {
        valInput.select();
        selectValOnMouseUp = true;
      });
      valInput.addEventListener("mouseup", (e) => {
        if (selectValOnMouseUp) {
          e.preventDefault();
          selectValOnMouseUp = false;
        }
      });

      // Flag a formula that no longer resolves (e.g. references a deleted variable).
      const formulaError =
        variableValue(
          v,
          this.doc.displayUnit,
          varMap(this.doc.variables, builtinContext(this.doc)),
        ) === null;
      if (formulaError) {
        valInput.style.borderColor = "var(--danger, #e05555)";
      }
      const syncValue = () => {
        // Leave room for the caret. The name takes all remaining space.
        valInput.style.width = `${valInput.value.length + 1}ch`;
        valInput.title = valInput.value || t("variables.valTip");
        if (formulaError && valInput.value === shown) {
          valInput.title += `\n${t("variables.formulaError")}`;
        }
      };
      syncValue();
      valInput.addEventListener("input", syncValue);

      // Error label
      const errEl = document.createElement("span");
      errEl.style.cssText = "color:var(--danger);font-size:10px;display:none;";

      const showErr = (msg: string) => {
        errEl.textContent = msg;
        errEl.style.display = "inline";
        setTimeout(() => {
          errEl.style.display = "none";
        }, 2000);
      };

      // Commit name change on blur
      nameInput.addEventListener("blur", () => {
        const newName = nameInput.value.trim();
        const oldName = v.name; // capture before updateVariable mutates v
        if (newName === oldName) return;
        if (!isValidName(newName)) {
          showErr("Invalid name");
          nameInput.value = v.name;
          syncName();
          return;
        }
        if (isDuplicateName(newName, this.doc.variables, v.id)) {
          showErr("Duplicate");
          nameInput.value = v.name;
          syncName();
          return;
        }

        setTimeout(() => {
          this.pushHistory();
          this.doc.updateVariable(v.id, { name: newName });
          // Rewrite dimension + pattern expressions referencing the old name.
          this.doc.renameVariableRefs(oldName, newName);
          this.runSolve();
        }, 0);
      });
      nameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          nameInput.blur();
        }
        e.stopPropagation();
      });

      // Commit value change on blur/enter
      const commitVal = () => {
        const typed = tidyNumbers(valInput.value.trim());
        // Against what was SHOWN: an older formula typed without its mm is inches now.
        if (typed === shown) return;
        let newExpr = typed;
        if (v.kind !== "scalar") {
          const dashed = unit === "in" ? dashedInches(typed) : typed;
          const plain = typedLength(typed, unit) !== null;
          newExpr = plain ? dashed : typedFormula(typed, unit, formulaNames(this.doc));
        }
        setTimeout(() => {
          this.pushHistory();
          this.doc.updateVariable(v.id, { expr: newExpr });
          this.runSolve();
        }, 0);
      };
      valInput.addEventListener("blur", commitVal);
      valInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          valInput.blur();
        }
        e.stopPropagation();
      });

      // Explicit unitless quantities do not follow the drawing's length unit.
      const kind = document.createElement("select");
      kind.className = "dim";
      kind.dataset.vid = v.id;
      kind.dataset.field = "kind";
      kind.title = t("variables.kindTip");
      kind.setAttribute("aria-label", t("variables.kindTip"));
      kind.style.cssText = "max-width:82px;flex:0 0 auto;";
      for (const value of ["length", "scalar"] as const) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = t(value === "length" ? "variables.length" : "variables.scalar");
        kind.appendChild(option);
      }
      kind.value = v.kind ?? "length";
      kind.addEventListener("change", () => {
        this.pushHistory();
        this.doc.updateVariable(v.id, { kind: kind.value === "scalar" ? "scalar" : undefined });
        this.runSolve();
      });

      // Delete button
      const delBtn = document.createElement("button");
      delBtn.className = "btn";
      delBtn.textContent = "×";
      delBtn.dataset.vid = v.id;
      delBtn.dataset.field = "del";
      delBtn.title = t("variables.deleteTip");
      delBtn.style.cssText = "padding:0 6px;flex:0 0 auto;";
      delBtn.onclick = async () => {
        const usages = this.doc.variableUsages(v.name);
        if (usages.length > 0) {
          const listStr = usages.map((u) => `• ${u}`).join("\n");
          const ok = await confirmDialog({
            title: t("variables.deleteConfirmTitle", { name: v.name }),
            message: t("variables.deleteConfirmMsg", { name: v.name, usages: listStr }),
            confirmLabel: t("variables.deleteConfirmBtn"),
            cancelLabel: t("variables.keepVariableBtn"),
            danger: true,
          });
          if (!ok) return;
        }
        this.pushHistory();
        this.doc.removeVariable(v.id);
        this.runSolve();
      };

      row.appendChild(nameInput);
      row.appendChild(eq);
      row.appendChild(valInput);
      row.appendChild(kind);
      row.appendChild(delBtn);
      row.appendChild(errEl);
      this.listEl.appendChild(row);
    }

    if (focusVid && focusField) {
      setTimeout(() => {
        const toFocus = this.listEl.querySelector(
          `[data-vid="${focusVid}"][data-field="${focusField}"]`,
        ) as HTMLElement;
        if (toFocus) {
          toFocus.focus();
          if (toFocus instanceof HTMLInputElement) toFocus.select();
        }
      }, 0);
    }
  }

  private addVariable(): void {
    this.pushHistory();
    const name = this.uniqueName();
    const v = makeVariable(name, "0", this.doc.displayUnit);
    this.doc.addVariable(v);
    // Focus the name field of the newly added row so user can rename immediately
    setTimeout(() => {
      const inputs = this.listEl.querySelectorAll<HTMLInputElement>("input");
      const last = inputs[inputs.length - 2]; // name input is second-to-last before delete btn
      if (last) {
        last.focus();
        last.select();
      }
    }, 0);
  }

  private uniqueName(): string {
    let i = 1;
    while (isDuplicateName(`var${i}`, this.doc.variables)) i++;
    return `var${i}`;
  }
}
