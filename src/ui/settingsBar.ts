import { type Unit, parseLength, formatLength } from "../core/units";
import type { CADDocument, OriginX, OriginY, OriginZ, RotarySettings } from "../model/document";
import { SHEET_MARGIN, deriveSheet } from "../model/document";
import { pinVariableUnits } from "../model/variables";
import { getBed } from "../core/prefs";
import { defaultRotarySettings } from "../cam/klein";
import { onLocaleChange, t } from "../i18n";
import { applyMaterial } from "../cam/applyMaterial";
import { isMaterialId } from "../cam/materials";
import { fillMaterialSelect, materialAppliedNotice } from "./materialLabels";
import { keepBoardsClear } from "../cam/boards";
import { BoardList } from "./boardList";
import { toast } from "./toast";

/**
 * True when the blank sits where New Project puts it: at the standard margin on
 * the sheet the app derives from it. Anything else is a position someone chose.
 */
export function isAutoLayout(
  doc: CADDocument,
  r: { x: number; y: number; width: number; height: number },
): boolean {
  const sheet = deriveSheet(doc, getBed());
  return (
    r.x === SHEET_MARGIN &&
    r.y === SHEET_MARGIN &&
    !!sheet &&
    sheet.width === doc.canvas.width &&
    sheet.height === doc.canvas.height
  );
}

/** True when the blank reaches past any sheet edge (a hair of tolerance for float noise). */
export function stockOverflowsSheet(
  r: { x: number; y: number; width: number; height: number },
  sheet: { width: number; height: number },
): boolean {
  const eps = 1e-6;
  return (
    r.x < -eps || r.y < -eps || r.x + r.width > sheet.width + eps || r.y + r.height > sheet.height + eps
  );
}

export class SettingsBar {
  private widthInput!: HTMLInputElement;
  private heightInput!: HTMLInputElement;
  private widthField!: HTMLElement;
  private heightField!: HTMLElement;
  private stockInput!: HTMLInputElement;
  /** Set once the user types a sheet size; suppresses {@link autoSheet}. */
  private sheetIsManual = false;
  private placeFold!: HTMLDetailsElement;
  private boardList!: BoardList;
  private placeFoldSummary!: HTMLElement;
  private stockFillsCheck!: HTMLInputElement;
  private stockWInput!: HTMLInputElement;
  private stockHInput!: HTMLInputElement;
  private stockXInput!: HTMLInputElement;
  private offsetNoteEl!: HTMLElement;
  private stockOverflowEl!: HTMLElement;
  private stockYInput!: HTMLInputElement;
  private stockRectFields!: HTMLElement[];
  private originXSelect!: HTMLSelectElement;
  private originYSelect!: HTMLSelectElement;
  private originZSelect!: HTMLSelectElement;
  private endReturnCheck!: HTMLInputElement;
  private endXInput!: HTMLInputElement;
  private endYInput!: HTMLInputElement;
  private parkGroup!: HTMLElement;
  private parkCheck!: HTMLInputElement;
  private parkXInput!: HTMLInputElement;
  private parkYInput!: HTMLInputElement;
  private jobInput!: HTMLInputElement;
  private revisionInput!: HTMLInputElement;
  private notesInput!: HTMLTextAreaElement;
  private counterInput!: HTMLInputElement;
  private unitSelect!: HTMLSelectElement;
  private content!: HTMLElement;
  private isCollapsed = true;
  private panelWidth = 200;

