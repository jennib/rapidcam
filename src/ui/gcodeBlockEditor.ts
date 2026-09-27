/**
 * The custom program start/end G-code field: a textarea, a collapsed list of
 * blocks that are correct for the selected controller, and nothing else until
 * something is actually wrong.
 *
 * The picker is resolved against the controller chosen a few fields up in the
 * same dialog, which is the point — `$H` homes a GRBL, while `G28` on the same
 * machine rapids to a stored position that may never have been taught. See
 * cam/gcodeGlossary for the knowledge; this file only renders it.
 *
 * The textarea stays the source of truth: picking INSERTS text, comments and all
 * (gcode.ts customLines passes lines through verbatim), so a pasted block, a
 * typed one and a picked one are the same kind of thing.
 *
 * **A per-line explanation pane was built here and removed.** It sat permanently
 * under the field and was visually heavier than the input it described; it
 * repeated text the picker was already showing; and its cautions keyed off a
 * code being PRESENT rather than the hazard being present — warning that `G53`
 * must share a line with its move, on a line that already did. A warning that
 * does not apply is how a tool teaches people to ignore its warnings. What is
 * left flags only real problems. `gcodeGlossary.annotate` survives, still
 * tested, for a hover-to-explain that costs no permanent screen weight.
 */

import { blocksFor, checkBlock, DIALECT_LABEL, dialectOf, type Slot } from "../cam/gcodeGlossary";
import { t } from "../i18n";

/** What the block is being judged against — all live values from the dialog. */
export interface BlockContext {
  postId: string;
  machine: "mill" | "laser";
  /** Machine Settings' coolant checkbox: when on, the post drives M7/M8/M9 itself. */
  coolantEnabled: boolean;
}

export interface GcodeBlockEditor {
  field: HTMLElement;
  readonly value: string;
  /** Re-resolve against a changed controller / machine kind and re-render. */
  refresh(ctx: BlockContext): void;
  /** Cancel the pending re-render. Call from the dialog's close funnel. */
  dispose(): void;
}

/** Re-render delay. Matches the generator dialog's live-preview debounce. */
const RENDER_DEBOUNCE_MS = 150;

