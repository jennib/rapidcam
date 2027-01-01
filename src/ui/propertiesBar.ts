import { evalExpr } from "../core/expr";
import type { TextAlign } from "../core/fontManager";
import { listFonts } from "../core/fontManager";
import { regularPolygonPoints } from "../core/geom";
import { getImageEntry } from "../core/imageManager";
import { selectionBounds } from "../core/transform";
import { typedLength } from "../core/inchFormula";
import { formatLength } from "../core/units";
import {
  addFontFromUrl,
  type FontCatalogue,
  familyOfLoadedFont,
  loadCatalogue,
  variantName,
  variantUrl,
} from "../core/webFonts";
import { addedTo, pickAdded } from "../generators/addedShapes";
import { findGenerator } from "../generators/index";
import { onLocaleChange, t, tPlural } from "../i18n";
import { findBinding } from "../model/bindings";
import { enterBlockEdit, finishBlockEdit } from "../model/blockLibrary";
import {
  type Constraint,
  constraintEntityIds,
  lineRefEntityId,
  makeConstraint,
  type PointRef,
} from "../model/constraints";
import {
  type Dimension,
  dimensionAccepts,
  dimensionMeasure,
  dimensionSubjectKey,
  dimensionEditValue,
  type DimensionType,
  makeDimension,
} from "../model/dimensions";
import {
  builtinContext,
  type CADDocument,
  docGeo,
  type DocSnapshot,
  formulaNames,
  type GroupDef,
  ORIGIN_ENTITY_ID,
} from "../model/document";
import {
  ArcEntity,
  type BezierEntity,
  CircleEntity,
  CORNER_TYPES,
  type CornerType,
  type EllipseEntity,
  type Entity,
  type EntityId,
  type LineEntity,
  type PointEntity,
  type PolyBezierEntity,
  PolylineEntity,
  type RasterImageEntity,
  type RectEntity,
  TextEntity,
  toggleConstruction,
} from "../model/entities";
import { uniqueId } from "../model/ids";
import { cornerNode, smoothNode } from "../model/polyBezier";
import { scalarNames, type Variable, varMap, wcsCoordOffset } from "../model/variables";
import { type SolveResult, solveConverged } from "../solver/solver";
import {
  dimensionFrom,
  distanceFrom,
  dropFormula,
  formulaPoints,
  type InPart,
  inPart,
  PART_EDGES,
  type PartEdge,
  placeAttempts,
} from "../tools/placeInPart";
import type { PreviewShape } from "../view/overlay";
import { ContextMenu, type ContextMenuEntry } from "./contextMenu";
import { type NewDimVariable, parseDimAssignment } from "./dimAssignment";
import { formatDimensionFormula, formatDimensionValue, readDimension } from "./dimensionValue";
import { dimLabel } from "./dimensionLabels";
import { openGeneratorDialog } from "./generatorDialog";
import { featureGeneratorName } from "./generatorLabels";
import { openImageTraceDialog } from "./imageTraceDialog";
import { constraintLabel, cornerTypeLabel } from "./modelLabels";
import { isGroupFolded, setGroupFolded } from "./propertiesBar/groupFolds";
import { lengthCodec } from "./propertiesBar/lengthCodec";
import { TransformSections } from "./propertiesBar/sections/transform";
import { toast } from "./toast";
import { openWebFontDialog } from "./webFontDialog";

/**
 * Menu entries for the ƒx variable picker: a clickable row per variable (drives
 * the field by that variable via `onPick`), or a single disabled hint when the
 * document has none. Pure, so the picker's contents are unit-testable without DOM.
 */
export function varPickerEntries(
  variables: readonly Variable[],
  onPick: (name: string) => void,
): ContextMenuEntry[] {
  if (variables.length === 0) {
    return [{ label: t("properties.noVariables"), enabled: false, onClick: () => {} }];
  }
  const entries: ContextMenuEntry[] = [
    { label: t("properties.driveByVariable"), enabled: false, onClick: () => {} },
  ];
  for (const v of variables) {
    entries.push({ label: `${v.name} = ${v.value}`, onClick: () => onPick(v.name) });
  }
  return entries;
}

/**
 * Reached only if some `EntityType` has no geometry panel.
 *
 * The `never` parameter is the whole point: TypeScript checks the call site
 * against the types the switch did not consume, so a new entity type is a
 * compile error here instead of a section that silently fails to appear.
 */
function assertEveryEntityHasAPanel(_t: never): void {
  /* nothing to draw, and nothing worth throwing over */
}

/** The dropdown value standing for "these corners differ" — never a real type. */
const MIXED_CORNER_TYPE = "";

/** Whether a host’s solve callback handed back a verdict rather than nothing. */
function isSolveResult(v: unknown): v is SolveResult {
  return typeof v === "object" && v !== null && "converged" in v;
}

/** What stands in for "keep what was typed" while a sketch solves. Never saved. */
interface Hold {
  constraints?: Constraint[];
  dimensions?: Dimension[];
}

const EDGE_LABELS = {
  left: "properties.edgeLeft",
  right: "properties.edgeRight",
  bottom: "properties.edgeBottom",
  top: "properties.edgeTop",
} as const;

/** One way to make an edit: what it changes, what it holds, and when it counts. */
interface HeldAttempt {
  edit: () => void;
  hold?: () => Hold;
  reached?: () => boolean;
}

export class PropertiesBar {
  /** Font catalogue for the Style row — one fetch for the whole app, not per render. */
  private static catalogue: FontCatalogue | null = null;
  private static catalogueRequested = false;

  private content!: HTMLElement;
  private constructionBtn!: HTMLButtonElement;
  private titleEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private isCollapsed = false;
  /** Shared popup for the ƒx badge's "drive by a variable" picker. */
  private readonly fxMenu = new ContextMenu();

  /**
   * The TRANSFORM family, which owns its own fold/lock state across rebuilds.
   * Constructed once so that state survives the panel refreshing on every
   * document change.
   */
  private readonly transform: TransformSections;

  constructor(
    private host: HTMLElement,
    private doc: CADDocument,
    /** Takes an explicit snapshot when the pre-edit state is no longer the live one. */
    private pushHistory: (snap?: DocSnapshot) => void,
    /**
     * Solves the document. The host may hand back the verdict (the app does), which
     * is how a position edit tells a refusal from a result; one that returns
     * nothing is taken to have succeeded.
     */
    private solve: () => unknown,
    private onConstructionToggle: () => void,
    private commitDimValue: (
      dim: Dimension,
      v: number,
      expr?: string,
      newVariable?: NewDimVariable,
    ) => boolean,
    /** Ghost-preview sink for the feature Edit… dialog (App's generatorPreviewSink). */
    private onGeneratorPreview?: (shapes: PreviewShape[] | null) => void,
  ) {
    this.transform = new TransformSections({
      doc: this.doc,
      createSection: (id) => this.createSection(id),
      pushHistory: () => this.pushHistory(),
      solve: () => this.solve(),
    });
    this.build();
    this.relabel();
    onLocaleChange(() => this.relabel());
    this.doc.onChange(() => this.refresh());
    this.refresh();
  }

  private build(): void {
    this.host.innerHTML = "";

    const header = document.createElement("div");
    header.className = "props-header";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "props-title";
    this.titleEl.textContent = t("properties.title");
    header.appendChild(this.titleEl);

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.className = "props-toggle";
    this.toggleBtn.textContent = "›";
    this.toggleBtn.title = t("common.collapseExpand");
    this.toggleBtn.addEventListener("click", () => this.toggleCollapse());
    header.appendChild(this.toggleBtn);

    this.host.appendChild(header);

    this.content = document.createElement("div");
    this.content.className = "props-content";

    this.constructionBtn = document.createElement("button");
    this.constructionBtn.className = "btn props-construction-btn";
    this.constructionBtn.innerHTML = `<input type="checkbox" class="cm-checkbox" style="pointer-events: none;"> ${t("properties.constructionMode")}`;
    this.constructionBtn.title = t("properties.constructionModeTip");
    this.constructionBtn.addEventListener("click", () => this.onConstructionToggle());

    this.host.appendChild(this.content);
  }

  relabel(): void {
    if (this.titleEl) this.titleEl.textContent = t("properties.title");
    if (this.toggleBtn) this.toggleBtn.title = t("common.collapseExpand");
    if (this.constructionBtn) {
      this.constructionBtn.innerHTML = `<input type="checkbox" class="cm-checkbox" style="pointer-events: none;"> ${t("properties.constructionMode")}`;
      this.constructionBtn.title = t("properties.constructionModeTip");
    }
    this.refresh();
  }

  private toggleCollapse(): void {
    this.isCollapsed = !this.isCollapsed;
    if (this.isCollapsed) {
      this.host.classList.add("collapsed");
    } else {
      this.host.classList.remove("collapsed");
    }
    this.host.addEventListener(
      "transitionend",
      () => {
        window.dispatchEvent(new Event("resize"));
      },
      { once: true },
    );
  }

  private refresh(): void {
    this.content.innerHTML = "";
    const selected = this.doc.selected;
    // The "next shapes drawn are construction" MODE only means something when
    // nothing is selected — with a selection, construction is a property of
    // the selected entity/entities instead (shown in its own section below, or
    // toggled via the X hotkey / right-click for a multi-selection).
    if (selected.length === 0) {
      this.content.appendChild(this.constructionBtn);
      this.constructionBtn.classList.toggle("active", this.doc.isConstructionMode);
      const cb = this.constructionBtn.querySelector(".cm-checkbox") as HTMLInputElement | null;
      if (cb) cb.checked = this.doc.isConstructionMode;
    }

    const selDim = this.doc.selectedDimensionId
      ? (this.doc.dimensions.find((d) => d.id === this.doc.selectedDimensionId) ?? null)
      : null;
    const selCon = this.doc.selectedConstraintId
      ? (this.doc.constraints.find((c) => c.id === this.doc.selectedConstraintId) ?? null)
      : null;

    if (selected.length === 0 && !selDim && !selCon) {
      const empty = document.createElement("div");
      empty.className = "props-empty";
      empty.textContent = t("properties.empty");
      this.content.appendChild(empty);
      return;
    }

    // A dimension or constraint is selected (entities are cleared in that case).
    if (selDim) this.buildDimensionSection(selDim);
    if (selCon) this.buildConstraintSection(selCon);
    if (selected.length === 0) return;

    const bounds = selectionBounds(selected);
    if (!bounds) return;

    // Group / Create Group
    const selectedIds = new Set(selected.map((e) => e.id));
    const groupsInvolved = new Map<string, GroupDef>();
    let looseSelected = false;
    for (const e of selected) {
      const g = this.doc.groupOf(e.id);
      if (g) groupsInvolved.set(g.id, g);
      else looseSelected = true;
    }
    // A generated thing picked together with what was added to its parts is still
    // that one thing: its Edit… button must not go away because it has a hole in it.
    if (looseSelected || groupsInvolved.size > 1) {
      for (const group of groupsInvolved.values()) {
        if (!group.entityIds.every((id) => selectedIds.has(id))) continue;
        const its = new Set([...group.entityIds, ...addedTo(this.doc, group)]);
        if (its.size === group.entityIds.length || !selected.every((e) => its.has(e.id))) continue;
        groupsInvolved.clear();
        groupsInvolved.set(group.id, group);
        looseSelected = false;
        break;
      }
    }
    let summarySection: HTMLElement | null = null;
    if (groupsInvolved.size === 1 && !looseSelected) {
      // The whole selection lies inside ONE group (all of it, or some of it): that group's
      // name, Select All and Ungroup describe and act on exactly what is selected.
      const [group] = groupsInvolved.values();
      const fullySelected = group.entityIds.every((id) => selectedIds.has(id));
      this.buildGroupSection(group, fullySelected);
    } else if (groupsInvolved.size > 0) {
      // The selection reaches across groups, or takes a group's member along with loose shapes.
      // No single group describes it, and this used to show whichever group came first — its name,
      // its entity count, and an Ungroup that dissolved THAT group while the title implied the
      // selection. Say what the selection is instead, and offer neither button.
      summarySection = this.buildMixedSelectionSection(groupsInvolved.size);
    } else if (selected.length >= 2) {
      summarySection = this.buildCreateGroupSection();
    }

    // Entity-specific properties. Single selection gets the full panel; a
    // homogeneous multi-selection of TEXT gets the batch font/size/angle editor,
    // because restyling several labels together is the common case and doing it
    // one at a time is the friction that was reported.
    if (selected.length === 1) {
      this.buildEntityPropertiesSection(selected[0]);
    } else if (selected.length >= 2 && selected.every((e) => e instanceof TextEntity)) {
      this.buildMultiTextProperties(selected as TextEntity[]);
    }

    this.buildInPartSection();

    // Construction, for two or more. A single entity carries this row inside its
    // own geometry section above; a multi-selection has no such section (and the
    // TEXT batch editor is not the place for it), so it gets its own. Without
    // this the only way to mark several shapes as reference geometry was the X
    // hotkey, which the panel never mentions.
    if (selected.length >= 2) this.buildMultiConstructionSection(selected, summarySection);

    // Transform (collapsible) — its own module; see ui/propertiesBar/sections.
    this.transform.build(this.content, bounds, selected);
  }

  // ---------------------------------------------------------------------------
  // Entity-specific properties