  private titleEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private stockGroup!: HTMLElement;
  private originGroup!: HTMLElement;
  private endGroup!: HTMLElement;
  private jobGroup!: HTMLElement;
  private unitsField!: HTMLElement;
  private stockFillsField!: HTMLElement;
  private stockThicknessField!: HTMLElement;
  private fitInput!: HTMLInputElement;
  private fitField!: HTMLElement;
  private materialSelect!: HTMLSelectElement;
  private materialField!: HTMLElement;
  private originXField!: HTMLElement;
  private originYField!: HTMLElement;
  private originZField!: HTMLElement;
  private endReturnField!: HTMLElement;
  private endXField!: HTMLElement;
  private endYField!: HTMLElement;
  private parkChangeField!: HTMLElement;
  private parkXField!: HTMLElement;
  private parkYField!: HTMLElement;
  private jobField!: HTMLElement;
  private revisionField!: HTMLElement;
  private notesField!: HTMLElement;
  private counterField!: HTMLElement;
  private counterBtn!: HTMLButtonElement;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    private pushHistory: () => void,
    /**
     * Stock thickness is the global `stock` that variables, dimensions,
     * generator features, and CAM `paramExprs` are all allowed to reference, so
     * changing it has to re-drive them exactly as editing a variable does — an
     * `emitChange()` alone only repaints, leaving a `depth: "-stock"` operation
     * (and a box joint sized to the material) showing the OLD thickness until
     * some unrelated edit happened to trigger a solve.
     *
     * The blank's SIZE AND POSITION run through here for the same reason. That
     * was missed when positioned stock shipped: `commitStockRect` repainted and
     * nothing else, so resizing the material left everything derived from it
     * stale — most visibly a workholding clamp, which is placed against a stock
     * edge and would go on describing the edge's old position.
     */
    private onStockChanged: () => void = () => {},
  ) {
    this.build();
    this.host.classList.add("collapsed");
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.doc.onChange(() => this.refresh());
    this.refresh();
  }

  private build(): void {
    const resizer = document.createElement("div");
    resizer.className = "settings-resizer";
    this.host.appendChild(resizer);
    this.bindResizer(resizer);

    const header = document.createElement("div");
    header.className = "settings-header";
    this.titleEl = document.createElement("div");
    this.titleEl.className = "settings-title";
    this.titleEl.textContent = t("projectSettings.title");
    header.appendChild(this.titleEl);
    this.toggleBtn = document.createElement("button");
    this.toggleBtn.className = "settings-toggle";
    this.toggleBtn.textContent = "›";
    this.toggleBtn.title = t("common.collapseExpand");
    this.toggleBtn.addEventListener("click", () => this.toggleCollapse());
    // The Design tab's stock link asks for Project Settings by name, so it does
    // not need to know this bar's collapse state.
    window.addEventListener("rcam:open-project-settings", () => {
      if (this.isCollapsed) this.toggleCollapse();
    });
    header.appendChild(this.toggleBtn);
    this.host.appendChild(header);

    this.content = document.createElement("div");
    this.content.className = "settings-content";
    this.host.appendChild(this.content);

    // Material — ONE rectangle for the user: the blank they will cut (width,
    // height, thickness). Two rectangles (a "Sheet" and a "Stock" inside it, the
    // latter with an offset) was one too many to read; Vectric and Fusion ask only
    // for the material. The model is unchanged: Width/Height edit doc.stockRect
    // when there is one, else the canvas (stock fills the sheet).
    //
    // The sheet (the drawing frame the stock and clamps sit within, NOT the
    // machine's bed — see SETTINGS_MODEL.md) and the blank's offset on it are
    // still there, folded under "Position on sheet": they only matter for a
    // blank that does not start at the frame's corner.
    //
    // For a rotary job the canvas IS the unrolled cylinder surface: refresh()
    // moves the canvas fields into this group as Length + Diameter and hides the
    // flat blank's fields and the fold (the cylinder is the stock).
    this.stockGroup = this.group("Material");
    this.stockWInput = this.dimInput();
    this.stockHInput = this.dimInput();
    this.stockXInput = this.dimInput();
    this.stockYInput = this.dimInput();
    this.stockRectFields = [
      this.field("Width", this.stockWInput),
      this.field("Height", this.stockHInput),
      this.field("Offset X", this.stockXInput),
      this.field("Offset Y", this.stockYInput),
    ];
    this.stockGroup.appendChild(this.stockRectFields[0]);
    this.stockGroup.appendChild(this.stockRectFields[1]);
    this.stockInput = this.dimInput();
    this.stockThicknessField = this.field("Thickness", this.stockInput);
    this.stockGroup.appendChild(this.stockThicknessField);
    // The project's joint fit allowance — the `fit` every generated joint's
    // clearance follows. Beside the thickness because it belongs to the same
    // board: it is a property of the material and the machine, not of a joint.
    this.fitInput = this.dimInput();
    this.fitField = this.field("Joint clearance", this.fitInput);
    this.stockGroup.appendChild(this.fitField);
    // What the board is. Beside the thickness for the same reason as the
    // clearance; choosing it sets the job's feeds (`cam/applyMaterial.ts`).
    this.materialSelect = document.createElement("select");
    this.materialSelect.className = "unit";
    this.materialSelect.dataset.testid = "project-material";
    fillMaterialSelect(this.materialSelect, this.doc.material);
    // Labelled "Type": its group is already called Material.
    this.materialField = this.field("Type", this.materialSelect);
    this.stockGroup.appendChild(this.materialField);
    // A blank that hangs off the sheet is silently clipped from view: say so.
    this.stockOverflowEl = document.createElement("p");
    this.stockOverflowEl.className = "post-settings-note settings-stock-overflow";
    this.stockOverflowEl.setAttribute("role", "alert");
    this.stockOverflowEl.style.color = "var(--warning, #e0a030)";
    this.stockOverflowEl.style.display = "none";
    this.stockOverflowEl.textContent = t("projectSettings.stockOverflow");
    this.stockGroup.appendChild(this.stockOverflowEl);

    this.placeFold = document.createElement("details");
    this.placeFold.className = "settings-fold";
    this.placeFoldSummary = document.createElement("summary");
    this.placeFoldSummary.textContent = t("projectSettings.positionOnSheet");
    this.placeFold.appendChild(this.placeFoldSummary);
    this.stockFillsCheck = document.createElement("input");
    this.stockFillsCheck.type = "checkbox";
    this.stockFillsCheck.className = "settings-checkbox";
    this.stockFillsField = this.field("Fills sheet", this.stockFillsCheck);
    this.placeFold.appendChild(this.stockFillsField);
    this.placeFold.appendChild(this.stockRectFields[2]);
    this.placeFold.appendChild(this.stockRectFields[3]);
    // What the offset is measured from, said beside it (plain-language rule).
    this.offsetNoteEl = document.createElement("p");
    this.offsetNoteEl.className = "post-settings-note settings-offset-note";
    this.offsetNoteEl.textContent = t("projectSettings.offsetNote");
    this.placeFold.appendChild(this.offsetNoteEl);
    this.widthInput = this.dimInput();
    this.widthField = this.field("Sheet width", this.widthInput);
    this.heightInput = this.dimInput();
    this.heightField = this.field("Sheet height", this.heightInput);
    this.placeFold.appendChild(this.widthField);
    this.placeFold.appendChild(this.heightField);
    this.stockGroup.appendChild(this.placeFold);
    this.boardList = new BoardList(this.doc, this.pushHistory, () => this.onStockChanged());
    this.stockGroup.appendChild(this.boardList.el);
    this.content.appendChild(this.stockGroup);

    // Origin (WCS)
    this.originGroup = this.group("Origin (WCS)");

    this.originXSelect = this.makeSelect([
      ["left", "Left"],
      ["center", "Center"],
      ["right", "Right"],
    ]);
    this.originXField = this.field("X", this.originXSelect);
    this.originGroup.appendChild(this.originXField);

    this.originYSelect = this.makeSelect([
      ["front", "Front"],
      ["center", "Center"],
      ["back", "Back"],
    ]);
    this.originYField = this.field("Y", this.originYSelect);
    this.originGroup.appendChild(this.originYField);

    this.originZSelect = this.makeSelect([
      ["top", "Top of stock"],
      ["bed", "Bed"],
    ]);
    this.originZField = this.field("Z", this.originZSelect);
    this.originGroup.appendChild(this.originZField);

    this.content.appendChild(this.originGroup);

    // (Machine config — post-processor, tool changer — lives in the top-bar
    // Settings dialog, not this per-project panel.)

    // Program end — optional park position at program end (before M30).
    this.endGroup = this.group("End Position");
    this.endReturnCheck = document.createElement("input");
    this.endReturnCheck.type = "checkbox";
    this.endReturnCheck.className = "settings-checkbox";
    this.endReturnField = this.field("Return to position", this.endReturnCheck);
    this.endGroup.appendChild(this.endReturnField);
    this.endXInput = this.dimInput();
    this.endYInput = this.dimInput();
    this.endXField = this.field("End X", this.endXInput);
    this.endYField = this.field("End Y", this.endYInput);
    this.endGroup.appendChild(this.endXField);
    this.endGroup.appendChild(this.endYField);
    this.content.appendChild(this.endGroup);

    // Tool-change park — where the tool rapids for a manual tool change (mill
    // only; hidden for lasers, which have no tool changes).
    this.parkGroup = this.group("Tool Change");
    this.parkCheck = document.createElement("input");
    this.parkCheck.type = "checkbox";
    this.parkCheck.className = "settings-checkbox";
    this.parkChangeField = this.field("Park for change", this.parkCheck);
    this.parkGroup.appendChild(this.parkChangeField);
    this.parkXInput = this.dimInput();
    this.parkYInput = this.dimInput();
    this.parkXField = this.field("Park X", this.parkXInput);
    this.parkYField = this.field("Park Y", this.parkYInput);
    this.parkGroup.appendChild(this.parkXField);
    this.parkGroup.appendChild(this.parkYField);
    this.content.appendChild(this.parkGroup);

    // Job metadata (informational; written to the G-code header)
    this.jobGroup = this.group("Job");
    this.jobInput = this.textInput("part / job name");
    this.jobField = this.field("Job", this.jobInput);
    this.jobGroup.appendChild(this.jobField);
    this.revisionInput = this.textInput("e.g. A");
    this.revisionField = this.field("Revision", this.revisionInput);
    this.jobGroup.appendChild(this.revisionField);
    this.notesInput = document.createElement("textarea");
    this.notesInput.className = "dim";
    this.notesInput.rows = 2;
    this.notesInput.placeholder = "notes (optional)";
    this.notesField = this.field("Notes", this.notesInput);
    this.jobGroup.appendChild(this.notesField);
    // Serial counter — exposed to formulas as `counter`/`serial`/`seq`. The +1
    // button bumps it; the number field lets you set it directly.
    const counterRow = document.createElement("div");
    counterRow.style.cssText = "display:flex;gap:4px;align-items:center;";
    this.counterInput = document.createElement("input");
    this.counterInput.className = "dim";
    this.counterInput.type = "number";
    this.counterInput.min = "0";
    this.counterInput.step = "1";
    this.counterInput.style.width = "64px";
    counterRow.appendChild(this.counterInput);
    this.counterBtn = document.createElement("button");
    this.counterBtn.className = "btn";
    this.counterBtn.textContent = "+1";
    this.counterBtn.title =
      "Increment the serial counter (available in formulas as `counter` / `serial` / `seq`)";
    counterRow.appendChild(this.counterBtn);
    this.counterField = this.field("Counter", counterRow);
    this.jobGroup.appendChild(this.counterField);
    this.content.appendChild(this.jobGroup);

    // Units
    this.unitSelect = document.createElement("select");
    this.unitSelect.className = "unit";
    for (const u of ["mm", "in"] as Unit[]) {
      const opt = document.createElement("option");
      opt.value = u;
      opt.textContent = u;
      this.unitSelect.appendChild(opt);
    }
    this.unitsField = this.field("Units", this.unitSelect);
    this.content.appendChild(this.unitsField);

    // Events
    this.widthInput.addEventListener("change", () => this.commitSize());
    this.heightInput.addEventListener("change", () => this.commitSize());
    this.stockInput.addEventListener("change", () => {
      const v = parseLength(this.stockInput.value, this.doc.displayUnit);
      if (v !== null && v > 0) {
        this.pushHistory();
        this.doc.stockThickness = v;
        this.onStockChanged();
        this.doc.emitChange();
      }
    });
    this.fitInput.addEventListener("change", () => {
      const v = parseLength(this.fitInput.value, this.doc.displayUnit);
      if (v !== null && v >= 0 && v !== this.doc.fitAllowance) {
        this.pushHistory();
        this.doc.fitAllowance = v;
        // `fit` is read by generator features exactly as `stock` is, so it
        // re-drives them the same way.
        this.onStockChanged();
        this.doc.emitChange();
      } else {
        this.fitInput.value = formatLength(this.doc.fitAllowance, this.doc.displayUnit);
      }
    });
    this.materialSelect.addEventListener("change", () => {
      const v = this.materialSelect.value;
      const material = isMaterialId(v) ? v : undefined;
      if (material === this.doc.material) return;
      this.pushHistory();
      const applied = applyMaterial(this.doc, material);
      this.doc.emitChange();
      // Said, not just done: it rewrites numbers in toolpaths nobody opened.
      const notice = materialAppliedNotice(material, applied, this.doc.operations.length);
      if (notice) toast(notice, 9000);
    });
    this.stockFillsCheck.addEventListener("change", () => this.commitStockRect());
    // Width/Height: the blank's size. While the stock fills the sheet the blank
    // IS the sheet, so they resize it; otherwise they resize the positioned blank.
    for (const el of [this.stockWInput, this.stockHInput])
      el.addEventListener("change", () =>
        this.doc.stockRect === null ? this.commitFillingSize() : this.commitStockRect(),
      );
    // Typing an offset positions the blank, which means it no longer fills.
    for (const el of [this.stockXInput, this.stockYInput])
      el.addEventListener("change", () => {
        this.stockFillsCheck.checked = false;
        this.commitStockRect();
      });
    this.originXSelect.addEventListener("change", () => {
      this.pushHistory();
      this.doc.origin.x = this.originXSelect.value as OriginX;
      this.doc.emitChange();
    });
    this.originYSelect.addEventListener("change", () => {
      this.pushHistory();
      this.doc.origin.y = this.originYSelect.value as OriginY;
      this.doc.emitChange();
    });
    this.originZSelect.addEventListener("change", () => {
      this.pushHistory();
      this.doc.origin.z = this.originZSelect.value as OriginZ;
      this.doc.emitChange();
    });
    this.endReturnCheck.addEventListener("change", () => {
      this.pushHistory();
      if (this.endReturnCheck.checked) {
        const x = parseLength(this.endXInput.value, this.doc.displayUnit) ?? 0;
        const y = parseLength(this.endYInput.value, this.doc.displayUnit) ?? 0;
        this.doc.endPosition = { x, y };
      } else {
        this.doc.endPosition = null;
      }
      this.doc.emitChange();
    });
    const commitEnd = (): void => {
      if (!this.doc.endPosition) return;
      const x = parseLength(this.endXInput.value, this.doc.displayUnit);
      const y = parseLength(this.endYInput.value, this.doc.displayUnit);
      this.pushHistory();
      this.doc.endPosition = {
        x: x ?? this.doc.endPosition.x,
        y: y ?? this.doc.endPosition.y,
      };
      this.doc.emitChange();
    };
    this.endXInput.addEventListener("change", commitEnd);
    this.endYInput.addEventListener("change", commitEnd);
    this.parkCheck.addEventListener("change", () => {
      this.pushHistory();
      if (this.parkCheck.checked) {
        const x = parseLength(this.parkXInput.value, this.doc.displayUnit) ?? 0;
        const y = parseLength(this.parkYInput.value, this.doc.displayUnit) ?? 0;
        this.doc.toolChangePosition = { x, y };
      } else {
        this.doc.toolChangePosition = null;
      }
      this.doc.emitChange();
    });
    const commitPark = (): void => {
      if (!this.doc.toolChangePosition) return;
      const x = parseLength(this.parkXInput.value, this.doc.displayUnit);
      const y = parseLength(this.parkYInput.value, this.doc.displayUnit);
      this.pushHistory();
      this.doc.toolChangePosition = {
        x: x ?? this.doc.toolChangePosition.x,
        y: y ?? this.doc.toolChangePosition.y,
      };
      this.doc.emitChange();
    };
    this.parkXInput.addEventListener("change", commitPark);
    this.parkYInput.addEventListener("change", commitPark);
    const commitMeta = (): void => {
      const job = this.jobInput.value.trim();
      const revision = this.revisionInput.value.trim();
      const notes = this.notesInput.value.trim();
      const next = { ...(job && { job }), ...(revision && { revision }), ...(notes && { notes }) };
      const cur = this.doc.metadata ?? {};
      if (cur.job === next.job && cur.revision === next.revision && cur.notes === next.notes)
        return;
      this.pushHistory();
      this.doc.metadata = next;
      this.doc.emitChange();
    };
    this.jobInput.addEventListener("change", commitMeta);
    this.revisionInput.addEventListener("change", commitMeta);
    this.notesInput.addEventListener("change", commitMeta);
    const commitCounter = (): void => {
      const v = Math.max(0, Math.trunc(this.counterInput.valueAsNumber) || 0);
      if (v === this.doc.counter) return;
      this.pushHistory();
      this.doc.counter = v;
      // A serial number is a formula input (like `stock`), so a change must
      // re-drive anything referencing `counter`/`serial`/`seq`.
      this.onStockChanged();
      this.doc.emitChange();
    };
    this.counterInput.addEventListener("change", commitCounter);
    this.counterBtn.addEventListener("click", () => {
      this.pushHistory();
      this.doc.counter += 1;
      this.onStockChanged();
      this.doc.emitChange();
    });
    this.unitSelect.addEventListener("change", () => {
      const next = this.unitSelect.value as Unit;
      if (next === this.doc.displayUnit) return;
      // Rewriting variable exprs is a document edit, so it has to be undoable
      // along with the switch that caused it.
      this.pushHistory();
      pinVariableUnits(this.doc.variables, this.doc.displayUnit);
      this.doc.displayUnit = next;
      this.doc.emitChange();
    });
  }

  private get panel(): HTMLElement {
    return this.host.parentElement as HTMLElement;
  }

  private bindResizer(resizer: HTMLElement): void {
    let startX = 0,
      startWidth = 0;
    const onMove = (e: PointerEvent) => {
      const delta = startX - e.clientX;
      this.panelWidth = Math.max(120, Math.min(600, startWidth + delta));
      this.panel.style.width = `${this.panelWidth}px`;
      window.dispatchEvent(new Event("resize"));
    };
    const onUp = (e: PointerEvent) => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      this.panel.classList.remove("resizing");
      resizer.releasePointerCapture(e.pointerId);
    };
    resizer.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      startX = e.clientX;
      startWidth = this.panel.offsetWidth;
      this.panel.classList.add("resizing");
      resizer.setPointerCapture(e.pointerId);
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.body.style.cursor = "col-resize";
      e.preventDefault();
    });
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

  private group(title: string): HTMLElement {
    const g = document.createElement("div");
    g.className = "settings-section";
    const h = document.createElement("div");
    h.className = "settings-section-title";
    h.textContent = title;
    g.appendChild(h);
    return g;
  }

  private field(label: string, control: HTMLElement): HTMLElement {
    const group = document.createElement("div");
    group.className = "settings-field-group";
    const lab = document.createElement("label");
    lab.textContent = label;
    group.appendChild(lab);
    group.appendChild(control);
    return group;
  }

  private dimInput(): HTMLInputElement {
    const i = document.createElement("input");
    i.className = "dim";
    i.type = "text";
    i.spellcheck = false;
    return i;
  }

  private textInput(placeholder: string): HTMLInputElement {
    const i = document.createElement("input");
    i.className = "dim";
    i.type = "text";
    i.placeholder = placeholder;
    return i;
  }

  private makeSelect(options: [string, string][]): HTMLSelectElement {
    const sel = document.createElement("select");
    sel.className = "unit";
    for (const [v, l] of options) {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = l;
      sel.appendChild(opt);
    }
    return sel;
  }

  /** The active rotary cylinder for this doc, or null when it's not a rotary machine. */
  private rotarySettings(): RotarySettings | null {
    return this.doc.isRotary ? (this.doc.rotary ?? defaultRotarySettings(this.doc)) : null;
  }

  private setFieldLabel(field: HTMLElement, text: string): void {
    const l = field.querySelector("label");
    if (l) l.textContent = text;
  }

  private setGroupTitle(group: HTMLElement, text: string): void {
    const t = group.querySelector(".settings-section-title");
    if (t) t.textContent = text;
  }

  /**
   * Commit the positioned-stock rectangle. "Fills sheet" (checked) clears it
   * (doc.stockRect = null → the material is the whole work area). Otherwise the
   * rect is read from the fields, defaulting any blank/invalid entry to the current
   * stock (or the full work area on first use).
   */
  private commitStockRect(): void {
    this.pushHistory();
    if (this.stockFillsCheck.checked) {
      this.doc.stockRect = null;
    } else {
      const u = this.doc.displayUnit;
      const cur = this.doc.stockRect;
      const w = parseLength(this.stockWInput.value, u);
      const h = parseLength(this.stockHInput.value, u);
      const x = parseLength(this.stockXInput.value, u);
      const y = parseLength(this.stockYInput.value, u);
      this.doc.stockRect = {
        x: x ?? cur?.x ?? 0,
        y: y ?? cur?.y ?? 0,
        width: w !== null && w > 0 ? w : (cur?.width ?? this.doc.canvas.width),
        height: h !== null && h > 0 ? h : (cur?.height ?? this.doc.canvas.height),
      };
    }
    this.autoSheet();
    keepBoardsClear(this.doc);
    this.onStockChanged();
    this.doc.emitChange();
  }

  /**
   * Regrow the sheet to fit the stock (or to the bed, when one is configured).
   *
   * The stock is authoritative and is never touched here — the dependency runs
   * one way. Skipped once the user has typed a sheet size of their own, and for a
   * rotary document, whose canvas is the unrolled cylinder and already derived
   * (deriveSheet returns null to say so).
   */
  private autoSheet(): void {
    if (this.sheetIsManual) return;
    const next = deriveSheet(this.doc, getBed());
    if (!next) return;
    if (this.doc.canvas.width === next.width && this.doc.canvas.height === next.height) return;
    this.doc.canvas = { ...next };
  }

  /** Width/Height edited while the stock fills the sheet: resize the sheet itself. */
  private commitFillingSize(): void {
    const u = this.doc.displayUnit;
    const w = parseLength(this.stockWInput.value, u);
    const h = parseLength(this.stockHInput.value, u);
    const nw = w !== null && w > 0 ? w : this.doc.canvas.width;
    const nh = h !== null && h > 0 ? h : this.doc.canvas.height;
    if (nw === this.doc.canvas.width && nh === this.doc.canvas.height) {
      this.refresh();
      return;
    }
    this.pushHistory();
    this.doc.canvas = { width: nw, height: nh };
    keepBoardsClear(this.doc);
    this.onStockChanged();
    this.doc.emitChange();
  }

  private commitSize(): void {
    // Typing a sheet size is an override: from here on the sheet is yours and
    // stock edits stop resizing it (the user asked for "auto UNLESS I enter a
    // value"). Deliberately not persisted — it is a per-session intent, not a
    // property of the drawing.
    this.sheetIsManual = true;
    const u = this.doc.displayUnit;
    const w = parseLength(this.widthInput.value, u);
    const h = parseLength(this.heightInput.value, u);
    const rot = this.rotarySettings();
    if (rot) {
      // The two fields are Length (linear axis) and Diameter (wrapped axis). The
      // wrapped canvas dimension is locked to the circumference (π·⌀), so editing
      // the diameter resizes the cylinder surface and keeps doc.rotary in sync.
      const wrapX = rot.wrapAxis === "x";
      const diaInput = wrapX ? this.widthInput : this.heightInput;
      const lenInput = wrapX ? this.heightInput : this.widthInput;
      const diaVal = wrapX ? w : h; // the wrapped field holds the diameter
      const lenVal = wrapX ? h : w; // the other field holds the length
      const curLen = wrapX ? this.doc.canvas.height : this.doc.canvas.width;
      // A commit re-parses whatever's DISPLAYED, which refresh() rounds for
      // readability — doing that for BOTH fields unconditionally (even the one
      // the user didn't touch) truncated the exact stored diameter a little more
      // on every Length edit, drifting the wrap circumference off the true
      // cylinder and opening a seam gap over repeated edits. Only recommit a
      // field whose displayed text no longer matches what's actually stored.
      const diaChanged =
        diaVal !== null && diaVal > 0 && diaInput.value !== formatLength(rot.diameter, u);
      const lenChanged =
        lenVal !== null && lenVal > 0 && lenInput.value !== formatLength(curLen, u);
      if (diaChanged || lenChanged) this.pushHistory();
      if (diaChanged) {
        this.doc.rotary = { ...rot, diameter: diaVal! };
        const circ = Math.PI * diaVal!;
        if (wrapX) this.doc.canvas.width = circ;
        else this.doc.canvas.height = circ;
      }
      if (lenChanged) {
        if (wrapX) this.doc.canvas.height = lenVal!;
        else this.doc.canvas.width = lenVal!;
      }
      this.doc.emitChange();
      return;
    }
    if ((w !== null && w > 0) || (h !== null && h > 0)) this.pushHistory();
    if (w !== null && w > 0) this.doc.canvas.width = w;
    if (h !== null && h > 0) this.doc.canvas.height = h;
    keepBoardsClear(this.doc);
    this.doc.emitChange();
  }

  relabel(): void {
    if (this.titleEl) this.titleEl.textContent = t("projectSettings.title");
    if (this.toggleBtn) this.toggleBtn.title = t("common.collapseExpand");

    this.relabelForMachine();
    if (this.placeFoldSummary)
      this.placeFoldSummary.textContent = t("projectSettings.positionOnSheet");
    this.setGroupTitle(this.originGroup, t("projectSettings.origin"));
    this.setGroupTitle(this.endGroup, t("projectSettings.endPosition"));

    this.setGroupTitle(this.jobGroup, t("projectSettings.job"));

    this.setFieldLabel(this.stockFillsField, t("projectSettings.fillsSheet"));
    if (this.stockRectFields && this.stockRectFields.length >= 4) {
      this.setFieldLabel(this.stockRectFields[0], t("projectSettings.width"));
      this.setFieldLabel(this.stockRectFields[1], t("projectSettings.height"));
      this.setFieldLabel(this.stockRectFields[2], t("projectSettings.offsetX"));
      this.setFieldLabel(this.stockRectFields[3], t("projectSettings.offsetY"));
    }
    if (this.offsetNoteEl) this.offsetNoteEl.textContent = t("projectSettings.offsetNote");
    if (this.stockOverflowEl) this.stockOverflowEl.textContent = t("projectSettings.stockOverflow");

    this.setFieldLabel(this.stockThicknessField, t("projectSettings.thickness"));
    this.setFieldLabel(this.fitField, t("projectSettings.jointClearance"));
    this.fitField.title = t("projectSettings.jointClearanceTip");
    this.setFieldLabel(this.materialField, t("projectSettings.materialType"));
    this.materialField.title = t("projectSettings.materialTip");
    this.boardList.relabel();
    fillMaterialSelect(this.materialSelect, this.doc.material);
    this.setFieldLabel(this.originXField, t("projectSettings.x"));
    this.setFieldLabel(this.originYField, t("projectSettings.y"));
    this.setFieldLabel(this.originZField, t("projectSettings.z"));

    this.setFieldLabel(this.endReturnField, t("projectSettings.returnToPosition"));
    this.setFieldLabel(this.endXField, t("projectSettings.endX"));
    this.setFieldLabel(this.endYField, t("projectSettings.endY"));

    this.setFieldLabel(this.parkChangeField, t("projectSettings.parkForChange"));
    this.setFieldLabel(this.parkXField, t("projectSettings.parkX"));
    this.setFieldLabel(this.parkYField, t("projectSettings.parkY"));

    this.setFieldLabel(this.jobField, t("projectSettings.jobName"));
    this.setFieldLabel(this.revisionField, t("projectSettings.revision"));
    this.setFieldLabel(this.notesField, t("projectSettings.notes"));
    this.setFieldLabel(this.counterField, t("projectSettings.counter"));
    this.setFieldLabel(this.unitsField, t("projectSettings.units"));

    if (this.jobInput) this.jobInput.placeholder = t("projectSettings.jobPlaceholder");
    if (this.revisionInput) this.revisionInput.placeholder = t("projectSettings.revisionPlaceholder");
    if (this.notesInput) this.notesInput.placeholder = t("projectSettings.notesPlaceholder");
    if (this.counterBtn) this.counterBtn.title = t("projectSettings.counterTip");

    if (this.originXSelect) {
      const originXLabels: Record<string, string> = {
        left: t("projectSettings.originLeft"),
        center: t("projectSettings.originCenter"),
        right: t("projectSettings.originRight"),
      };
      for (const opt of Array.from(this.originXSelect.options)) {
        if (originXLabels[opt.value]) opt.textContent = originXLabels[opt.value];
      }
    }

    if (this.originZSelect) {
      const originZLabels: Record<string, string> = {
        top: t("projectSettings.originTop"),
        bed: t("projectSettings.originBed"),
      };
      for (const opt of Array.from(this.originZSelect.options)) {
        if (originZLabels[opt.value]) opt.textContent = originZLabels[opt.value];
      }
    }

    this.refresh();
  }

  /**
   * The labels that depend on the machine type as well as the language: a
   * tufting job's stock is the frame of cloth, its tool change is a yarn
   * change, and its frame stands upright, so the Y origin is bottom/top rather
   * than front/back. Called from both `relabel` and `refresh`, because either
   * the language or the machine type can change under it.
   */
  private relabelForMachine(): void {
    const tufting = this.doc.isTufting;
    this.setGroupTitle(
      this.stockGroup,
      t(tufting ? "projectSettings.frame" : "projectSettings.material"),
    );
    this.setGroupTitle(
      this.parkGroup,
      t(tufting ? "projectSettings.yarnChange" : "projectSettings.toolChange"),
    );
    if (this.originYSelect) {
      const originYLabels: Record<string, string> = {
        front: t(tufting ? "projectSettings.originBottom" : "projectSettings.originFront"),
        center: t("projectSettings.originCenter"),
        back: t(tufting ? "projectSettings.originTopEdge" : "projectSettings.originBack"),
      };
      for (const opt of Array.from(this.originYSelect.options)) {
        if (originYLabels[opt.value]) opt.textContent = originYLabels[opt.value];
      }
    }
  }

  private refresh(): void {
    const u = this.doc.displayUnit;
    const rot = this.rotarySettings();
    if (rot) {
      // Present the cylinder: one field is the Diameter (= wrapped dimension / π),
      // the other the Length (the linear axis).
      // The cylinder's two fields live in the Material group, before Thickness.
      this.stockGroup.insertBefore(this.widthField, this.stockThicknessField);
      this.stockGroup.insertBefore(this.heightField, this.stockThicknessField);
      const wrapX = rot.wrapAxis === "x";
      const diaInput = wrapX ? this.widthInput : this.heightInput;
      const lenInput = wrapX ? this.heightInput : this.widthInput;
      this.setFieldLabel(wrapX ? this.widthField : this.heightField, t("projectSettings.diameter"));
      this.setFieldLabel(wrapX ? this.heightField : this.widthField, t("projectSettings.length"));
      const dia = (wrapX ? this.doc.canvas.width : this.doc.canvas.height) / Math.PI;
      const len = wrapX ? this.doc.canvas.height : this.doc.canvas.width;
      if (document.activeElement !== diaInput) diaInput.value = formatLength(dia, u);
      if (document.activeElement !== lenInput) lenInput.value = formatLength(len, u);
    } else {
      this.placeFold.appendChild(this.widthField);
      this.placeFold.appendChild(this.heightField);
      this.setFieldLabel(this.widthField, t("projectSettings.sheetWidth"));
      this.setFieldLabel(this.heightField, t("projectSettings.sheetHeight"));
      if (document.activeElement !== this.widthInput)
        this.widthInput.value = formatLength(this.doc.canvas.width, u);
      if (document.activeElement !== this.heightInput)
        this.heightInput.value = formatLength(this.doc.canvas.height, u);
    }
    if (document.activeElement !== this.stockInput)
      this.stockInput.value = formatLength(this.doc.stockThickness, u);
    if (document.activeElement !== this.fitInput)
      this.fitInput.value = formatLength(this.doc.fitAllowance, u);
    this.materialSelect.value = this.doc.material ?? "";
    this.boardList.refresh();

    // Stock (positioned blank) — hidden for a rotary job. The checkbox reflects
    // whether the stock fills the work area; the fields show the effective blank
    // (the rect, or the whole work area when it fills) and disable when it fills.
    for (const el of [this.stockRectFields[0], this.stockRectFields[1], this.placeFold])
      el.style.display = rot ? "none" : "";
    if (!rot) {
      const r = this.doc.stockRect;
      const fills = r === null;
      this.stockFillsCheck.checked = fills;
      const ex = r ?? { x: 0, y: 0, width: this.doc.canvas.width, height: this.doc.canvas.height };
      const vals: [HTMLInputElement, number][] = [
        [this.stockWInput, ex.width],
        [this.stockHInput, ex.height],
        [this.stockXInput, ex.x],
        [this.stockYInput, ex.y],
      ];
      for (const [inp, v] of vals)
        if (document.activeElement !== inp) inp.value = formatLength(v, u);
      // Open the fold when the blank sits somewhere the app did not put it, so a
      // position the user chose is never hidden. New Project's own layout (blank
      // at the standard margin on the sheet derived from it) stays folded: that
      // is every new drawing. Never auto-closed: the user's own toggle stands.
      if (r && !isAutoLayout(this.doc, r)) this.placeFold.open = true;
      this.stockOverflowEl.style.display =
        r && stockOverflowsSheet(r, this.doc.canvas) ? "" : "none";
    }
    this.originXSelect.value = this.doc.origin.x;
    this.originYSelect.value = this.doc.origin.y;
    // A rotary cylinder is always surface-zeroed on its top (no bed) — lock the
    // Z-origin to "top" and disable the select so "Bed" can't be picked. The
    // export ignores a stray bed on a cylinder anyway (see resolveOrigin).
    const isRotary = this.doc.isRotary;
    this.originZSelect.disabled = isRotary;
    this.originZSelect.title = isRotary
      ? "Rotary jobs zero Z on the top of the cylinder surface."
      : "";
    this.originZSelect.value = isRotary ? "top" : this.doc.origin.z;
    const ep = this.doc.endPosition;
    this.endReturnCheck.checked = !!ep;
    this.endXInput.disabled = !ep;
    this.endYInput.disabled = !ep;
    if (document.activeElement !== this.endXInput)
      this.endXInput.value = formatLength(ep ? ep.x : 0, u);
    if (document.activeElement !== this.endYInput)
      this.endYInput.value = formatLength(ep ? ep.y : 0, u);
    // Tool-change park — mill only; on a tufting gun it is where the gun waits
    // while the yarn is changed.
    this.parkGroup.style.display = this.doc.isLaser ? "none" : "";
    // A tufting job's frame holds cloth: there is no thickness to cut through
    // and no Z zero to choose (the gun's Z positions are the machine's). The
    // vertical frame's Y runs bottom to top, so its origin reads that way.
    const tufting = this.doc.isTufting;
    this.stockThicknessField.style.display = tufting ? "none" : "";
    // A tufting frame has no joints at all.
    this.fitField.style.display = tufting ? "none" : "";
    // A beam's numbers are its laser recipes, and a gun has no feeds to set.
    this.materialField.style.display = tufting || this.doc.isLaser ? "none" : "";
    this.originZField.style.display = tufting ? "none" : "";
    this.relabelForMachine();
    const tp = this.doc.toolChangePosition;
    this.parkCheck.checked = !!tp;
    this.parkXInput.disabled = !tp;
    this.parkYInput.disabled = !tp;
    if (document.activeElement !== this.parkXInput)
      this.parkXInput.value = formatLength(tp ? tp.x : 0, u);
    if (document.activeElement !== this.parkYInput)
      this.parkYInput.value = formatLength(tp ? tp.y : 0, u);
    const md = this.doc.metadata ?? {};
    if (document.activeElement !== this.jobInput) this.jobInput.value = md.job ?? "";
    if (document.activeElement !== this.revisionInput) this.revisionInput.value = md.revision ?? "";
    if (document.activeElement !== this.notesInput) this.notesInput.value = md.notes ?? "";
    if (document.activeElement !== this.counterInput)
      this.counterInput.value = String(this.doc.counter);
    this.unitSelect.value = u;
  }
}
