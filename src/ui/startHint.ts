/**
 * The quiet "what do I do now?" on an empty drawing.
 *
 * A new project is a grid, a stock outline and fifty icons. People who got that
 * far were about as likely to leave as to draw anything — nothing on the canvas
 * said what to do first, or that drawing was only the first of three steps. This
 * puts the answer on the canvas itself, in the place a blank page has a prompt,
 * and takes it away the moment there is a shape (or a toolpath) to look at.
 *
 * It is text over the canvas, not a tour: it never takes a click, has nothing to
 * dismiss, and the keys it names come from the tool registry rather than being
 * typed here, so it cannot go on advertising a shortcut that has moved.
 */

import type { CAMOperation } from "../cam/types";
import { onLocaleChange, t } from "../i18n";
import { ORIGIN_ENTITY_ID } from "../model/ids";
import { shortcutForTool } from "../tools/shortcuts";

/** The tools the hint names, in the order shown. Ids are the registry's. */
const HINT_TOOLS = [
  ["rect", "startHint.rect"],
  ["circle", "startHint.circle"],
  ["line", "startHint.line"],
] as const;

/**
 * Nothing drawn and nothing to cut. The hidden origin point every document
 * carries does not count — see {@link ORIGIN_ENTITY_ID}.
 */
export function isBlankDrawing(doc: {
  entities: readonly { id: string }[];
  operations: readonly CAMOperation[];
}): boolean {
  return doc.operations.length === 0 && !doc.entities.some((e) => e.id !== ORIGIN_ENTITY_ID);
}

interface Hintable {
  entities: readonly { id: string }[];
  operations: readonly CAMOperation[];
  onChange(cb: () => void): void;
}

export class StartHint {
  private readonly el: HTMLElement;

  constructor(
    host: HTMLElement,
    private readonly doc: Hintable,
    /** True while the user has not started: the Select tool, and no part about to be inserted. */
    private readonly selecting: () => boolean = () => true,
  ) {
    this.el = document.createElement("div");
    this.el.className = "start-hint";
    this.el.setAttribute("role", "note");
    this.build();
    host.appendChild(this.el);
    doc.onChange(() => this.update());
    onLocaleChange(() => this.build());
    this.update();
  }

  /**
   * A blank drawing gets the whole prompt. A drawing with shapes and no toolpath
   * gets only the next step, one line over the canvas, which goes once the first
   * toolpath exists. Anything else gets nothing. Cheap: called on every change.
   */
  update(): void {
    const blank = isBlankDrawing(this.doc);
    const nextOnly = !blank && this.doc.operations.length === 0;
    // The full prompt is for someone who has not started. Picking a drawing tool is
    // starting, so is choosing a part to insert, and the prompt must not sit over either.
    const full = blank && this.selecting();
    this.el.hidden = !full && !nextOnly;
    this.el.classList.toggle("start-hint-next-only", nextOnly);
  }

  private build(): void {
    const title = div("start-hint-title", t("startHint.title"));

    const keys = div("start-hint-keys");
    for (const [toolId, labelKey] of HINT_TOOLS) {
      const key = shortcutForTool(toolId);
      if (!key) continue;
      const item = document.createElement("span");
      item.className = "start-hint-key";
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      item.append(kbd, ` ${t(labelKey)}`);
      keys.appendChild(item);
    }

    const drop = div("start-hint-line", t("startHint.drop"));
    const next = div(
      "start-hint-line start-hint-next",
      t("startHint.next", {
        tab: t("tabs.toolpaths"),
        add: t("cam.addToolpath"),
        generate: t("cam.generateGcode"),
      }),
    );

    this.el.replaceChildren(title, keys, drop, next);
  }
}

function div(className: string, text?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