  /**
   * The geometry section for the selected entity.
   *
   * Dispatched on `entity.type` rather than through a chain of `instanceof`, so
   * that the `default` below can be checked: TypeScript narrows the union to
   * `never` once every member is handled, and adding an entity type without a
   * panel becomes a COMPILE error. An instanceof chain cannot do that — it has
   * no way to subtract subclasses from a base-class type, so it just falls off
   * the end.
   *
   * Which is what it did. `point` had no branch, so selecting one showed the
   * Layer and Transform sections and no geometry at all — no coordinates, not
   * even the Construction toggle every other entity gets. Invisible for as long
   * as points were origin-only; reachable the moment DXF import started making
   * them (see the note on PointEntity in model/document.ts).
   */
  private buildEntityPropertiesSection(entity: Entity): void {
    switch (entity.type) {
      case "text":
        this.buildTextProperties(entity as TextEntity);
        break;
      case "circle":
        this.buildCircleProperties(entity as CircleEntity);
        break;
      case "ellipse":
        this.buildEllipseProperties(entity as EllipseEntity);
        break;
      case "polybezier":
        this.buildPolyBezierProperties(entity as PolyBezierEntity);
        break;
      case "arc":
        this.buildArcProperties(entity as ArcEntity);
        break;
      case "line":
        this.buildLineProperties(entity as LineEntity);
        break;
      case "point":
        this.buildPointProperties(entity as PointEntity);
        break;
      case "rectangle":
        this.buildRectProperties(entity as RectEntity);
        break;
      case "bezier":
        this.buildBezierProperties(entity as BezierEntity);
        break;
      case "polyline":
        this.buildPolylineProperties(entity as PolylineEntity);
        break;
      case "image":
        this.buildImageProperties(entity as RasterImageEntity);
        break;
      default:
        // Unreachable: the compile error is the guard. Deliberately does NOT
        // throw — a panel that cannot describe something should still show the
        // sections it can, rather than taking the app down mid-selection. (The
        // serializer's equivalent DOES throw, because writing the wrong bytes is
        // worse than stopping. Here it isn't.)
        assertEveryEntityHasAPanel(entity.type);
    }
  }

