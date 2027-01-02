/**
 * Tool, Depth, Stepdown and Feed in the toolpath list itself, so that a number can be changed
 * without opening the toolpath.
 *
 * {@link QuickFields} is the four controls. The list shows them once, in a box under it, for
 * what is picked ({@link QuickBox}); and in a wide column on every row, where the box is left
 * with what it says about the picks. What a change does to a toolpath is cam/quickEdit.ts.
 *
 * The controls last: they are filled in again after every change of the document, and never
 * built again, or typing would lose its place each time a path or a run time came in.
 */

import {
  isThrough,
  type QuickField,
  type QuickNumber,
  type QuickValue,
  quickFieldsOf,
  quickValueOf,
  type ToolChoice,
  toolChoices,
  toolKeyOf,
} from "../../cam/quickEdit";
import { loadLibrary } from "../../cam/toolLibrary";
import type { CAMOperation } from "../../cam/types";
import { shownFormula } from "../../core/inchFormula";
import { formatFeed, formatLength } from "../../core/units";
import { THROUGH_DEPTH_EXPR } from "../../generators/suggestOps";
import { t, tPlural } from "../../i18n";
import { type CADDocument, formulaNames } from "../../model/document";
import { toast } from "../toast";
import { toolText } from "./opItemBuilder";
import { readTypedParam } from "./typedParam";

export interface QuickFieldsDeps {
  doc: CADDocument;
  /** The toolpaths whose numbers show. */
  shown: () => CAMOperation[];
  /** The toolpaths a change goes to: all that are picked, when the shown one is among them. */
  targets: () => string[];
  setNumber: (ids: string[], field: QuickNumber, value: QuickValue) => void;
  setTool: (ids: string[], key: string) => void;
}

/** The label of each, with the unit its number is in. */
export function quickLabel(field: QuickField, doc: CADDocument): string {
  const unit = doc.displayUnit;
  if (field === "tool") return t("toolpath.toolTitle");
  if (field === "depth") return t("toolpath.depth", { unit });
  return t(field === "stepdown" ? "toolpath.stepdown" : "toolpath.feedrate", { unit });
}

export class QuickFields {
  readonly root = document.createElement("div");
  private readonly cells: { field: QuickField; row: HTMLElement; label: HTMLElement; sync: (ops: CAMOperation[]) => void }[];

  constructor(private readonly deps: QuickFieldsDeps) {
    this.root.className = "tp-quick-fields";
    const controls = [
      new ToolPicker(deps),
      new NumberBox(deps, "depth"),
      new NumberBox(deps, "stepdown"),
      new NumberBox(deps, "feedrate"),
    ];
    this.cells = controls.map((control) => {
      const row = document.createElement("label");
      row.className = "tp-quick-cell";
      row.dataset.field = control.field;
      const label = document.createElement("span");
      label.className = "tp-quick-label";
      row.append(label, control.el);
      this.root.appendChild(row);
      return { field: control.field, row, label, sync: (ops) => control.sync(ops) };
    });
  }

  sync(): void {
    const { doc } = this.deps;
    const ops = this.deps.shown();
    for (const { field, row, label, sync } of this.cells) {
      const having = ops.filter((o) => quickFieldsOf(o, doc).includes(field));
      row.classList.toggle("tp-quick-none", having.length === 0);
      label.textContent = quickLabel(field, doc);
      if (having.length > 0) sync(having);
    }
  }
}

/** Depth, Stepdown or Feed. Enter, Tab or a click elsewhere puts in what was typed; Esc does not. */
class NumberBox {
  readonly el = document.createElement("input");
  /** Typed into since it was last filled in. */
  private typed = false;
  /** What it was filled in with: the same text typed again means the same number, not a rounded one. */
  private was: { text: string; value: QuickValue } | null = null;