export function createGcodeBlockEditor(opts: {
  label: string;
  slot: Slot;
  value: string;
  placeholder: string;
  ctx: BlockContext;
}): GcodeBlockEditor {
  let ctx = opts.ctx;

  const field = document.createElement("div");
  field.className = "post-settings-field gbe";

  // --- header: label + the picker toggle ---
  const head = document.createElement("div");
  head.className = "gbe-head";
  const lab = document.createElement("label");
  lab.textContent = opts.label;
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "btn gbe-add";
  addBtn.textContent = t("gcodeEditor.addBlock");
  head.append(lab, addBtn);

  // --- picker (collapsed until asked for) ---
  const picker = document.createElement("div");
  picker.className = "gbe-picker";
  picker.hidden = true;
  let pickerOpen = false;

  const ta = document.createElement("textarea");
  ta.className = "post-settings-textarea";
  ta.spellcheck = false;
  ta.rows = 4;
  // No soft wrap. A G-code line IS a line: wrapping made one logical line occupy
  // two visual rows, which both breaks "go to line 6" arithmetic and misreads as
  // two instructions. Long comments scroll horizontally instead.
  ta.wrap = "off";
  ta.value = opts.value;
  ta.placeholder = opts.placeholder;

  const findingsEl = document.createElement("div");
  findingsEl.className = "gbe-findings";

  field.append(head, picker, ta, findingsEl);

  // --- insertion ---
  const insert = (lines: readonly string[]): void => {
    const existing = ta.value.replace(/\s+$/, "");
    ta.value = (existing ? `${existing}\n` : "") + lines.join("\n");
    setPickerOpen(false);
    render();
    ta.focus();
    // Caret to the end, so the next thing typed continues the block rather than
    // landing wherever the caret happened to be before the button was clicked.
    ta.setSelectionRange(ta.value.length, ta.value.length);
  };

  const renderPicker = (): void => {
    picker.replaceChildren();
    const available = blocksFor(opts.slot, ctx.machine, ctx.postId);
    if (available.length === 0) {
      const empty = document.createElement("div");
      empty.className = "gbe-empty";
      empty.textContent = t("gcodeEditor.noStandardBlocks", { dialect: DIALECT_LABEL[dialectOf(ctx.postId)] });
      picker.append(empty);
      return;
    }
    for (const { option, lines } of available) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "gbe-option";
      const title = document.createElement("div");
      title.className = "gbe-option-label";
      const optLabelKey = `gcodeGlossary.${option.id}.label`;
      title.textContent = t(optLabelKey) !== optLabelKey ? t(optLabelKey) : option.label;
      const blurb = document.createElement("div");
      blurb.className = "gbe-option-blurb";
      const optBlurbKey = `gcodeGlossary.${option.id}.blurb`;
      blurb.textContent = t(optBlurbKey) !== optBlurbKey ? t(optBlurbKey) : option.blurb;
      const code = document.createElement("code");
      code.className = "gbe-option-code";
      code.textContent = lines.join("\n");
      row.append(title, blurb, code);
      if (option.caution) {
        const caution = document.createElement("div");
        caution.className = "gbe-option-caution";
        const optCautionKey = `gcodeGlossary.${option.id}.caution`;
        const cautionText = t(optCautionKey) !== optCautionKey ? t(optCautionKey) : option.caution;
        caution.textContent = `${t("preflight.warning")} · ${cautionText}`;
        row.append(caution);
      }
      row.addEventListener("click", () => insert(lines));
      picker.append(row);
    }
  };

  /**
   * Character range of a 1-based line within the textarea's value.
   *
   * Split on "\n" alone: a textarea's `value` is the API value, which the HTML
   * spec normalises to LF regardless of what was pasted in, so there are no
   * carriage returns here to account for in the offsets.
   */
  const lineRange = (text: string, line: number): [number, number] | null => {
    const lines = text.split("\n");
    if (line < 1 || line > lines.length) return null;
    let start = 0;
    for (let i = 0; i < line - 1; i++) start += lines[i].length + 1;
    return [start, start + lines[line - 1].length];
  };

  /** Put the caret on the offending line, select it, and bring it into view. */
  const revealLine = (line: number): void => {
    const range = lineRange(ta.value, line);
    if (!range) return;
    ta.focus();
    ta.setSelectionRange(range[0], range[1]);
    // Selecting does not reliably scroll, and the box shows four rows, so a
    // finding on line six would otherwise select something you cannot see.
    // `wrap="off"` keeps one logical line on one visual row, which is what makes
    // this arithmetic correct.
    const cs = getComputedStyle(ta);
    const lineHeight =
      Number.parseFloat(cs.lineHeight) || Number.parseFloat(cs.fontSize) * 1.5 || 16;
    const target = (line - 1) * lineHeight - ta.clientHeight / 2 + lineHeight / 2;
    ta.scrollTop = Math.max(0, target);
  };

  // --- findings ---
  const render = (): void => {
    const text = ta.value;

    const findings = checkBlock(text, {
      postId: ctx.postId,
      slot: opts.slot,
      coolantEnabled: ctx.coolantEnabled,
    });
    findingsEl.replaceChildren();
    for (const f of findings) {
      // A button, not a div: a finding names a line, so it should take you
      // there — and that has to work from the keyboard too.
      const row = document.createElement("button");
      row.type = "button";
      row.className = `gbe-finding ${f.severity === "error" ? "gbe-bad" : "gbe-caution"}`;
      row.textContent = `${f.severity === "error" ? t("preflight.error") : t("preflight.warning")} · ${f.message}`;
      if (f.line !== undefined) {
        row.classList.add("gbe-finding--linked");
        row.title = t("gcodeEditor.goToLine", { line: f.line });
        row.addEventListener("click", () => revealLine(f.line as number));
      }
      findingsEl.append(row);
    }
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  const scheduleRender = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      render();
    }, RENDER_DEBOUNCE_MS);
  };

  // The picker is a POPOVER, not an inline section: it used to expand in flow and
  // shove the textarea down the dialog, so opening the menu moved the thing you
  // were about to type into. It now overlays, anchored under its button.
  const onDocPointerDown = (e: PointerEvent): void => {
    if (!field.contains(e.target as Node)) setPickerOpen(false);
  };
  const setPickerOpen = (open: boolean): void => {
    pickerOpen = open;
    picker.hidden = !open;
    addBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      renderPicker();
      document.addEventListener("pointerdown", onDocPointerDown, true);
    } else {
      document.removeEventListener("pointerdown", onDocPointerDown, true);
    }
  };

  addBtn.addEventListener("click", () => setPickerOpen(!pickerOpen));
  // Escape closes the picker only — the dialog's own Escape handler would
  // otherwise discard the whole edit while a menu was open.
  field.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && pickerOpen) {
        e.stopPropagation();
        setPickerOpen(false);
        addBtn.focus();
      }
    },
    true,
  );
  ta.addEventListener("input", scheduleRender);

  renderPicker();
  render();

  return {
    field,
    get value() {
      return ta.value;
    },
    refresh(next: BlockContext) {
      ctx = next;
      renderPicker();
      render();
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      document.removeEventListener("pointerdown", onDocPointerDown, true);
    },
  };
}