  /**
   * A free-standing point: its position, and nothing else.
   *
   * Deliberately just X and Y — that is what AutoCAD's Properties palette offers
   * for a POINT and what a Fusion sketch point exposes. The rows go through
   * `originCoordRow` like every other coordinate in this panel, so a point's
   * position takes a formula and shows the ƒx badge exactly as a line's
   * endpoints do; its DOF key is `p`.
   */
  private buildPointProperties(entity: PointEntity): void {
    const sec = this.createSection("point");
    this.originCoordRow(sec, "X", "x", entity.id, "p", entity.pos.x, (v) => {
      entity.pos = { x: v, y: entity.pos.y };
    });
    this.originCoordRow(sec, "Y", "y", entity.id, "p", entity.pos.y, (v) => {
      entity.pos = { x: entity.pos.x, y: v };
    });
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  private buildImageProperties(entity: RasterImageEntity): void {
    const sec = this.createSection("image");

    // Source pixels + effective DPI at the current physical width — the engrave
    // resolution is bounded by this, so it tells the user how fine they can go.
    const e = getImageEntry(entity.imageId);
    const info = document.createElement("div");
    info.className = "props-row";
    const span = document.createElement("span");
    span.style.cssText = "opacity:0.65;font-size:11px;";
    span.textContent = e
      ? `${e.width}×${e.height}px · ~${Math.round(e.width / (entity.widthMM / 25.4))} dpi`
      : t("properties.imageNotLoaded");
    info.appendChild(span);
    sec.appendChild(info);

    const traceRow = document.createElement("div");
    traceRow.className = "props-row";
    traceRow.style.marginTop = "4px";
    traceRow.style.marginBottom = "8px";
    const traceBtn = document.createElement("button");
    traceBtn.className = "btn";
    traceBtn.style.cssText =
      "width:100%; display:flex; align-items:center; justify-content:center; gap:6px; font-weight:500; font-size:12px; padding:5px 8px;";
    traceBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v16H4z"/><path d="M9 9h6v6H9z"/></svg> ${t("properties.traceOutline")}`;
    traceBtn.title = t("properties.traceOutlineTip");
    traceBtn.addEventListener("click", () => {
      openImageTraceDialog({ entity, doc: this.doc, pushHistory: this.pushHistory });
    });
    traceRow.appendChild(traceBtn);
    sec.appendChild(traceRow);

    // Width/Height/Angle are ordinary scalar DOFs driven through the shared
    // binding engine (a formula like "plateW/2" becomes a ScalarBinding on the
    // solver, same channel as circle radius). Aspect-lock is an edit-time
    // cross-link: editing one side writes a proportional value/formula to the
    // other (baked at the current ratio), so both re-evaluate together on a
    // variable change and the proportion holds — no solver ratio-constraint.
    const aspect = entity.heightMM !== 0 ? entity.widthMM / entity.heightMM : 1;
    // Set the paired scalar within the caller's edit: a formula → mirror binding,
    // a literal → clear the binding and set the value directly.
    const setPaired = (key: string, value: number, expr: string | undefined) => {
      const existing = findBinding(this.doc.bindings, entity.id, key);
      if (expr) {
        if (existing) existing.expr = expr;
        else
          this.doc.bindings.push({
            id: uniqueId("bind"),
            entityId: entity.id,
            scalarKey: key,
            expr,
          });
      } else {
        if (existing) this.doc.bindings = this.doc.bindings.filter((b) => b !== existing);
        entity.setScalar(key, value);
      }
    };
    this.bindingRow(
      sec,
      t("properties.width"),
      entity.id,
      "w",
      entity.widthMM,
      "mm",
      (v) => entity.setScalar("w", v),
      3,
      1,
      (v, expr) => {
        if (entity.aspectLocked)
          setPaired("h", v / aspect, expr ? `(${expr})/${aspect}` : undefined);
      },
    );
    this.bindingRow(
      sec,
      t("properties.height"),
      entity.id,
      "h",
      entity.heightMM,
      "mm",
      (v) => entity.setScalar("h", v),
      3,
      1,
      (v, expr) => {
        if (entity.aspectLocked)
          setPaired("w", v * aspect, expr ? `(${expr})*${aspect}` : undefined);
      },
    );

    const lockRow = document.createElement("div");
    lockRow.className = "props-row props-field";
    const lockLbl = document.createElement("span");
    lockLbl.textContent = t("properties.lockAspect");
    lockLbl.title = t("properties.lockAspectTip");
    const lockCb = document.createElement("input");
    lockCb.type = "checkbox";
    lockCb.checked = entity.aspectLocked;
    lockCb.addEventListener("change", () => {
      this.applyEdit(() => {
        entity.aspectLocked = lockCb.checked;
      });
    });
    lockRow.append(lockLbl, lockCb);
    sec.appendChild(lockRow);

    // What constraints/dimensions may change about the image. Both off (the
    // default) is a rigid body — a corner constraint just moves it. Resize turns
    // a driving dimension on the image into a calibration; rotate lets an edge be
    // levelled. They're separate because each freedom lets the solver satisfy the
    // OTHER's constraint the wrong way (tilt instead of scale; shrink instead of
    // turn), so granting only what the intent needs keeps the fit honest.
    const fitRow = document.createElement("div");
    fitRow.className = "props-row props-field";
    const fitLbl = document.createElement("span");
    fitLbl.textContent = t("properties.constraintsMay");
    fitLbl.title = t("properties.constraintsMayTip");
    const fitControls = document.createElement("span");
    fitControls.className = "props-wide";
    fitControls.style.cssText = "display:flex;gap:10px;align-items:center;";
    const freedom: [string, "constraintResize" | "constraintRotate"][] = [
      [t("properties.freedomResize"), "constraintResize"],
      [t("properties.freedomRotate"), "constraintRotate"],
    ];
    for (const [label, prop] of freedom) {
      const wrap = document.createElement("label");
      wrap.style.cssText = "display:flex;gap:4px;align-items:center;font-size:11px;";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = entity[prop];
      cb.addEventListener("change", () => {
        this.applyEdit(() => {
          entity[prop] = cb.checked;
        });
      });
      wrap.append(cb, document.createTextNode(label));
      fitControls.appendChild(wrap);
    }
    fitRow.append(fitLbl, fitControls);
    sec.appendChild(fitRow);

    this.originCoordRow(sec, "X", "x", entity.id, "pos", entity.position.x, (v) => {
      entity.position = { x: v, y: entity.position.y };
    });
    this.originCoordRow(sec, "Y", "y", entity.id, "pos", entity.position.y, (v) => {
      entity.position = { x: entity.position.x, y: v };
    });

    // Angle — degrees (stored as radians); the engrave/relief sweeps along the
    // image's rotated rows, so this is honoured in the toolpath. The π/180 scale
    // lets the formula read in degrees while the "angle" DOF stays radians.
    this.bindingRow(
      sec,
      t("properties.angle"),
      entity.id,
      "angle",
      entity.angle,
      "°",
      (v) => entity.setScalar("angle", (v * Math.PI) / 180),
      1,
      Math.PI / 180,
    );

    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  // ---------------------------------------------------------------------------
  // Dimension / constraint properties

  private buildDimensionSection(dim: Dimension): void {
    const sec = this.createSection("dimensionOf", t("properties.dimensionOf", { type: dimLabel(dim.type) }));
    const isAngle = dim.type === "angle";

    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t("properties.value");
    const inp = document.createElement("input");
    inp.type = "text";
    inp.style.flex = "1";
    const vars = () => varMap(this.doc.variables, builtinContext(this.doc));
    const scalars = () => scalarNames(this.doc.variables);
    inp.value =
      !isAngle && dim.expr
        ? formatDimensionFormula(dim.type, dim.expr, this.doc.displayUnit, vars(), scalars())
        : formatDimensionValue(dim.type, dimensionEditValue(dim, docGeo(this.doc)), this.doc.displayUnit);
    // Flag a driving dimension whose formula no longer evaluates (a deleted variable) —
    // it silently keeps its last value otherwise, which would post a wrong toolpath.
    const broken =
      !!dim.expr &&
      evalExpr(dim.expr, varMap(this.doc.variables, builtinContext(this.doc))) === null;
    if (broken) inp.style.borderColor = "var(--danger, #e05555)";
    inp.dataset.dimValue = "";
    // Why a `name=value` was refused. A flash alone cannot say the name is taken.
    const errEl = document.createElement("div");
    errEl.dataset.dimValueError = "";
    errEl.setAttribute("role", "alert");
    errEl.style.cssText = "color:var(--danger, #e05555);font-size:11px;margin-top:2px;";
    inp.addEventListener("input", () => {
      errEl.textContent = "";
    });
    inp.addEventListener("change", () => {
      const raw = inp.value.trim();
      const refuse = (reason: string) => {
        errEl.textContent = reason;
        this.flashInput(inp);
      };
      if (isAngle && raw.includes("=")) {
        refuse(t("appMsgs.dimVarAngle"));
        return;
      }
      const assignment = isAngle
        ? null
        : parseDimAssignment(raw, this.doc.displayUnit, vars(), dim.type, scalars());
      if (assignment) {
        if (!assignment.ok) {
          refuse(assignment.error);
          return;
        }
        const { name, expr, value, kind } = assignment;
        const variable = { name, expr, ...(kind ? { kind } : {}) };
        if (!this.commitDimValue(dim, value, name, variable)) this.flashInput(inp);
        return;
      }
      const read = readDimension(dim.type, raw, this.doc.displayUnit, vars(), scalars());
      if (read.value === null || !dimensionAccepts(dim.type, read.value)) {
        this.flashInput(inp);
        return;
      }
      const expr = read.formula ? read.text : undefined;
      if (!this.commitDimValue(dim, read.value, expr)) this.flashInput(inp);
    });
    row.appendChild(lbl);
    row.appendChild(inp);
    // Angle dimensions take no formula, so they get no name suggestions either.
    if (!isAngle) this.attachVarAutocomplete(inp, row);
    // Angle dimensions don't support formulas at all (see the isAngle branches
    // above) — no picker to offer there. Every other type already can via
    // dim.expr; it just had no way to find a variable's name short of typing it
    // blind, unlike every scalar/binding field's ƒx badge.
    if (!isAngle) {
      row.appendChild(
        this.fxBadge({
          input: inp,
          bound: !!dim.expr && !broken,
          broken,
          boundExpr: dim.expr,
          onUnbind: () => {
            if (!this.commitDimValue(dim, dim.value, undefined)) this.flashInput(inp);
          },
        }),
      );
    }
    sec.appendChild(row);
    sec.appendChild(errEl);

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:4px;margin-top:4px;";

    const drivingBtn = document.createElement("button");
    drivingBtn.className = dim.driving ? "btn active" : "btn";
    drivingBtn.style.flex = "1";
    drivingBtn.textContent = dim.driving ? t("properties.driving") : t("properties.reference");
    drivingBtn.title = t("properties.drivingTip");
    drivingBtn.addEventListener("click", () => {
      if (!dim.driving) {
        // Use the same rollback path as a typed value if the solve refuses it.
        const value = dimensionEditValue(dim, docGeo(this.doc));
        if (!dimensionAccepts(dim.type, value) || !this.commitDimValue(dim, value, dim.expr)) {
          this.flashInput(inp);
        }
        return;
      }
      this.applyEdit(() => {
        dim.driving = false;
      });
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn";
    delBtn.textContent = t("common.delete");
    delBtn.addEventListener("click", () => {
      this.pushHistory();
      this.doc.removeDimension(dim.id);
      this.solve();
    });

    btnRow.append(drivingBtn, delBtn);

    if (dim.textOffset) {
      const resetPosBtn = document.createElement("button");
      resetPosBtn.className = "btn";
      resetPosBtn.textContent = t("properties.resetText");
      resetPosBtn.title = t("properties.resetTextTip");
      resetPosBtn.addEventListener("click", () => {
        this.pushHistory();
        delete dim.textOffset;
        this.doc.emitChange();
      });
      btnRow.appendChild(resetPosBtn);
    }

    sec.appendChild(btnRow);
    this.content.appendChild(sec);
  }

  private buildConstraintSection(con: Constraint): void {
    const sec = this.createSection("constraint");

    const typeRow = document.createElement("div");
    typeRow.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t("properties.type");
    const val = document.createElement("input");
    val.type = "text";
    val.disabled = true;
    val.style.flex = "1";
    val.value = constraintLabel(con.type);
    typeRow.append(lbl, val);
    sec.appendChild(typeRow);

    // The angle constraint carries an editable target (radians in params[0]).
    if (con.type === "angle" && con.params && con.params.length > 0) {
      this.numRow(
        sec,
        t("properties.angle"),
        (con.params[0] * 180) / Math.PI,
        "°",
        (v) => {
          this.applyEdit(() => {
            con.params![0] = (v * Math.PI) / 180;
          });
        },
        1,
      );
    }

    const delBtn = document.createElement("button");
    delBtn.className = "btn";
    delBtn.style.cssText = "width:100%;margin-top:4px;";
    delBtn.textContent = t("common.delete");
    delBtn.addEventListener("click", () => {
      this.pushHistory();
      this.doc.removeConstraint(con.id);
      this.solve();
    });
    sec.appendChild(delBtn);
    this.content.appendChild(sec);
  }

  // ---------------------------------------------------------------------------
  // Small editable-field helpers

  /** Push history, mutate geometry, re-solve, and refresh. */
  private applyEdit(mutate: () => void): void {
    this.pushHistory();
    mutate();
    this.solve();
    this.doc.emitChange();
  }

  /** Which layer these are on; picking another moves them. */
  private layerRow(sec: HTMLElement, selected: Entity[]): void {
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t("properties.layer");

    let commonLayer = selected[0].layerId;
    for (const e of selected) {
      if (e.layerId !== commonLayer) {
        commonLayer = "mixed";
        break;
      }
    }

    const sel = document.createElement("select");
    sel.className = "dim";

    if (commonLayer === "mixed") {
      const opt = document.createElement("option");
      opt.value = "mixed";
      opt.textContent = t("properties.mixedLayers");
      opt.disabled = true;
      opt.selected = true;
      sel.appendChild(opt);
    }

    for (const layer of this.doc.layers) {
      const opt = document.createElement("option");
      opt.value = layer.id;
      opt.textContent = layer.name;
      if (layer.id === commonLayer) opt.selected = true;
      sel.appendChild(opt);
    }

    sel.addEventListener("change", () => {
      if (sel.value === "mixed") return;
      this.pushHistory();
      this.doc.moveEntitiesToLayer(selected, sel.value);
    });

    row.append(lbl, sel);
    sec.appendChild(row);
  }

  /** What every shape has, whatever it is. One group of each selection ends with these. */
  private sharedRows(sec: HTMLElement, entities: Entity[]): void {
    this.layerRow(sec, entities);
    this.constructionRow(sec, entities);
  }

  /** "Construction" checkbox — a property of THESE entities (reference geometry
   *  shown for snapping/layout but excluded from toolpaths and export). Never
   *  touches doc.isConstructionMode: that's the separate mode governing what
   *  NEW shapes are drawn as, not what an already-drawn one currently is.
   *
   *  Takes a list rather than one entity because a multi-selection needs the
   *  same row and used to have no row at all — X was the only way to mark
   *  several shapes, and nothing on screen said so. A mixed list shows the box
   *  indeterminate, the same "these differ" signal the Layer row gives with its
   *  disabled "Mixed Layers" option, and the flip itself is
   *  {@link toggleConstruction} so this row and the X hotkey cannot disagree
   *  about when a press clears rather than sets. */
  private constructionRow(sec: HTMLElement, entities: Entity[]): void {
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t("properties.construction");
    lbl.title = t("properties.constructionTip");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    const marked = entities.filter((e) => e.isConstruction).length;
    cb.checked = marked === entities.length;
    cb.indeterminate = marked > 0 && marked < entities.length;
    if (cb.indeterminate) {
      cb.title = t("properties.constructionMixedTip", { marked, total: entities.length });
    }
    // The browser has already flipped `cb.checked` by the time this fires, and
    // for a mixed selection that lands on "checked" — which is what we want, but
    // it is the toggle rule that decides, not the box.
    cb.addEventListener("change", () => {
      this.pushHistory();
      toggleConstruction(entities);
      this.doc.emitChange();
    });
    row.append(lbl, cb);
    sec.appendChild(row);
  }

  /**
   * A "Label [input] unit" row whose input commits a parsed number on change.
   *
   * `placeholder` shows greyed text in an EMPTY field instead of a value — for
   * a row whose subject has several different values (a multi-corner radius),
   * where displaying any one of them would misreport the other.
   */
  private numRow(
    parent: HTMLElement,
    label: string,
    value: number,
    unit: string | null,
    onCommit: (v: number) => void,
    decimals?: number,
    placeholder?: string,
  ): void {
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    // A row declared in "mm" is a length; other units (counts, °) pass through.
    const len = lengthCodec(this.doc.displayUnit, unit, decimals);
    const fmt = (v: number) =>
      placeholder ? "" : len.isLength ? len.show(v) : v.toFixed(decimals ?? 3);
    const inp = document.createElement("input");
    inp.type = "text";
    inp.style.flex = "1";
    if (placeholder) inp.placeholder = placeholder;
    inp.value = fmt(value);
    inp.addEventListener("change", () => {
      const v = len.isLength ? len.read(inp.value) : parseFloat(inp.value);
      if (v === null || Number.isNaN(v)) {
        inp.value = fmt(value);
        return;
      }
      onCommit(v);
    });
    row.append(lbl, inp);
    const unitLabel = len.label;
    if (unitLabel) {
      const u = document.createElement("span");
      u.className = "props-unit";
      u.textContent = unitLabel;
      row.appendChild(u);
    }
    parent.appendChild(row);
  }

  /**
   * The `ƒx` affordance for a parametric field. Unlike the old badge it is
   * ALWAYS visible — dimmed when the field holds a plain number — so a first-time
   * user can SEE that the field accepts a formula. (Audit #3: the badge used to
   * appear only AFTER you already knew to type a variable name, so the whole
   * feature was invisible.) States:
   *   - literal (unbound): dim `ƒx`; click opens the variable picker.
   *   - bound: accent `ƒx`; click unbinds (`onUnbind`).
   *   - broken: a danger `broken` badge; click unbinds.
   */
  /**
   * Native type-ahead for variable names on a field that accepts a formula.
   *
   * The ƒx badge next to these fields is a *click-to-pick* popup; it does
   * nothing for someone who has started typing. The on-canvas dimension editor
   * has offered a `<datalist>` since it was written (see ui/dimEditor.ts), so
   * typing `wid` there suggests `width` while the identical field in this panel
   * suggested nothing — reported as "Rectangle H and W in properties does not
   * have auto complete for variable".
   *
   * Same name set as the dimension editor, `varMap` — which includes the
   * implicit `stock` (stock thickness) alongside the document's own variables,
   * so the two surfaces cannot disagree about what is in scope.
   *
   * The datalist is parented to the ROW, so the panel's next rebuild disposes of
   * it along with everything else; there is no separate cleanup to forget.
   */
  private attachVarAutocomplete(input: HTMLInputElement, row: HTMLElement): void {
    const names = [...varMap(this.doc.variables, builtinContext(this.doc)).keys()];
    if (names.length === 0) return;
    const dl = document.createElement("datalist");
    dl.id = `_pv-${Math.random().toString(36).slice(2)}`;
    for (const name of names) {
      const opt = document.createElement("option");
      opt.value = name;
      dl.appendChild(opt);
    }
    row.appendChild(dl);
    input.setAttribute("list", dl.id);
  }

  private fxBadge(opts: {
    input: HTMLInputElement;
    bound: boolean;
    broken: boolean;
    boundExpr?: string;
    onUnbind: () => void;
  }): HTMLSpanElement {
    const { input, bound, broken } = opts;
    const active = bound || broken;
    const badge = document.createElement("span");
    badge.className = "props-fx";
    badge.textContent = broken ? "broken" : "ƒx";
    const color = broken
      ? "var(--danger,#e05555)"
      : bound
        ? "var(--accent,#5b9)"
        : "var(--text-dim,#8b909c)";
    badge.style.cssText = `cursor:pointer;font-style:italic;padding:0 4px;color:${color};opacity:${active ? 0.95 : 0.5};`;
    badge.title = broken
      ? t("properties.brokenFormula", { expr: opts.boundExpr ?? "" })
      : bound
        ? t("properties.drivenByFormula", { expr: opts.boundExpr ?? "" })
        : t("properties.driveHint");
    badge.addEventListener("click", (e) => {
      if (input.disabled) return;
      if (active) opts.onUnbind();
      else this.openVarPicker(e, input);
    });
    return badge;
  }

  /**
   * Popup anchored at the ƒx badge that lists the document's variables; clicking
   * one drives the field by it (fills the input and commits the same change a
   * user would by typing the name). With no variables, a single hint points at
   * the Variables panel — so the path from "I want this parametric" to a working
   * formula is always visible.
   */
  private openVarPicker(e: MouseEvent, input: HTMLInputElement): void {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const entries = varPickerEntries(this.doc.variables, (name) => {
      input.value = name;
      input.dispatchEvent(new Event("change"));
    });
    this.fxMenu.show(rect.left, rect.bottom + 2, entries);
  }

  /**
   * A scalar property row backed by the parametric engine. Enter a **formula**
   * referencing variables (e.g. `plateW/2`) and it creates/updates a headless
   * `ScalarBinding` on `(entityId, scalarKey)`, so the SOLVER drives the value
   * (unified with dimensions/constraints — no second channel). A plain number
   * clears the binding and applies a literal. An engine-driven field shows an
   * `ƒx` badge (hover = the formula, click = unbind back to a literal).
   */
  private bindingRow(
    parent: HTMLElement,
    label: string,
    entityId: string,
    scalarKey: string,
    currentValue: number,
    unit: string | null,
    applyLiteral: (v: number) => void,
    decimals?: number,
    scale = 1,
    // Fires inside the same edit after a literal or formula commits, with the
    // committed value and raw expr (undefined for a literal). Images use it to
    // propagate an aspect-locked edit to the paired dimension.
    onAfterCommit?: (value: number, expr: string | undefined) => void,
    // Greyed text for an EMPTY field, when the scalar has no single current
    // value to show (a rectangle whose four corner radii differ). Ignored once a
    // binding exists — a formula is one value by construction.
    placeholder?: string,
  ): void {
    const owner = this.doc.entities.find((e) => e.id === entityId);
    const binding = findBinding(this.doc.bindings, entityId, scalarKey);
    // A field declared in "mm" is a length: show and read its literal in the
    // document's unit (formulas over variables always evaluate in internal mm).
    const len = lengthCodec(this.doc.displayUnit, unit, decimals);
    const fmtLit = (v: number) =>
      len.isLength ? len.show(v / scale) : (v / scale).toFixed(decimals ?? 3);
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.style.flex = "1";
    inp.disabled = !!owner && !this.doc.isMovable(owner);
    if (placeholder && !binding) inp.placeholder = placeholder;
    const names = () => formulaNames(this.doc);
    inp.value = binding
      ? len.showFormula(binding.expr, names())
      : placeholder
        ? ""
        : fmtLit(currentValue);
    inp.title = t("properties.formulaInputTip");
    this.attachVarAutocomplete(inp, row);
    // A binding whose formula no longer evaluates (e.g. a referenced variable was
    // deleted) is flagged red — the value silently held its last number otherwise.
    const broken =
      !!binding &&
      evalExpr(binding.expr, varMap(this.doc.variables, builtinContext(this.doc))) === null;
    if (broken) inp.style.borderColor = "var(--danger, #e05555)";
    const reset = () => {
      const b = findBinding(this.doc.bindings, entityId, scalarKey);
      inp.value = b
        ? len.showFormula(b.expr, names())
        : placeholder
          ? ""
          : fmtLit(currentValue);
    };

    const badge = this.fxBadge({
      input: inp,
      bound: !!binding && !broken,
      broken,
      boundExpr: binding?.expr,
      onUnbind: () => {
        const b = findBinding(this.doc.bindings, entityId, scalarKey);
        if (b)
          this.applyEdit(() => {
            this.doc.bindings = this.doc.bindings.filter((x) => x !== b);
          });
      },
    });

    inp.addEventListener("change", () => {
      if (inp.disabled) return;
      const raw = inp.value.trim();
      const existing = findBinding(this.doc.bindings, entityId, scalarKey);
      if (raw === "") {
        reset();
        return;
      }
      // Literal vs formula. For a length field parseLength also accepts inch
      // fractions/suffixes ("1/2", "0.5in") and converts to internal mm; a plain
      // number is read in the document's unit. Anything else is a formula, stored
      // with its inches written in where a plain number in it was one.
      const lit = len.isLength ? len.read(raw) : /^-?\d*\.?\d+$/.test(raw) ? parseFloat(raw) : null;
      if (lit !== null) {
        // literal → clear binding + set value
        const edit = () => {
          if (existing) this.doc.bindings = this.doc.bindings.filter((x) => x !== existing);
          applyLiteral(lit);
          onAfterCommit?.(lit, undefined);
        };
        if (scalarKey !== "r" || !this.isTied(entityId)) {
          this.applyEdit(edit);
          return;
        }
        const held = this.applyHeldEdit(
          [{ edit, hold: () => this.holdRadius(entityId) }],
          "sizeConflicts",
        );
        if (!held) {
          reset();
          this.flashInput(inp);
        }
        return;
      }
      const formula = len.readFormula(raw, names());
      const ev = evalExpr(formula, names().vars);
      if (ev === null) {
        this.flashInput(inp);
        reset();
        return;
      }
      this.applyEdit(() => {
        // formula → create/update the binding
        if (existing) existing.expr = formula;
        else
          this.doc.bindings.push({
            id: uniqueId("bind"),
            entityId,
            scalarKey,
            expr: formula,
            ...(scale !== 1 ? { scale } : {}),
          });
        onAfterCommit?.(ev, formula);
      });
    });

    row.append(lbl, inp, badge);
    const unitLabel = len.label;
    if (unitLabel) {
      const u = document.createElement("span");
      u.className = "props-unit";
      u.textContent = unitLabel;
      row.appendChild(u);
    }
    parent.appendChild(row);
  }

  /**
   * Like {@link bindingRow} but for a *measurement* property (line length, rect
   * W/H) that has no scalar DOF — the formula parks in a **hidden driving
   * dimension** of `dimType` between `points`. Reuses the whole dimension engine
   * (solver residual, prune, rename) — it just isn't drawn. A plain number clears
   * the hidden dim and calls `applyLiteral` (the entity's own resize).
   */
  private hiddenDimRow(
    parent: HTMLElement,
    label: string,
    dimType: DimensionType,
    points: PointRef[],
    currentValue: number,
    unit: string | null,
    applyLiteral: (v: number) => void,
    decimals?: number,
    /**
     * True when the field is a POSITION rather than a size. Sizes (W/H, radius,
     * length) are rejected at <= 0 because there is no such shape; a coordinate
     * has no such rule — x = 0 is the origin and x = -10 is to the left of it —
     * and applying the size rule to coordinates silently reverted them.
     */
    allowNonPositive = false,
    /**
     * `entities` switches the row to an ENTITY-referenced dimension (an angle to
     * the X axis names one line, not a pair of points); `scale` converts the
     * displayed unit to the stored one, so an angle can read in degrees while
     * `Dimension.value` stays radians.
     */
    opts: {
      entities?: EntityId[];
      scale?: number;
      offset?: number;
      /**
       * The point this row positions. A typed literal is then applied by
       * {@link applyHeldPointEdit}: the point goes where it was told and the rest
       * of the sketch follows, instead of the solver splitting the difference.
       */
      holdPoint?: PointRef;
    } = {},
  ): void {
    const byEntities = opts.entities;
    const scale = opts.scale ?? 1;
    // `offset` is to frames what `scale` is to units: the field reads and writes
    // `stored - offset`, so a coordinate row can show the WCS number while
    // `Dimension.value` stays the world distance from the sketch datum. Zero for
    // every size row, which has no frame to speak of.
    const offset = opts.offset ?? 0;
    const ownerId =
      byEntities?.[0] ?? points.find((p) => p.entityId !== ORIGIN_ENTITY_ID)?.entityId;
    const owner = this.doc.entities.find((e) => e.id === ownerId);
    // Only this field's owner needs rectangle-side normalization. Use the
    // same identity as dimension placement, keeping the original witnesses.
    const geo = (id: string) => (id === ownerId ? owner : undefined);
    const subject = dimensionSubjectKey({ type: dimType, entities: byEntities, points }, geo);
    const findDim = () =>
      this.doc.dimensions.find((d) => d.driving && dimensionSubjectKey(d, geo) === subject);
    const dim = findDim();

    // A field declared in "mm" is a length: show/read its literal in the
    // document's unit (formulas over variables always evaluate in internal mm).
    const len = lengthCodec(this.doc.displayUnit, unit, decimals);
    const fmtLit = (stored: number) =>
      len.isLength ? len.show(stored - offset) : (stored - offset).toFixed(decimals ?? 3);
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    const inp = document.createElement("input");
    inp.type = "text";
    inp.style.flex = "1";
    inp.disabled = !!owner && !this.doc.isMovable(owner);
    const names = () => formulaNames(this.doc);
    const showExpr = (expr: string | undefined) =>
      expr === undefined ? fmtLit(currentValue) : len.showFormula(expr, names());
    inp.value = showExpr(dim?.expr);
    inp.title = t("properties.formulaInputTip");
    this.attachVarAutocomplete(inp, row);
    const broken =
      !!dim?.expr &&
      evalExpr(dim.expr, varMap(this.doc.variables, builtinContext(this.doc))) === null;
    if (broken) inp.style.borderColor = "var(--danger, #e05555)";
    const reset = () => {
      inp.value = showExpr(findDim()?.expr);
    };

    // Only a formula-driven dim is "bound"; a plain-literal driving dimension has no formula.
    const badge = this.fxBadge({
      input: inp,
      bound: !!dim?.expr && !broken,
      broken,
      boundExpr: dim?.expr,
      onUnbind: () => {
        const d = findDim();
        if (!d) return;
        // Clearing our own hidden dim removes it; a user's visible dim is kept
        // (its formula is dropped, becoming a plain-value dimension) — don't delete it.
        this.applyEdit(() => {
          if (d.hidden) this.doc.dimensions = this.doc.dimensions.filter((x) => x !== d);
          else d.expr = undefined;
        });
      },
    });

    inp.addEventListener("change", () => {
      if (inp.disabled) return;
      const raw = inp.value.trim();
      const existing = findDim();
      if (raw === "") {
        reset();
        return;
      }
      // Literal (length → document's unit, incl. inch fractions/suffixes) vs a
      // formula (stored with its units written in, see core/inchFormula.ts).
      const lit = len.isLength ? len.read(raw) : /^-?\d*\.?\d+$/.test(raw) ? parseFloat(raw) : null;
      if (lit !== null) {
        // `lit` is in the DISPLAY unit and frame; dimensions store internal
        // (mm, radians) in the world frame.
        const v = lit * scale + offset;
        // Judged on what the user TYPED, not on what gets stored. This changes
        // nothing today — verified by mutation: every row carrying an `offset`
        // is a coordinate, and coordinates set `allowNonPositive`, so the two
        // expressions cannot disagree. It is written this way because the day an
        // offset row is NOT a coordinate, checking the stored value would reject
        // a legal entry (or accept a nonsense one) for a reason nothing on
        // screen explains.
        if (!allowNonPositive && lit * scale <= 0) {
          reset();
          return;
        }
        const commitLiteral = () => {
          if (existing?.hidden) {
            // our hidden dim → drop it and resize freely
            this.doc.dimensions = this.doc.dimensions.filter((x) => x !== existing);
            applyLiteral(v);
          } else if (existing) {
            // a visible dim already drives it → set its value
            existing.expr = undefined;
            existing.value = v;
          } else {
            // undriven → resize the geometry directly
            applyLiteral(v);
          }
        };
        // A visible dimension already says where the point goes, and its own
        // solve moves the geometry; only a bare coordinate needs the point held.
        const free = !existing || existing.hidden;
        const id = byEntities?.[0] ?? points[0]?.entityId;
        let held = true;
        if (free && opts.holdPoint) held = this.applyHeldPointEdit(opts.holdPoint, commitLiteral);
        else if (free && id && this.isTied(id)) {
          const size = makeDimension(dimType, {
            ...(byEntities ? { entities: byEntities } : { points }),
            value: v,
            offset: 0,
            driving: true,
            hidden: true,
          });
          // The solver takes the shape to the size from where it was, as it would
          // for a dimension.
          const asDimension: HeldAttempt = {
            edit: () => {
              this.doc.dimensions = this.doc.dimensions.filter((x) => x.id !== existing?.id);
            },
            hold: () => ({ dimensions: [size] }),
          };
          held = this.applyHeldEdit(
            // An angle is always left to it: it turns the line with all that is tied
            // to its direction (solver/turnFirst.ts), where a literal turns the line
            // alone. A size is first tried as on a loose shape, wherever the rest of
            // the sketch lets it stand.
            dimType === "angle-x"
              ? [asDimension]
              : [{ edit: commitLiteral, reached: () => this.measures(size, v) }, asDimension],
            "sizeConflicts",
          );
        } else this.applyEdit(commitLiteral);
        if (!held) {
          reset();
          this.flashInput(inp);
        }
        return;
      }
      const formula = len.readFormula(raw, names());
      if (evalExpr(formula, names().vars) === null) {
        this.flashInput(inp);
        reset();
        return;
      }
      this.applyEdit(() => {
        // formula → drive the existing dim, or a new hidden one
        if (existing) existing.expr = formula;
        else
          this.doc.dimensions.push(
            makeDimension(dimType, {
              ...(byEntities ? { entities: byEntities } : { points }),
              value: currentValue,
              offset: 0,
              driving: true,
              expr: formula,
              hidden: true,
            }),
          );
      });
    });

    row.append(lbl, inp, badge);
    const unitLabel = len.label;
    if (unitLabel) {
      const u = document.createElement("span");
      u.className = "props-unit";
      u.textContent = unitLabel;
      row.appendChild(u);
    }
    parent.appendChild(row);
  }

  /**
   * A single POSITION coordinate (Cx, Ax, image X, ...), formula-drivable via
   * {@link hiddenDimRow} — a horizontal/vertical hidden dimension from the WCS
   * origin (always world (0,0); see ORIGIN_ENTITY_ID) to this entity's own
   * point. Reuses the exact mechanism Length/W/H already use for the same
   * reason: a point's X/Y isn't a scalar DOF the ScalarBinding channel can
   * drive, but "distance from a fixed point" is exactly what a hidden
   * horizontal/vertical dimension already models.
   *
   * Because that dimension type measures |Δ|, a formula can't express a
   * negative coordinate this way — the same limitation any horizontal/
   * vertical dimension has, not something new here.
   */
  private originCoordRow(
    parent: HTMLElement,
    label: string,
    axis: "x" | "y",
    entityId: string,
    pointKey: string,
    currentValue: number,
    applyLiteral: (v: number) => void,
  ): void {
    this.hiddenDimRow(
      parent,
      label,
      axis === "x" ? "horizontal" : "vertical",
      [
        { entityId: ORIGIN_ENTITY_ID, key: "p" },
        { entityId, key: pointKey },
      ],
      currentValue,
      "mm",
      applyLiteral,
      // No explicit precision: a coordinate is a length, so it takes the
      // document's convention like every other length. This wrapper feeds 16 of
      // the panel's length rows and used to hardcode 3 here, which is how
      // `Cx = 25.400` came to sit above `X = 12.70`.
      undefined,
      true, // a coordinate: 0 and negatives are ordinary positions
      // Read and written in WCS — the zero the posted program uses and the one
      // the axis glyph is drawn at. It used to show the raw world coordinate, so
      // a hole dead on the origin marker read "Cx 110.00" beside a status bar
      // saying "X 0.00". See wcsCoordAxis for why the stored value stays world.
      {
        offset: wcsCoordOffset(axis, builtinContext(this.doc)),
        holdPoint: { entityId, key: pointKey },
      },
    );
  }

  /**
   * Set where one point is and make everything attached to it follow.
   *
   * A plain "mutate, then solve" is not enough for a position, and it fails
   * quietly. The solver anchors every variable where it was when the solve
   * starts — the edited point included, now at its NEW spot — so a point joined
   * to a rigid sketch is dragged back toward the rest of it, and the answer is
   * the compromise: typing Ax = 50 into a Reuleaux triangle moved it 7% of the
   * way. Nothing said so; the field just showed a number the geometry did not
   * have.
   *
   * So the typed spot is pinned with a real, hard `fixedPoint` for the length of
   * the solve. Everything else gives way around it (a floating sketch simply
   * translates), and a position the constraints cannot allow — the point is
   * locked, or the sketch would tear — fails the solve outright, which is
   * reported and rolled back like a dimension that cannot be reached rather than
   * left as a half-applied move. The pin is removed again before the edit is
   * committed, so the document keeps exactly the constraints it had.
   *
   * Returns false when the position was refused and the document is unchanged.
   */
  private applyHeldPointEdit(ref: PointRef, mutate: () => void): boolean {
    return this.applyHeldEdit(
      [{ edit: mutate, hold: () => this.holdPoint(ref) }],
      "positionConflicts",
    );
  }

  /** Where `ref` is now, as a hold. */
  private holdPoint(ref: PointRef): Hold {
    let at: { x: number; y: number } | null = null;
    try {
      at = this.doc.entities.find((e) => e.id === ref.entityId)?.getPoint(ref.key) ?? null;
    } catch {
      // A stale key reads nothing; there is no point to hold, so edit it plainly.
    }
    return at
      ? { constraints: [makeConstraint("fixedPoint", { points: [ref], params: [at.x, at.y] })] }
      : {};
  }

  /** The radius a circle or arc has now, as a hold. */
  private holdRadius(entityId: EntityId): Hold {
    const e = this.doc.entities.find((x) => x.id === entityId);
    if (!(e instanceof CircleEntity || e instanceof ArcEntity)) return {};
    return {
      dimensions: [
        makeDimension("radius", { entities: [entityId], value: e.radius, offset: 0, driving: true }),
      ],
    };
  }

  /**
   * Whether a constraint or a driving dimension has a say in this shape. Not
   * inside a rigid block: the solver drops what is internal to one, a hold too.
   */
  private isTied(id: EntityId): boolean {
    if (this.doc.groups.some((g) => g.rigid && g.entityIds.includes(id))) return false;
    return (
      this.doc.constraints.some((c) => constraintEntityIds(c).includes(id)) ||
      this.doc.dimensions.some(
        (d) =>
          d.driving &&
          (d.entities.map(lineRefEntityId).includes(id) || d.points.some((p) => p.entityId === id)),
      )
    );
  }

  /** Whether `dim` reads `value` off the sketch as it stands. */
  private measures(dim: Dimension, value: number): boolean {
    const now = dimensionMeasure(dim, docGeo(this.doc));
    return now !== null && Math.abs(now - value) < 1e-3;
  }

  /**
   * Make an edit and hold what was typed for the length of the solve, as
   * {@link applyHeldPointEdit} says and for its reason: a slot's side typed to 40
   * came out 47.4, halfway back to the caps it is joined to.
   *
   * `attempts` are tried in order, each on the document as it was; the first that
   * solves, and gets where it was going, is kept. When none does, nothing changes
   * and `refused` says so.
   */
  private applyHeldEdit(
    attempts: HeldAttempt[],
    refused: "positionConflicts" | "sizeConflicts" | "placeConflicts",
  ): boolean {
    const before = this.doc.snapshot();
    const fits = attempts.some(({ edit, hold, reached }, i) => {
      if (i > 0) this.doc.restore(before);
      edit();
      const { constraints = [], dimensions = [] } = hold?.() ?? {};
      this.doc.constraints.push(...constraints);
      this.doc.dimensions.push(...dimensions);
      const res = this.solve();
      this.doc.constraints = this.doc.constraints.filter((c) => !constraints.includes(c));
      this.doc.dimensions = this.doc.dimensions.filter((d) => !dimensions.includes(d));
      return (!isSolveResult(res) || solveConverged(res)) && (reached?.() ?? true);
    });
    if (!fits) {
      this.doc.restore(before);
      this.solve();
      this.doc.emitChange();
      toast(t(`properties.${refused}`));
      return false;
    }
    this.pushHistory(before);
    this.solve(); // settles status without the pin; the geometry already satisfies the sketch
    this.doc.emitChange();
    return true;
  }

  /** A two-field "Lx [x] Ly [y]" coordinate row committing both values together. */

  private flashInput(inp: HTMLInputElement): void {
    inp.style.borderColor = "#e05555";
    setTimeout(() => {
      inp.style.borderColor = "";
    }, 600);
  }

  private buildTextProperties(entity: TextEntity): void {
    const sec = this.createSection("text");

    // Text content
    const textRow = document.createElement("div");
    textRow.className = "props-row props-field";
    const textLbl = document.createElement("span");
    textLbl.textContent = t("properties.textLabel");
    // A TEXTAREA, not an <input>. HTML's value-sanitisation strips newlines
    // from an input, so opening this panel on a multi-line text and touching
    // any field would have silently flattened it to one line — losing the
    // user's line breaks with nothing said (#244).
    const textIn = document.createElement("textarea");
    textIn.value = entity.text;
    textIn.rows = 2;
    textIn.style.flex = "1";
    textIn.style.resize = "vertical";
    textIn.addEventListener("change", () => {
      // applyEdit re-solves, so a centring/alignment constraint re-flows the text
      // to fit the new string (its ink extents changed).
      this.applyEdit(() => {
        entity.text = textIn.value;
      });
    });
    textRow.append(textLbl, textIn);
    sec.appendChild(textRow);

    // Align — the same three choices the Text dialog offers, so the two
    // surfaces do not disagree about what a text can be.
    const alignRow = document.createElement("div");
    alignRow.className = "props-row props-field";
    const alignLbl = document.createElement("span");
    alignLbl.textContent = t("properties.alignLabel");
    const alignSel = document.createElement("select");
    alignSel.style.flex = "1";
    for (const [v, label] of [
      ["left", t("properties.alignLeft")],
      ["center", t("properties.alignCentre")],
      ["right", t("properties.alignRight")],
    ] as const) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = label;
      o.selected = entity.align === v;
      alignSel.appendChild(o);
    }
    alignSel.addEventListener("change", () => {
      this.applyEdit(() => {
        entity.align = alignSel.value as TextAlign;
      });
    });
    alignRow.append(alignLbl, alignSel);
    sec.appendChild(alignRow);

    // Line spacing, bindable like every other scalar on this panel.
    this.bindingRow(
      sec,
      t("properties.lineSpacing"),
      entity.id,
      "lineSpacing",
      entity.lineSpacing,
      "",
      (v) => {
        if (v > 0) entity.lineSpacing = v;
      },
    );

    // Font
    const fontRow = document.createElement("div");
    fontRow.className = "props-row props-field";
    const fontLbl = document.createElement("span");
    fontLbl.textContent = t("properties.fontLabel");
    const fontSel = document.createElement("select");
    fontSel.className = "dim";
    fontSel.style.flex = "1";
    const known = listFonts();
    // If the entity's font isn't loaded, show that honestly instead of letting the
    // <select> silently display its first option as if it were the entity's font.
    if (!known.some((f) => f.id === entity.fontId)) {
      const opt = document.createElement("option");
      opt.value = entity.fontId;
      opt.textContent = t("properties.missingFont", { font: entity.fontId });
      opt.selected = true;
      fontSel.appendChild(opt);
    }
    for (const f of known) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = f.name;
      if (f.id === entity.fontId) opt.selected = true;
      fontSel.appendChild(opt);
    }
    // Last entry, not a font: somewhere to get one from without closing the
    // panel and re-opening the text dialog just to reach its font controls.
    const ADD_WEB = "\u0000add-web-font";
    const addOpt = document.createElement("option");
    addOpt.value = ADD_WEB;
    addOpt.textContent = t("properties.addWebFont");
    fontSel.appendChild(addOpt);

    fontSel.addEventListener("change", () => {
      if (fontSel.value === ADD_WEB) {
        // Put the selection back before opening: if the dialog is dismissed, the
        // entity must keep the font it had rather than the menu item.
        fontSel.value = entity.fontId;
        openWebFontDialog((fontId) => {
          this.applyEdit(() => {
            entity.fontId = fontId;
          });
        });
        return;
      }
      this.applyEdit(() => {
        entity.fontId = fontSel.value;
      });
    });
    fontRow.append(fontLbl, fontSel);
    sec.appendChild(fontRow);

    this.buildFontStyleRow(sec, entity);

    // Size and Angle go through the binding engine, like an image's — so both
    // take a formula, show the ƒx badge and suggest variable names. They were
    // hand-rolled parseFloat inputs, which is why a label could not be sized
    // from a variable while an image could.
    this.bindingRow(sec, t("properties.size"), entity.id, "size", entity.sizeMM, "mm", (v) =>
      entity.setScalar("size", v),
    );
    this.bindingRow(
      sec,
      t("properties.angle"),
      entity.id,
      "angle",
      entity.angle,
      "°",
      (v) => entity.setScalar("angle", (v * Math.PI) / 180),
      1,
      // Formula reads in degrees; the "angle" DOF stays radians.
      Math.PI / 180,
    );

    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  /**
   * The weights of the font this text is already using — Regular, Bold, Italic.
   *
   * Every design tool lets you select text and change its weight. Here you could
   * only choose one while ADDING a font, so switching meant going back through
   * "Add a font from the web" — which is not where anyone looks for Bold.
   *
   * It needs no persisted metadata, which is why it is a dropdown and not a
   * schema change: a loaded font's `name` was produced by `variantName`, and
   * `name` is a required field on `embeddedFont`, so inverting that one function
   * recovers the family exactly and still works after a save and reload.
   *
   * The row is ABSENT rather than empty when the family can't be resolved — a
   * font loaded from disk genuinely has no known family, and an empty "Style"
   * control would imply the app knows something it doesn't.
   *
   * Measured reach, so nobody has to guess at it later: of 2,022 catalogue
   * families, **567 offer more than one style and 324 have a real weight** (the
   * other 231 are Regular + Italic only). The BUNDLED Roboto is deliberately not
   * among them — it is registered as "Roboto Regular"/"Roboto Bold", while
   * `variantName` would call the regular simply "Roboto", and the catalogue's
   * Roboto is a variable font carrying no separate Bold entry to match against.
   * Inventing a match for it would mean guessing, which is the one thing the
   * exact inversion exists to avoid.
   *
   * The catalogue load is async and the panel is not, so the first build kicks it
   * off and re-renders when it lands; `catalogueRequested` stops that becoming a
   * loop, since the render is what triggers the request.
   */
  private buildFontStyleRow(sec: HTMLElement, entity: TextEntity): void {
    const cat = PropertiesBar.catalogue;
    if (!cat) {
      if (!PropertiesBar.catalogueRequested) {
        PropertiesBar.catalogueRequested = true;
        void loadCatalogue()
          .then((c) => {
            PropertiesBar.catalogue = c;
            this.doc.emitChange(); // now the row can render
          })
          .catch(() => {
            /* offline: no styles offered, and the font already loaded works */
          });
      }
      return;
    }

    const known = listFonts();
    const current = known.find((f) => f.id === entity.fontId);
    if (!current) return; // missing font — the warning above already says so
    const hit = familyOfLoadedFont(cat, current.name);
    if (!hit || hit.family.v.length < 2) return; // disk font, or nothing to offer

    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t("properties.styleLabel");
    const sel = document.createElement("select");
    sel.className = "dim";
    sel.style.flex = "1";
    for (const v of hit.family.v) {
      const opt = document.createElement("option");
      opt.value = v.s;
      opt.textContent = v.s;
      if (v.s === hit.variant.s) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.title = t("properties.fontStyleTip", { family: hit.family.n });

    sel.addEventListener("change", () => {
      const variant = hit.family.v.find((v) => v.s === sel.value);
      if (!variant) return;
      const wanted = variantName(hit.family, variant);
      // Already loaded — switching is just re-pointing the entity, no network.
      const have = listFonts().find((f) => f.name === wanted);
      if (have) {
        this.applyEdit(() => {
          entity.fontId = have.id;
        });
        return;
      }
      sel.disabled = true;
      void addFontFromUrl(variantUrl(cat, variant), wanted)
        .then((res) => {
          this.applyEdit(() => {
            entity.fontId = res.id;
          });
        })
        .catch((e) => {
          // Put the menu back before reporting: the text still has the font it
          // had, and a control showing a weight that never loaded would lie.
          sel.value = hit.variant.s;
          sel.disabled = false;
          toast((e as Error).message, 5000);
        });
    });

    row.append(lbl, sel);
    sec.appendChild(row);
  }

  /**
   * Font / size / angle across several selected texts at once.
   *
   * Follows the Layer section's idiom for a mixed selection: a value they all
   * share is shown, a value they differ on reads "Mixed", and committing writes
   * to every one of them.
   *
   * Deliberately NOT here:
   *
   *  - **The text content.** Setting N labels to one string destroys N-1
   *    distinct strings for the one case where you wanted them identical, and
   *    the inspectors this imitates (Illustrator, LightBurn) don't offer it
   *    either. Edit the string with one text selected.
   *  - **Formulas.** `bindingRow` binds an expression to ONE entity's scalar;
   *    across a multi-selection there is no single owner for the binding. These
   *    fields therefore take literals only. Select a single text to drive its
   *    size from a variable — which is why the row title says so.
   *
   * A blank field commits nothing, so a mixed Size can be left alone while the
   * Angle is set.
   */
  private buildMultiTextProperties(texts: TextEntity[]): void {
    const sec = this.createSection("textItems", tPlural("properties.textItems", texts.length));
    const du = this.doc.displayUnit;

    /** The value they all share, or null when they differ. */
    const common = <T>(pick: (t: TextEntity) => T): T | null => {
      const first = pick(texts[0]);
      return texts.every((t) => pick(t) === first) ? first : null;
    };

    // --- Font ---------------------------------------------------------------
    const fontRow = document.createElement("div");
    fontRow.className = "props-row props-field";
    const fontLbl = document.createElement("span");
    fontLbl.textContent = t("properties.fontLabel");
    const fontSel = document.createElement("select");
    fontSel.className = "dim";
    fontSel.style.flex = "1";

    const commonFont = common((t) => t.fontId);
    const MIXED = " mixed";
    if (commonFont === null) {
      const opt = document.createElement("option");
      opt.value = MIXED;
      opt.textContent = t("properties.mixed");
      opt.disabled = true;
      opt.selected = true;
      fontSel.appendChild(opt);
    }
    const known = listFonts();
    if (commonFont !== null && !known.some((f) => f.id === commonFont)) {
      const opt = document.createElement("option");
      opt.value = commonFont;
      opt.textContent = t("properties.missingFont", { font: commonFont });
      opt.selected = true;
      fontSel.appendChild(opt);
    }
    for (const f of known) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = f.name;
      if (f.id === commonFont) opt.selected = true;
      fontSel.appendChild(opt);
    }
    const ADD_WEB = " add-web-font";
    const addOpt = document.createElement("option");
    addOpt.value = ADD_WEB;
    addOpt.textContent = t("properties.addWebFont");
    fontSel.appendChild(addOpt);

    fontSel.addEventListener("change", () => {
      if (fontSel.value === MIXED) return;
      if (fontSel.value === ADD_WEB) {
        // Restore first: dismissing the dialog must leave the fonts as they were.
        fontSel.value = commonFont ?? MIXED;
        openWebFontDialog((fontId) => {
          this.applyEdit(() => {
            for (const t of texts) t.fontId = fontId;
          });
        });
        return;
      }
      const id = fontSel.value;
      this.applyEdit(() => {
        for (const t of texts) t.fontId = id;
      });
    });
    fontRow.append(fontLbl, fontSel);
    sec.appendChild(fontRow);

    // --- Height and Angle ---------------------------------------------------
    const literalRow = (
      label: string,
      shown: string | null,
      parse: (raw: string) => number | null,
      apply: (t: TextEntity, v: number) => void,
    ) => {
      const row = document.createElement("div");
      row.className = "props-row props-field";
      const lbl = document.createElement("span");
      lbl.textContent = label;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.style.flex = "1";
      inp.value = shown ?? "";
      inp.placeholder = shown === null ? t("properties.mixed") : "";
      inp.title = t("properties.multiTextTip");
      inp.addEventListener("change", () => {
        const raw = inp.value.trim();
        // Belt and braces, not load-bearing: both parsers below already reject
        // "" (parseLength returns null, parseFloat gives NaN), so removing this
        // changes nothing today — verified by mutation. It stays because the
        // failure it guards is silent and total: a parser that ever treated
        // blank as 0 would set EVERY selected text to 0 the moment someone
        // tabbed through an untouched Mixed field.
        if (raw === "") return;
        const v = parse(raw);
        if (v === null) {
          inp.value = shown ?? "";
          return;
        }
        this.applyEdit(() => {
          for (const t of texts) apply(t, v);
        });
      });
      row.append(lbl, inp);
      sec.appendChild(row);
    };

    const commonSize = common((t) => t.sizeMM);
    literalRow(
      t("properties.heightUnit", { unit: du }),
      commonSize === null ? null : formatLength(commonSize, du, 3),
      (raw) => {
        const mm = typedLength(raw, du);
        return mm !== null && mm >= 0.5 ? mm : null;
      },
      (t, mm) => t.setScalar("size", mm),
    );

    const commonAngle = common((t) => t.angle);
    literalRow(
      t("properties.angleDeg"),
      commonAngle === null ? null : ((commonAngle * 180) / Math.PI).toFixed(1),
      (raw) => {
        const deg = Number.parseFloat(raw);
        return Number.isFinite(deg) ? deg : null;
      },
      (t, deg) => t.setScalar("angle", (deg * Math.PI) / 180),
    );

    this.content.appendChild(sec);
  }

  /** Whether slots are measured to their sides. How this panel shows them; not in the file. */
  private slotSides = false;

  private slotSidesRow(sec: HTMLElement): void {
    const row = document.createElement("label");
    row.className = "props-row";
    row.style.cursor = "pointer";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.slotSides;
    box.addEventListener("change", () => {
      this.slotSides = box.checked;
      this.refresh();
    });
    row.append(box, document.createTextNode(t("properties.slotToSides")));
    sec.appendChild(row);
  }

  /** How far the selection is from each edge of the part it is in (tools/placeInPart.ts). */
  private buildInPartSection(): void {
    const at = inPart(this.doc, this.slotSides);
    if (!at) return;
    const sec = this.createSection(
      "toPartEdges",
      t(at.toCentre ? "properties.centreToPartEdges" : "properties.toPartEdges"),
    );
    if (at.hasSlot) this.slotSidesRow(sec);
    for (const edge of PART_EDGES) this.partEdgeRow(sec, at, edge);
    this.content.appendChild(sec);
  }

  private partEdgeRow(sec: HTMLElement, at: InPart, edge: PartEdge): void {
    const len = lengthCodec(this.doc.displayUnit, "mm");
    const names = formulaNames(this.doc);
    const expr = dimensionFrom(this.doc, at, edge)?.expr;
    const broken = !!expr && evalExpr(expr, names.vars) === null;
    const shown = expr ? len.showFormula(expr, names) : len.show(distanceFrom(at, edge));

    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t(EDGE_LABELS[edge]);
    const inp = document.createElement("input");
    inp.type = "text";
    inp.style.flex = "1";
    inp.value = shown;
    inp.title = t("properties.formulaInputTip");
    if (broken) inp.style.borderColor = "var(--danger, #e05555)";
    this.attachVarAutocomplete(inp, row);
    const badge = this.fxBadge({
      input: inp,
      bound: !!expr && !broken,
      broken,
      boundExpr: expr,
      onUnbind: () => {
        if (dimensionFrom(this.doc, at, edge)) this.applyEdit(() => dropFormula(this.doc, at, edge));
      },
    });

    const refuse = () => {
      inp.value = shown;
      this.flashInput(inp);
    };
    inp.addEventListener("change", () => {
      const raw = inp.value.trim();
      if (raw === "" || raw === shown) {
        inp.value = shown;
        return;
      }
      const literal = len.read(raw);
      const formula = len.readFormula(raw, names);
      const value = literal ?? evalExpr(formula, names.vars);
      // A dimension has no side: it can't keep a shape hanging out over the edge.
      if (value === null || (literal === null && value < 0)) {
        refuse();
        return;
      }
      const byFormula = literal === null;
      if (byFormula && !dimensionFrom(this.doc, at, edge) && !formulaPoints(this.doc, at, edge)) {
        toast(t("properties.placeNoFormula"));
        refuse();
        return;
      }
      const attempts = placeAttempts(this.doc, at, edge, value, byFormula ? formula : undefined);
      if (!this.applyHeldEdit(attempts, "placeConflicts")) refuse();
    });

    const unit = document.createElement("span");
    unit.className = "props-unit";
    unit.textContent = len.label;
    row.append(lbl, inp, badge, unit);
    sec.appendChild(row);
  }

  private circularSizeRow(sec: HTMLElement, entity: CircleEntity | ArcEntity): void {
    const formula = findBinding(this.doc.bindings, entity.id, "r");
    const driver = this.doc.dimensions.find(
      (d) =>
        d.driving && (d.type === "radius" || d.type === "diameter") && d.entities[0] === entity.id,
    );
    // Keep a formula in the units it was written for. An existing visible
    // dimension owns edits just as it does for a line length or rectangle size.
    const across = formula
      ? formula.scale === 0.5
      : driver
        ? driver.type === "diameter"
        : entity.type === "circle";
    const label = t(across ? "properties.diameter" : "properties.radius");
    const resize = (value: number) => {
      if (value > 0) entity.radius = across ? value / 2 : value;
    };
    if (driver && !formula) {
      this.hiddenDimRow(
        sec,
        label,
        driver.type,
        [],
        across ? entity.radius * 2 : entity.radius,
        "mm",
        resize,
        undefined,
        false,
        { entities: [entity.id] },
      );
    } else {
      this.bindingRow(
        sec,
        label,
        entity.id,
        "r",
        entity.radius,
        "mm",
        resize,
        undefined,
        across ? 0.5 : 1,
      );
    }
  }

  private buildCircleProperties(entity: CircleEntity): void {
    const sec = this.createSection("circle");
    this.circularSizeRow(sec, entity);
    this.originCoordRow(sec, "Cx", "x", entity.id, "c", entity.center.x, (v) => {
      entity.center = { x: v, y: entity.center.y };
    });
    this.originCoordRow(sec, "Cy", "y", entity.id, "c", entity.center.y, (v) => {
      entity.center = { x: entity.center.x, y: v };
    });
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  /**
   * A curve's shape lives in its handles, which are dragged on the canvas —
   * there is no useful numeric field for "this bend". So this section reports
   * what the curve IS and offers the two things that are genuinely decisions:
   * whether it closes, and whether its joints are smooth.
   *
   * The smooth control is all-or-nothing because it is a whole-shape question
   * asked of a selected curve; a single joint is toggled on the canvas, where
   * you can see which one you mean. Same reasoning as a rectangle's corner
   * TYPE being whole-shape while its radius is per corner.
   */
  private buildPolyBezierProperties(entity: PolyBezierEntity): void {
    const sec = this.createSection("curve");

    const info = document.createElement("div");
    info.className = "props-row props-field";
    const infoLbl = document.createElement("span");
    infoLbl.textContent = t("properties.segmentsLabel");
    const infoVal = document.createElement("span");
    infoVal.className = "props-wide";
    infoVal.textContent = String(entity.segmentCount());
    info.append(infoLbl, infoVal);
    sec.appendChild(info);

    const closedRow = document.createElement("div");
    closedRow.className = "props-row props-field";
    const closedLbl = document.createElement("span");
    closedLbl.textContent = t("properties.closedLabel");
    const closedBox = document.createElement("input");
    closedBox.type = "checkbox";
    closedBox.checked = entity.closed;
    closedBox.addEventListener("change", () => {
      this.applyEdit(() => {
        entity.closed = closedBox.checked;
      });
    });
    closedRow.append(closedLbl, closedBox);
    sec.appendChild(closedRow);

    // A FITTED curve's joints are not yours to set — they are smooth because
    // that is what fitting means, and unticking would be undone on the next
    // read. So the control is replaced rather than disabled: what someone
    // actually wants here is to stop the curve being fitted and take the
    // handles over, which is the Pen tool's curve.
    if (entity.fit) {
      const fitRow = document.createElement("div");
      fitRow.className = "props-row props-field";
      const fitLbl = document.createElement("span");
      fitLbl.textContent = t("properties.throughPointsLabel");
      const fitBox = document.createElement("input");
      fitBox.type = "checkbox";
      fitBox.checked = true;
      fitBox.title = t("properties.throughPointsTip");
      fitBox.addEventListener("change", () => {
        this.applyEdit(() => {
          // Freeze: the handles it last computed become the author's. Reading
          // the outline first guarantees they are up to date before the flag
          // stops maintaining them.
          entity.outlinePoints();
          entity.fit = false;
        });
      });
      fitRow.append(fitLbl, fitBox);
      sec.appendChild(fitRow);
      this.sharedRows(sec, [entity]);
      this.content.appendChild(sec);
      return;
    }

    const smoothRow = document.createElement("div");
    smoothRow.className = "props-row props-field";
    const smoothLbl = document.createElement("span");
    smoothLbl.textContent = t("properties.smoothJointsLabel");
    const smoothBox = document.createElement("input");
    smoothBox.type = "checkbox";
    // Indeterminate when the curve has some of each, which is a real state and
    // reads better than showing one of them as if it spoke for all.
    const all = entity.nodes.every((n) => n.smooth);
    const none = entity.nodes.every((n) => !n.smooth);
    smoothBox.checked = all;
    smoothBox.indeterminate = !all && !none;
    smoothBox.addEventListener("change", () => {
      this.applyEdit(() => {
        for (let i = 0; i < entity.nodes.length; i++) {
          // `smoothNode` rather than setting the flag and reflowing: a corner's
          // handles are tucked on its knot, and reflowing a zero-length handle
          // keeps it at zero, so the checkbox used to tick and change nothing.
          // It pulls them out along the neighbours' chord instead. `cornerNode`
          // retracts them for the same reason in reverse — clearing the flag
          // alone leaves the joint visibly rounded.
          if (smoothBox.checked) smoothNode(entity.nodes, entity.closed, i);
          else cornerNode(entity.nodes, i);
        }
      });
    });
    smoothRow.append(smoothLbl, smoothBox);
    sec.appendChild(smoothRow);

    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  /**
   * Rx/Ry as SEMI-axes, labelled so the number is unambiguous.
   *
   * The Circle row above says "Diameter" and the design tree says "⌀" — an
   * ellipse has two of each, and "Width/Height" would read as the bounding box,
   * which is a different number once it is rotated. `rx`/`ry` is also what the
   * .rcam field, AutoCAD's ELLIPSE and SVG's <ellipse> all mean.
   */
  private buildEllipseProperties(entity: EllipseEntity): void {
    const sec = this.createSection("ellipse");
    this.bindingRow(sec, t("properties.rx"), entity.id, "rx", entity.rx, "mm", (v) => {
      if (v > 0) entity.rx = v;
    });
    this.bindingRow(sec, t("properties.ry"), entity.id, "ry", entity.ry, "mm", (v) => {
      if (v > 0) entity.ry = v;
    });
    this.originCoordRow(sec, "Cx", "x", entity.id, "c", entity.center.x, (v) => {
      entity.center = { x: v, y: entity.center.y };
    });
    this.originCoordRow(sec, "Cy", "y", entity.id, "c", entity.center.y, (v) => {
      entity.center = { x: entity.center.x, y: v };
    });
    this.bindingRow(
      sec,
      t("properties.angle"),
      entity.id,
      "angle",
      entity.angle,
      "°",
      (v) => entity.setScalar("angle", (v * Math.PI) / 180),
      1,
      // Formula reads in degrees; the "angle" DOF stays radians — as text does.
      Math.PI / 180,
    );
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  private buildArcProperties(entity: ArcEntity): void {
    const sec = this.createSection("arc");
    const TAU = Math.PI * 2;
    const span = (((entity.endAngle - entity.startAngle) % TAU) + TAU) % TAU;
    const toDeg = (r: number) => (r * 180) / Math.PI;

    const DEG = Math.PI / 180;
    this.circularSizeRow(sec, entity);
    this.bindingRow(
      sec,
      t("properties.arcStart"),
      entity.id,
      "sa",
      // The STORED value: bindingRow divides by `scale` to display it. Passing
      // degrees here as well converted twice and showed the angle 57.3x too big.
      entity.startAngle,
      "°",
      (v) => {
        entity.startAngle = v * DEG;
      },
      1,
      DEG,
    );
    this.bindingRow(
      sec,
      t("properties.arcEnd"),
      entity.id,
      "ea",
      entity.endAngle,
      "°",
      (v) => {
        entity.endAngle = v * DEG;
      },
      1,
      DEG,
    );

    // Sweep was a disabled readout — you could see the included angle but not
    // set it, and certainly not drive it from a variable. A literal now moves the
    // END angle, keeping Start put (the arc grows the way it is drawn); a formula
    // parks in a hidden `arc-sweep` dimension and the solver holds it, which is
    // what lets Start move instead when something else pins the end.
    this.hiddenDimRow(
      sec,
      t("properties.sweep"),
      "arc-sweep",
      [],
      toDeg(span),
      "°",
      (deg) => {
        entity.endAngle = entity.startAngle + deg * DEG;
      },
      1,
      false, // a sweep of 0 or less is not an arc
      { entities: [entity.id] },
    );

    this.originCoordRow(sec, "Cx", "x", entity.id, "c", entity.center.x, (v) => {
      entity.center = { x: v, y: entity.center.y };
    });
    this.originCoordRow(sec, "Cy", "y", entity.id, "c", entity.center.y, (v) => {
      entity.center = { x: entity.center.x, y: v };
    });
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  /**
   * A cubic's four control points, each coordinate parametric.
   *
   * The bezier was the last entity type with no property section at all — its
   * points were solver DOFs you could drag and constrain on the canvas, but
   * there was no way to type one, let alone drive it from a variable. Same
   * origin-referenced hidden dimension every other coordinate uses.
   *
   * Named for what they DO rather than p0..p3: the middle two are handles that
   * the curve does not pass through, which the names should say.
   */
  private buildBezierProperties(entity: BezierEntity): void {
    const sec = this.createSection("bezier");
    const pts: [string, string, "p0" | "p1" | "p2" | "p3"][] = [
      [t("properties.pointStart"), "p0", "p0"],
      [t("properties.handle1"), "p1", "p1"],
      [t("properties.handle2"), "p2", "p2"],
      [t("properties.pointEnd"), "p3", "p3"],
    ];
    for (const [label, , key] of pts) {
      this.originCoordRow(sec, `${label} X`, "x", entity.id, key, entity[key].x, (v) => {
        entity[key] = { x: v, y: entity[key].y };
      });
      this.originCoordRow(sec, `${label} Y`, "y", entity.id, key, entity[key].y, (v) => {
        entity[key] = { x: entity[key].x, y: v };
      });
    }
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  private buildLineProperties(entity: LineEntity): void {
    const sec = this.createSection("line");

    // Length — a formula parks in a hidden distance dimension (a→b); a literal
    // resizes along the current direction, anchoring endpoint A.
    this.hiddenDimRow(
      sec,
      t("properties.length"),
      "distance",
      [
        { entityId: entity.id, key: "a" },
        { entityId: entity.id, key: "b" },
      ],
      entity.length,
      "mm",
      (v) => {
        if (v <= 0) return;
        const dx = entity.b.x - entity.a.x,
          dy = entity.b.y - entity.a.y;
        const L = Math.hypot(dx, dy) || 1;
        entity.b = { x: entity.a.x + (dx / L) * v, y: entity.a.y + (dy / L) * v };
      },
    );
    // Angle — a literal rotates endpoint B about A keeping the length; a formula
    // parks in a hidden `angle-x` dimension and the SOLVER holds the direction,
    // exactly as Length above parks in a hidden distance dimension. Which end
    // moves is then the solver's answer, decided by the sketch's other
    // constraints, rather than something this field picks.
    this.hiddenDimRow(
      sec,
      t("properties.angle"),
      "angle-x",
      [],
      (Math.atan2(entity.b.y - entity.a.y, entity.b.x - entity.a.x) * 180) / Math.PI,
      "°",
      (deg) => {
        const L = entity.length;
        const r = (deg * Math.PI) / 180;
        entity.b = { x: entity.a.x + L * Math.cos(r), y: entity.a.y + L * Math.sin(r) };
      },
      1,
      true, // any direction is valid, including 0 and negatives
      // No scale: `angle-x` stores degrees precisely so a literal and a formula
      // in this box mean the same thing.
      { entities: [entity.id] },
    );
    this.originCoordRow(sec, "Ax", "x", entity.id, "a", entity.a.x, (v) => {
      entity.a = { x: v, y: entity.a.y };
    });
    this.originCoordRow(sec, "Ay", "y", entity.id, "a", entity.a.y, (v) => {
      entity.a = { x: entity.a.x, y: v };
    });
    this.originCoordRow(sec, "Bx", "x", entity.id, "b", entity.b.x, (v) => {
      entity.b = { x: v, y: entity.b.y };
    });
    this.originCoordRow(sec, "By", "y", entity.id, "b", entity.b.y, (v) => {
      entity.b = { x: entity.b.x, y: v };
    });
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  private buildRectProperties(entity: RectEntity): void {
    const sec = this.createSection("rectangle");
    // W/H formulas park in hidden horizontal/vertical dims between the corners;
    // a literal resizes anchored at the min (bottom-left) corner.
    const corners: PointRef[] = [
      { entityId: entity.id, key: "bl" },
      { entityId: entity.id, key: "tr" },
    ];
    this.hiddenDimRow(sec, t("properties.width"), "horizontal", corners, entity.width, "mm", (v) => {
      if (v <= 0) return;
      const m = entity.minPt,
        h = entity.height;
      entity.p0 = { x: m.x, y: m.y };
      entity.p1 = { x: m.x + v, y: m.y + h };
    });
    this.hiddenDimRow(sec, t("properties.height"), "vertical", corners, entity.height, "mm", (v) => {
      if (v <= 0) return;
      const m = entity.minPt,
        w = entity.width;
      entity.p0 = { x: m.x, y: m.y };
      entity.p1 = { x: m.x + w, y: m.y + v };
    });
    this.cornerRows(sec, entity);
    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  /**
   * `Corner Type` + its radius — the pair Vectric puts on its rectangle form,
   * in that order, because the type decides what the number below it means.
   *
   * The field sets all four corners, which is what the control implies and what
   * every CAD app with a rounded-rectangle primitive does. Per-corner radii
   * still exist (the Fillet tool writes one at a time), so the field reads
   * `mixed` when they differ rather than picking one to display and quietly
   * flattening the other three the moment it is committed.
   *
   * A value larger than the rectangle can hold is clamped on commit and shown
   * clamped, rather than stored and drawn smaller: the panel must not report a
   * radius the shape does not have.
   */
  private cornerRows(sec: HTMLElement, entity: RectEntity | PolylineEntity): void {
    const poly = entity instanceof PolylineEntity;
    // A polyline with no shapeable vertex has no corner to offer — an open
    // two-point polyline is a line with extra steps. Asked in O(1): this runs on
    // every panel refresh, and a refresh happens on every frame of a drag.
    if (poly && !entity.canShapeCorners()) return;
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const lbl = document.createElement("span");
    lbl.textContent = t("properties.cornerLabel");
    lbl.title = t("properties.cornerTip");
    const sel = document.createElement("select");
    sel.className = "dim";
    sel.style.flex = "1";
    // The treatments are per corner, so the shape can be mixed. `Mixed` is a
    // READOUT and not a choice — it appears only when the shaped corners
    // disagree, and picking a real type from here retypes the whole shape,
    // which is what this row has always done. One corner at a time is the
    // Fillet and Chamfer tools' job.
    const current = entity.uniformCornerType();
    if (current === null) {
      const opt = document.createElement("option");
      opt.value = MIXED_CORNER_TYPE;
      opt.textContent = t("properties.mixed");
      sel.appendChild(opt);
    }
    for (const kind of CORNER_TYPES) {
      const opt = document.createElement("option");
      opt.value = kind;
      // A rounded corner of radius zero is a sharp corner, and the radius field
      // just below reads 0, so the row says so. The value stays "round": the
      // radius is the only thing that changes the shape.
      const sharp = !poly && kind === "round" && entity.cornerRadii.every((r) => r === 0);
      opt.textContent = sharp ? t("properties.cornerSharp") : cornerTypeLabel(kind);
      sel.appendChild(opt);
    }
    // Selected AFTER the options are in the select, not by setting `selected`
    // on each one as it is built: an option's selectedness only reaches its
    // select on insertion, and a detached one is not reliably honoured.
    sel.value = current ?? MIXED_CORNER_TYPE;
    sel.addEventListener("change", () => {
      const t = sel.value as CornerType;
      if (!CORNER_TYPES.includes(t)) return; // the Mixed placeholder
      this.applyEdit(() => {
        if (poly) entity.setAllCornerTypes(t);
        else entity.cornerTypes = [t, t, t, t];
      });
    });
    row.append(lbl, sel);
    sec.appendChild(row);

    // Only a polyline needs saying: at a 90° corner a radius and a setback are
    // the same figure, so on a rectangle the note would be noise.
    if (poly) {
      lbl.title += t("properties.cornerPolylineNote");
    }

    const values = poly
      ? entity.points.map((_, i) => entity.cornerValueAt(i))
      : [...entity.cornerRadii];
    // A polyline's unshapeable ends are not "a different radius" — they cannot
    // hold one — so they must not make the field read `mixed`.
    const shown = poly
      ? values.filter((_, i) => entity.closed || (i > 0 && i < values.length - 1))
      : values;
    const uniform = shown.every((r) => r === shown[0]);
    // A binding row, not a plain number: the corner radius is a scalar DOF
    // (`cr`), so it takes a formula over variables exactly as a circle's radius
    // does — `thickness * 2`, and the corners follow the material. A formula is
    // inherently whole-shape, which is why binding one collapses `mixed`.
    //
    // Vectric labels the field for what it means under the selected type; the
    // distance is the same either way, but "Radius" on a bevel reads wrong.
    this.bindingRow(
      sec,
      current === "chamfer" ? t("properties.chamfer") : t("properties.radius"),
      entity.id,
      "cr",
      uniform ? (shown[0] ?? 0) : 0,
      "mm",
      (v) => {
        if (v < 0) return;
        // Clamped so the panel cannot report a radius the shape does not have.
        if (poly) {
          entity.setAllCornerValues(Math.min(v, entity.maxUniformCornerValue()));
          return;
        }
        const r = Math.min(v, entity.maxUniformCornerRadius());
        entity.cornerRadii = [r, r, r, r];
      },
      3,
      1,
      undefined,
      uniform ? undefined : "mixed",
    );
  }

  private buildPolylineProperties(entity: PolylineEntity): void {
    // A pristine regular polygon stays editable by sides / across-flats Ø. The
    // metadata is dropped the moment it no longer matches the actual vertices
    // (a vertex was dragged, a constraint moved it, etc.) or once the shape is
    // referenced by a constraint/dimension (which pins its vertex topology).
    const asPolygon =
      entity.polygon && !this.isEntityReferenced(entity.id) && this.polygonMatches(entity)
        ? entity.polygon
        : null;
    if (entity.polygon && !asPolygon && !this.isEntityReferenced(entity.id)) {
      entity.polygon = undefined; // self-heal stale metadata
    }

    if (asPolygon) {
      const sec = this.createSection("polygon");
      this.numRow(
        sec,
        t("properties.sides"),
        asPolygon.sides,
        null,
        (v) => {
          const n = Math.round(v);
          if (n < 3 || n > 64) return;
          this.regenPolygon(entity, { sides: n }); // keep across-flats Ø
        },
        0,
      );
      const af = 2 * asPolygon.radius * Math.cos(Math.PI / asPolygon.sides);
      this.numRow(sec, "Ø (AF)", af, "mm", (v) => {
        if (v <= 0) return;
        this.regenPolygon(entity, { diameter: v });
      });
      this.content.appendChild(sec);
    }

    const sec = this.createSection("polyline");
    const row = document.createElement("div");
    row.className = "props-row props-field";
    const vLbl = document.createElement("span");
    vLbl.textContent = t("properties.verticesLabel");
    const vVal = document.createElement("input");
    vVal.type = "text";
    vVal.value = entity.points.length.toString();
    vVal.disabled = true;
    const closedBtn = document.createElement("button");
    closedBtn.className = entity.closed ? "btn active" : "btn";
    closedBtn.textContent = entity.closed ? t("properties.closedLabel") : t("properties.open");
    closedBtn.title = t("properties.closedTip");
    closedBtn.addEventListener("click", () => {
      this.pushHistory();
      entity.closed = !entity.closed;
      this.doc.emitChange();
    });
    row.append(vLbl, vVal, closedBtn);
    sec.appendChild(row);

    // The same Corner Type + size pair a rectangle gets, from the same builder —
    // so the two shapes cannot drift apart in wording, ordering, or which scalar
    // key the formula binds to.
    this.cornerRows(sec, entity);

    // Per-vertex coordinates. Scrolls when a shape (e.g. a polygon, which is a
    // closed polyline) has many vertices.
    const list = document.createElement("div");
    list.className = "props-vertex-list";
    // One row per coordinate, through the same origin-referenced hidden dim a
    // line's Ax/Ay uses — so a vertex takes a formula, shows the ƒx badge and
    // suggests variable names. It costs a row per vertex over the old paired
    // X/Y layout, which is the price of these being parametric at all.
    entity.points.forEach((p, i) => {
      // Hand-editing a vertex breaks regularity — forget the polygon params.
      const setVertex = (x: number, y: number) =>
        this.applyEdit(() => {
          entity.points[i] = { x, y };
          entity.polygon = undefined;
        });
      // Vertices are keyed by STABLE id, not index, so a formula survives an
      // edit that renumbers them (see PolylineEntity.dofPoints).
      const key = `v${entity.vertexIds[i]}`;
      this.originCoordRow(list, `${i} X`, "x", entity.id, key, p.x, (v) =>
        setVertex(v, entity.points[i].y),
      );
      this.originCoordRow(list, `${i} Y`, "y", entity.id, key, p.y, (v) =>
        setVertex(entity.points[i].x, v),
      );
      // Per-vertex corner size, beside the coordinates it belongs to.
      //
      // A rectangle can live without this: it has four corners, they are
      // usually the same, and the whole-shape field above covers it. A polyline
      // cannot — filleting one vertex of five is the NORMAL way to work, and
      // without a row here that corner would be visible only as the word
      // `mixed` in the field above, with no way to read or change it except by
      // picking the Fillet tool up again.
      if (!entity.closed && (i === 0 || i === entity.points.length - 1)) return;
      this.numRow(
        list,
        `${i} ${entity.cornerTypeAt(i) === "chamfer" ? "C" : "R"}`,
        entity.cornerValueAt(i),
        "mm",
        (v) => {
          if (v < 0) return;
          // Clamped and shown clamped, as the whole-shape field above is: the
          // panel must not report a corner the shape does not have. (The TOOLS
          // refuse out loud instead — a drag that has gone too far should stop
          // drawing an arc it will not create, which a field cannot do.)
          this.applyEdit(() => entity.setCornerValue(i, Math.min(v, entity.maxCornerValueAt(i))));
        },
      );
    });
    sec.appendChild(list);

    this.sharedRows(sec, [entity]);
    this.content.appendChild(sec);
  }

  /** True if any constraint or dimension references this entity (pins its topology). */
  private isEntityReferenced(id: string): boolean {
    return (
      this.doc.constraints.some(
        (c) => c.entities.includes(id) || c.points.some((p) => p.entityId === id),
      ) ||
      this.doc.dimensions.some(
        (d) => d.entities.includes(id) || d.points.some((p) => p.entityId === id),
      )
    );
  }

  /** True while the polygon params still reproduce the actual vertices (≤1e-3 mm). */
  private polygonMatches(entity: PolylineEntity): boolean {
    const p = entity.polygon!;
    if (entity.points.length !== p.sides) return false;
    const expected = regularPolygonPoints(p.center, p.radius, p.sides, p.rotation);
    return entity.points.every(
      (q, i) => Math.hypot(q.x - expected[i].x, q.y - expected[i].y) < 1e-3,
    );
  }

  /** Regenerate a polygon's vertices from edited params, holding across-flats Ø by default. */
  private regenPolygon(
    entity: PolylineEntity,
    change: { sides?: number; diameter?: number },
  ): void {
    const p = entity.polygon!;
    const sides = change.sides ?? p.sides;
    const af = change.diameter ?? 2 * p.radius * Math.cos(Math.PI / p.sides);
    const radius = af / 2 / Math.cos(Math.PI / sides);
    this.applyEdit(() => {
      entity.replaceAllPoints(regularPolygonPoints(p.center, radius, sides, p.rotation));
      entity.polygon = { sides, center: { ...p.center }, radius, rotation: p.rotation };
    });
  }

  // ---------------------------------------------------------------------------
  // Transform (collapsible)

  private buildGroupSection(group: GroupDef, fullySelected: boolean): void {
    // A group backing a generator feature gets a distinct title plus an
    // Edit… button that reopens the generator's parameter dialog — the
    // group is just how the feature's entities are tracked on the doc.
    const feat = this.doc.features.find((f) => f.groupId === group.id);
    const title = feat
      ? t("properties.featureTitle", {
          name: featureGeneratorName(feat.generatorId),
        })
      : group.rigid
        ? tPlural("properties.blockTitle", group.entityIds.length)
        : tPlural("properties.groupTitle", group.entityIds.length);
    const sec = this.createSection("group", title);

    const nameRow = document.createElement("div");
    nameRow.className = "props-row props-field";
    const nameLbl = document.createElement("span");
    nameLbl.textContent = t("properties.nameLabel");
    const nameIn = document.createElement("input");
    nameIn.type = "text";
    nameIn.value = group.name;
    nameIn.placeholder = t("properties.unnamedGroup");
    nameIn.style.flex = "1";
    nameIn.addEventListener("change", () => {
      const name = nameIn.value.trim();
      if (name === group.name) return;
      this.pushHistory();
      group.name = name;
      // Let the design tree (and every other listener) pick up the new name.
      this.doc.emitChange();
    });
    nameRow.append(nameLbl, nameIn);
    sec.appendChild(nameRow);

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:4px;margin-top:4px;";
    let missingNote: HTMLElement | undefined;

    if (feat) {
      const gen = findGenerator(feat.generatorId);
      if (gen) {
        const editBtn = document.createElement("button");
        editBtn.className = "btn";
        editBtn.textContent = t("properties.editFeature");
        editBtn.title = t("properties.editFeatureTip");
        editBtn.addEventListener("click", () => {
          openGeneratorDialog({
            solve: () => this.solve(),
            doc: this.doc,
            pushHistory: this.pushHistory,
            gen,
            editFeatureId: feat.id,
            onPreview: this.onGeneratorPreview,
          });
        });
        btnRow.appendChild(editBtn);
      } else {
        // Made with a plugin that isn't installed here. Say so where the Edit
        // button would be, rather than leaving its absence unexplained.
        const missing = document.createElement("div");
        missing.className = "props-feature-missing";
        missing.setAttribute("role", "note");
        missing.style.cssText = "font-size:11px;opacity:0.8;line-height:1.35;margin-top:4px;";
        missing.textContent = t("plugins.notInstalled", { name: featureGeneratorName(feat.generatorId) });
        missingNote = missing;
      }
    }

    if (!fullySelected) {
      const selectBtn = document.createElement("button");
      selectBtn.className = "btn";
      selectBtn.textContent = t("properties.selectGroupAll");
      selectBtn.title = t("properties.selectGroupAllTip");
      selectBtn.addEventListener("click", () => {
        for (const e of this.doc.entities) e.selected = group.entityIds.includes(e.id);
        pickAdded(this.doc);
        this.doc.emitChange();
      });
      btnRow.appendChild(selectBtn);
    }

    const editing = this.doc.editingBlock === group.id;

    if (editing) {
      // A block being edited is temporarily non-rigid but still a block — the one
      // sensible action is to finish. Labelling this state "Ungroup" made Edit
      // Block read as a plain ungroup (the button flipped Explode Block ↔ Ungroup).
      const finishBtn = document.createElement("button");
      finishBtn.className = "btn";
      finishBtn.textContent = t("properties.finishBlock");
      finishBtn.title = t("properties.finishBlockTip");
      finishBtn.addEventListener("click", () => {
        this.pushHistory();
        finishBlockEdit(this.doc, group.id);
      });
      btnRow.appendChild(finishBtn);
    } else {
      if (group.rigid) {
        const editBtn = document.createElement("button");
        editBtn.className = "btn";
        editBtn.textContent = t("properties.editBlock");
        editBtn.title = t("properties.editBlockTip");
        editBtn.addEventListener("click", () => {
          this.pushHistory();
          enterBlockEdit(this.doc, group.id);
        });
        btnRow.appendChild(editBtn);
      }

      const ungroupBtn = document.createElement("button");
      ungroupBtn.className = "btn";
      ungroupBtn.textContent = group.rigid ? t("properties.explodeBlock") : t("properties.ungroup");
      ungroupBtn.title = feat
        ? t("properties.ungroupFeatureTip")
        : group.rigid
          ? t("properties.explodeBlockTip")
          : t("properties.ungroup");
      ungroupBtn.addEventListener("click", () => {
        this.pushHistory();
        this.doc.groups = this.doc.groups.filter((g) => g.id !== group.id);
        // Ungrouping is the explicit "explode to plain geometry" gesture — a
        // feature can't outlive the group that tracks its entities, so drop it
        // too rather than leaving a dangling FeatureInstance.
        if (feat) this.doc.features = this.doc.features.filter((f) => f.id !== feat.id);
        this.doc.emitChange();
      });
      btnRow.appendChild(ungroupBtn);
    }

    if (missingNote) sec.appendChild(missingNote);
    sec.appendChild(btnRow);
    this.content.appendChild(sec);
  }

  /**
   * What to show when the selection spans more than one group, or one group plus loose shapes:
   * the plain "Selection · N entities" summary and a line saying which groups are involved.
   * Returned so the multi-selection Construction row joins it, as it does the Make Block summary.
   */
  private buildMixedSelectionSection(groupCount: number): HTMLElement {
    const sec = this.createSection("selection", tPlural("properties.selectionTitle", this.doc.selected.length));
    // A block `div`, not a `span` in a `.props-row`: `.props-row span` is `flex-shrink: 0` (so
    // labels are never squeezed), which kept this sentence on ONE line and ran it off the
    // panel's edge. happy-dom has no layout, so only a real browser showed it.
    const note = document.createElement("div");
    note.style.cssText = "color:var(--text-dim,#8b909c);font-size:11px;line-height:1.4;";
    note.textContent = tPlural("properties.mixedSelection", groupCount);
    sec.appendChild(note);
    this.content.appendChild(sec);
    return sec;
  }

  private buildCreateGroupSection(): HTMLElement {
    const sec = this.createSection("selection", tPlural("properties.selectionTitle", this.doc.selected.length));
    const btn = document.createElement("button");
    btn.className = "btn";
    btn.textContent = t("properties.makeBlock");
    btn.addEventListener("click", () => {
      const bounds = selectionBounds(this.doc.selected);
      if (!bounds) return;
      this.pushHistory();
      this.doc.groups.push({
        id: uniqueId("grp"),
        name: "",
        entityIds: this.doc.selected.map((e) => e.id),
        rigid: true,
        origin: {
          x: (bounds.min.x + bounds.max.x) / 2,
          y: (bounds.min.y + bounds.max.y) / 2,
        },
        angle: 0,
      });
      this.doc.emitChange();
    });
    sec.appendChild(btn);
    this.content.appendChild(sec);
    // Returned so the multi-selection Construction row can join this section
    // rather than open a second one titled almost the same thing.
    return sec;
  }

  // ---------------------------------------------------------------------------
  // Layer

  /**
   * The "Construction" row for a multi-selection, in its own section so it sits
   * beside Layer — the other property that applies to everything selected at
   * once — rather than inside one entity's geometry section.
   */
  private buildMultiConstructionSection(selected: Entity[], summary: HTMLElement | null): void {
    // Joins the "Selection · N entities" section when there is one, so the panel
    // does not show two adjacent fieldsets both legended SELECTION. A grouped
    // selection has no such section — the one above it describes the GROUP, and
    // hanging a row that acts on the SELECTION off that would misread whenever
    // the group is only partly selected — so that case opens its own.
    if (summary) {
      this.sharedRows(summary, selected);
      return;
    }
    const sec = this.createSection("selection");
    this.sharedRows(sec, selected);
    this.content.appendChild(sec);
  }

  // ---------------------------------------------------------------------------
  // Transform sub-sections (appended into transform body via content redirect)

  /**
   * A length input for the hand-built Transform rows: shows the document's
   * display unit and reads back to mm.
   *
   * These four sections each built their own `<input>` with `value.toFixed(2)`
   * and read it back with `parseFloat`, which is raw MILLIMETRES — so in an inch
   * document the CIRCLE panel said `Cx 1.000 in` while BOUNDING BOX said
   * `X 12.70` a few centimetres below it, with no unit label and no conversion.
   * Typing `2` there meant 2mm to the app and 2in to the user, a silent 12.7x
   * error on an editable field.
   *
   * `numRow` had done this correctly all along (see its `isLen` branch); these
   * rows could not use it only because they put two fields on one line. So this
   * is the same knowledge in a shape that fits their layout, rather than a fifth
   * hand-rolled copy of it.
   *
   * `percentOf` keeps the Scale section's `"50%"` input working: a percentage is
   * of the CURRENT size and so is unit-free, which is exactly why it must be
   * handled before the unit parse rather than after.
   */
  /**
   * A group of fields under a title that folds it. `id` is its text key: a fold is
   * remembered under it, so Rectangle stays folded for the next rectangle.
   */
  private createSection(id: string, title = t(`properties.${id}`)): HTMLElement {
    const sec = document.createElement("div");
    sec.className = "props-section";
    const h = document.createElement("button");
    h.type = "button";
    h.className = "props-section-title";
    h.textContent = title;
    // Clipped to one line, so the full text for a long generator or feature name.
    h.title = title;
    const show = (folded: boolean) => {
      sec.classList.toggle("folded", folded);
      h.setAttribute("aria-expanded", String(!folded));
    };
    show(isGroupFolded(id));
    h.addEventListener("click", () => {
      const folded = !isGroupFolded(id);
      setGroupFolded(id, folded);
      show(folded);
    });
    sec.appendChild(h);
    return sec;
  }
}