  constructor(
    private readonly deps: QuickFieldsDeps,
    readonly field: QuickNumber,
  ) {
    const el = this.el;
    el.type = "text";
    el.className = "dim";
    el.spellcheck = false;
    el.autocomplete = "off";
    el.addEventListener("input", () => {
      this.typed = true;
    });
    el.addEventListener("change", () => this.commit());
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.commit();
      else if (e.key === "Escape") {
        this.typed = false;
        this.fill();
        // Nothing else is to be cancelled by it.
        e.stopPropagation();
      } else return;
      // Out of the box, so that Undo undoes the change and not the typing.
      el.blur();
    });
  }

  sync(ops: CAMOperation[]): void {
    if (!this.typed) this.fill(ops);
  }

  private fill(ops = this.having()): void {
    const { doc } = this.deps;
    const values = ops.map((op) => quickValueOf(op, this.field, doc));
    const first = values[0];
    const same =
      first !== undefined &&
      values.every((v) => Math.abs(v.mm - first.mm) < 1e-9 && v.expr === first.expr);
    const text = same ? this.textOf(first) : "";
    this.was = same ? { text, value: first } : null;
    if (this.el.value !== text) this.el.value = text;
    this.el.placeholder = same || first === undefined ? "" : t("quickEdit.different");
    this.el.title = [
      same && first.expr !== undefined ? `= ${this.numberText(first.mm)} ${this.unitText()}` : "",
      this.field === "depth" ? t("quickEdit.depthTip") : "",
      this.field === "feedrate" ? t("quickEdit.feedTip") : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  private having(): CAMOperation[] {
    const { doc } = this.deps;
    return this.deps.shown().filter((o) => quickFieldsOf(o, doc).includes(this.field));
  }

  private unitText(): string {
    return this.field === "feedrate" ? `${this.deps.doc.displayUnit}/min` : this.deps.doc.displayUnit;
  }

  private numberText(mm: number): string {
    return (this.field === "feedrate" ? formatFeed : formatLength)(mm, this.deps.doc.displayUnit);
  }

  private textOf({ mm, expr }: QuickValue): string {
    const { doc } = this.deps;
    if (expr === undefined) return this.numberText(mm);
    if (this.field === "depth" && isThrough(expr)) return t("quickEdit.through");
    return shownFormula(expr, doc.displayUnit, formulaNames(doc));
  }

  private commit(): void {
    if (!this.typed) return;
    this.typed = false;
    const text = this.el.value.trim();
    const value = text === "" ? null : this.read(text);
    if (value) this.deps.setNumber(this.deps.targets(), this.field, value);
    this.fill();
  }

  private read(text: string): QuickValue | null {
    if (this.was && text === this.was.text) return this.was.value;
    const { doc } = this.deps;
    const words = ["through", t("quickEdit.through").toLocaleLowerCase()];
    const through = this.field === "depth" && words.includes(text.toLocaleLowerCase());
    const { mm, expr } = readTypedParam(through ? THROUGH_DEPTH_EXPR : text, doc, doc.displayUnit);
    if (mm !== null && Number.isFinite(mm)) return { mm, expr };
    toast(t("quickEdit.unreadable", { text }), 4200);
    return null;
  }
}

/** The bit. The list of them is filled in when it is about to open, not on every change of the drawing. */
class ToolPicker {
  readonly field = "tool";
  readonly el = document.createElement("select");
  private filled = "";
  private byKeyboard = false;

  constructor(private readonly deps: QuickFieldsDeps) {
    const el = this.el;
    el.addEventListener("pointerdown", () => {
      this.byKeyboard = false;
      this.fill(true);
    });
    el.addEventListener("focus", () => this.fill(true));
    el.addEventListener("keydown", () => {
      this.byKeyboard = true;
    });
    el.addEventListener("change", () => {
      const key = el.value;
      if (key) this.deps.setTool(this.deps.targets(), key);
      this.fill(true);
      // So that Undo works at once. Arrow keys go through the bits one by one, and stay.
      if (!this.byKeyboard) el.blur();
    });
  }

  sync(ops: CAMOperation[]): void {
    this.fill(document.activeElement === this.el, ops);
  }

  private fill(all: boolean, ops = this.having()): void {
    const { doc } = this.deps;
    const keys = new Set(ops.map((op) => toolKeyOf(op, doc)));
    const key = keys.size === 1 ? [...keys][0] : "";
    const choices = all
      ? toolChoices(doc, this.deps.targets(), loadLibrary())
      : { inJob: [], library: [] };
    const groups = [
      { label: t("quickEdit.inJob"), options: choices.inJob.map((c) => this.option(c)) },
      { label: t("quickEdit.library"), options: choices.library.map((c) => this.option(c)) },
    ].filter((g) => g.options.length > 0);
    // What the toolpath runs now shows even where the list would not offer it.
    const offered = groups.some((g) => g.options.some((o) => o.key === key));
    const now = offered
      ? null
      : { key, text: key ? this.labelOf(ops[0]) : t("quickEdit.different") };

    const filled = JSON.stringify([now, groups]);
    if (filled !== this.filled) {
      this.filled = filled;
      const make = (o: { key: string; text: string }) => {
        const option = document.createElement("option");
        option.value = o.key;
        option.textContent = o.text;
        return option;
      };
      this.el.replaceChildren(
        ...(now ? [make(now)] : []),
        ...groups.map((g) => {
          const group = document.createElement("optgroup");
          group.label = g.label;
          group.append(...g.options.map(make));
          return group;
        }),
      );
      if (now && !key) this.el.options[0].disabled = true;
    }
    if (this.el.value !== key) this.el.value = key;
    this.el.title = this.el.selectedOptions[0]?.text ?? "";
  }

  private having(): CAMOperation[] {
    const { doc } = this.deps;
    return this.deps.shown().filter((o) => quickFieldsOf(o, doc).includes("tool"));
  }

  private labelOf(op: CAMOperation): string {
    const { doc } = this.deps;
    const tool = op.toolId ? doc.tools.find((t) => t.id === op.toolId) : undefined;
    return this.option({ key: "", number: op.toolNumber, ...(tool ? { tool } : { op }) }).text;
  }

  private option({ key, number, tool, op }: ToolChoice): { key: string; text: string } {
    if (op) return { key, text: toolText(op, this.deps.doc) };
    return { key, text: [number === undefined ? "" : `T${number}`, tool?.name].filter(Boolean).join(" ") };
  }
}

/** Under the list: what is picked, and its four controls. */
export class QuickBox {
  readonly root = document.createElement("div");
  private readonly title = document.createElement("span");
  private readonly all = document.createElement("button");
  private readonly note = document.createElement("div");
  private readonly fields: QuickFields;

  constructor(
    private readonly deps: QuickFieldsDeps,
    onAllSettings: (op: CAMOperation) => void,
  ) {
    this.root.className = "tp-quick-box";
    this.root.hidden = true;
    const head = document.createElement("div");
    head.className = "tp-quick-head";
    this.title.className = "tp-quick-title";
    this.all.type = "button";
    this.all.className = "tp-quick-all";
    this.all.addEventListener("click", () => {
      const ops = deps.shown();
      if (ops.length === 1) onAllSettings(ops[0]);
    });
    head.append(this.title, this.all);
    this.note.className = "tp-quick-note";
    this.fields = new QuickFields(deps);
    this.root.append(head, this.note, this.fields.root);
  }

  /** `onRows`: every picked toolpath has its controls on its own row. */
  sync(onRows: boolean): void {
    const { doc } = this.deps;
    const ops = this.deps.shown();
    this.root.hidden = !ops.some((op) => quickFieldsOf(op, doc).length > 0);
    if (this.root.hidden) return;
    const one = ops.length === 1;
    this.title.textContent = one ? ops[0].name : tPlural("quickEdit.picked", ops.length);
    this.title.title = one ? ops[0].name : "";
    this.all.textContent = t("quickEdit.allSettings");
    this.all.title = t("quickEdit.allSettingsTip");
    this.all.hidden = !one;
    this.note.textContent = one ? "" : t("quickEdit.goesToAll");
    this.fields.root.hidden = onRows;
    if (!onRows) this.fields.sync();
  }
}
