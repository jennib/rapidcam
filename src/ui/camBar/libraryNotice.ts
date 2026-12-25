import { libraryToolChanges, type ToolChanges, type ToolValueChange, updateJobTool } from "../../cam/libraryChanges";
import { loadLibrary } from "../../cam/toolLibrary";
import { formatFeed, formatLength, type Unit } from "../../core/units";
import { t, tPlural } from "../../i18n";
import type { CADDocument } from "../../model/document";
import { toast } from "../toast";

/** The Tool Library's own label for a value, so both places call it the same thing. */
function valueLabel(key: ToolValueChange["key"], unit: Unit): string {
  const threadMill = key === "neckDiameter" || key === "reach" || key === "tipFlat";
  return t(`${threadMill ? "toolpath" : "toolLibrary"}.${key}`, { unit });
}

function valueText(key: ToolValueChange["key"], v: number | undefined, unit: Unit): string {
  if (v === undefined) return "–";
  if (key === "feedrate" || key === "plungeRate") return formatFeed(v, unit);
  if (key === "spindleSpeed" || key === "vAngle" || key === "tipAngle") return String(Number(v.toFixed(2)));
  return formatLength(v, unit);
}

/**
 * The Toolpaths panel's notice that a tool in this job says something other than
 * the Tool Library does, with what differs, and a button to take the library's
 * numbers. It never changes a toolpath by itself (`cam/libraryChanges.ts`).
 *
 * "Keep" hides a tool until its numbers change again. Held in memory only: a job
 * opened another day is worth telling once more, and nothing about it belongs in
 * the file.
 */
export class LibraryNotice {
  readonly root = document.createElement("div");
  private readonly kept = new Set<string>();

  constructor(
    private readonly doc: CADDocument,
    private readonly pushHistory?: () => void,
    private readonly projectName?: () => string,
  ) {
    this.root.className = "cam-library-changes";
    this.root.dataset.testid = "library-changes";
    this.root.hidden = true;
  }

  refresh(): void {
    const found = this.changes().filter((c) => !this.kept.has(this.keepKey(c)));
    this.root.hidden = found.length === 0;
    this.root.replaceChildren();
    if (found.length === 0) return;
    const title = document.createElement("div");
    title.textContent = tPlural("cam.libraryChanged", found.length);
    this.root.append(title, ...found.map((c) => this.row(c)));
  }

  private changes(): ToolChanges[] {
    // A laser and a tufting gun run no cutter, whatever an operation still names.
    if (this.doc.isLaser || this.doc.isTufting) return [];
    // This runs on every document change: read the library only when a tool is linked.
    if (!this.doc.operations.some((o) => o.toolId)) return [];
    return libraryToolChanges(this.doc, loadLibrary());
  }

  /** One tool saying these numbers, in this file. */
  private keepKey(c: ToolChanges): string {
    return JSON.stringify([this.projectName?.() ?? "", c.tool.id, c.changes]);
  }

  private row(c: ToolChanges): HTMLElement {
    const unit = c.tool.unit ?? this.doc.displayUnit;
    const row = document.createElement("div");
    row.className = "cam-library-change";
    row.dataset.toolId = c.tool.id;

    const name = document.createElement("div");
    name.className = "cam-library-change-name";
    name.textContent = c.tool.name;
    const list = document.createElement("ul");
    for (const ch of c.changes) {
      const li = document.createElement("li");
      li.textContent = `${valueLabel(ch.key, unit)}: ${valueText(ch.key, ch.job, unit)} → ${valueText(ch.key, ch.library, unit)}`;
      list.appendChild(li);
    }
    const foot = document.createElement("div");
    foot.className = "cam-library-change-foot";
    const used = document.createElement("span");
    used.textContent = tPlural("cam.libraryChangedUse", c.ops.length);
    foot.append(
      used,
      this.button("cam.libraryUpdate", "cam.libraryUpdateTip", () => this.update(c.tool.id)),
      this.button("cam.libraryKeep", "cam.libraryKeepTip", () => {
        this.kept.add(this.keepKey(c));
        this.refresh();
      }),
    );
    row.append(name, list, foot);
    return row;
  }

  private button(label: string, tip: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.className = "cam-setting-btn";
    b.textContent = t(label);
    b.title = t(tip);
    b.addEventListener("click", onClick);
    return b;
  }

  /** Compared afresh, not from the row: the library may have moved on since it was drawn. */
  private update(toolId: string): void {
    const now = this.changes().find((c) => c.tool.id === toolId);
    if (!now) {
      this.refresh();
      return;
    }
    this.pushHistory?.();
    updateJobTool(this.doc, now.tool);
    // The panel re-renders on this, and the notice with it.
    this.doc.emitChange();
    toast(tPlural("cam.libraryUpdated", now.ops.length, { tool: now.tool.name }), 4000);
  }
}
