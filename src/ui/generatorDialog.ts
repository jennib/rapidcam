/**
 * Parameter dialog for a parametric generator (see generators/).
 *
 * The generator's parameters aren't known until it runs — they're declared via
 * `s.param(...)` during `build`. So the dialog does a throwaway "probe" run on a
 * bare {@link Sketch} to discover the {@link ParamSpec}s (label, default, range),
 * renders one text field per parameter, then on Apply either inserts a new
 * feature ({@link runGenerator}) or regenerates an existing one in place
 * ({@link regenerateFeature}). Follows the same `.tp-backdrop`/`.tp-dialog` idiom
 * as the array/pattern dialogs.
 *
 * Each field accepts a plain number OR an expression over document variables
 * (and `stock`) — same convention as the pattern dialogs' spacing/count fields.
 * A plain number is stored as a literal; a valid expression is stored on the
 * feature's `paramExprs` (with its resolved value cached as `params`) so the
 * feature auto-regenerates when a referenced variable changes.
 */

import { evalExpr } from "../core/expr";
import { measure } from "../core/longTasks";
import { formatLength, formatLengthWithUnit, parseLength, type Unit } from "../core/units";
import {
  type Generator,
  insertPlacement,
  moveWithFeature,
  newCuts,
  prepareGenerator,
  effectiveParams,
  partParams,
  regenerateFeature,
  runGenerator,
  stockDatum,
} from "../generators/index";
import { closedBox } from "../generators/closedBox";
import { layoutParts } from "../generators/keepPlacement";
import { sketchPreviews } from "../generators/preview";
import { boardName } from "./boardNames";
import {
  type NoteMessage,
  type ParamSpec,
  Sketch,
  type SketchInputs,
  type TextFlattener,
} from "../generators/sketch";
import { t } from "../i18n";
import { builtinContext, type CADDocument, type FeatureInstance } from "../model/document";
import { varMap } from "../model/variables";
import type { PreviewShape } from "../view/overlay";
import { choiceLabel, generatorName, noteText, paramLabel, partNameText } from "./generatorLabels";
import { StorageKeys } from "../core/storageKeys";
import { makeDialogDraggable, restoreDialogPosition } from "./dialogDrag";
import { registerModal } from "./modal";
import { uiScaleFactor } from "./overlayPlacement";
import { toast } from "./toast";
import { CAM_TERMS } from "../cam/camTerms";
import { loadLibrary } from "../cam/toolLibrary";
import { getToolTypeLabel } from "./modelLabels";

interface BackdropEl extends HTMLElement {
  close: () => void;
}

/**
 * The editor for one parameter: a free-text field (a number or an expression)
 * for a measurement, a dropdown for a `choices` parameter. Both answer `.value`
 * as a string and both fire "input", so the read/re-probe paths treat them alike.
 */
type ParamInput = HTMLInputElement | HTMLSelectElement;

/**
 * Whether a generator parameter is a joint's fit gap: the total room a part gets
 * in its slot, which the project holds as Joint clearance (`fit`). Named
 * "jointClearance" by every built-in joint generator and, per docs/plugins.md,
 * by a plugin that wants the same. It was "clearance" until it was found to
 * mean half that in some generators (model/featureUpgrade.ts); the old name is
 * no longer bound, since a parameter called just "clearance" can be anything.
 */
export function isJointClearanceParam(name: string): boolean {
  return name === "jointClearance";
}

/** Host-side advisory warnings for the current parameter values. Conventions:
 *  a generator param named "thickness" is the joint/material thickness; a
 *  joint clearance ({@link isJointClearanceParam}) is the total fit gap. (Dialog-side because these
 *  need document knowledge — stock, machine kind — that the pure Sketch
 *  deliberately never sees.) */
export function dialogWarnings(
  specs: readonly ParamSpec[],
  params: Record<string, number>,
  doc: CADDocument,
  laser: LaserCut = { kerf: null, pockets: false },
): string[] {
  const warnings: string[] = [];

  if (specs.some((s) => s.name === "thickness")) {
    const t = params.thickness;
    if (Math.abs(t - doc.stockThickness) > 1e-3) {
      const shown = formatLengthWithUnit(t, doc.displayUnit);
      warnings.push(
        `Material thickness (${shown}) ≠ stock thickness (${formatLengthWithUnit(doc.stockThickness, doc.displayUnit)}) — joints sized for ${shown} material won't assemble as cut.`,
      );
    }
  }

  if (doc.isLaser) {
    if (laser.blind) warnings.push(t("generator.laserNoBlind"));
    else if (laser.recess) warnings.push(t("generator.laserNoRecess"));
    else if (laser.pockets) warnings.push(t("generator.laserNoPockets", { name: generatorName(closedBox) }));
    const joint = specs.some((s) => isJointClearanceParam(s.name));
    if (joint && laser.kerf === 0)
      warnings.push(t(laser.inToolpath ? "generator.laserNoKerfToolpath" : "generator.laserNoKerf"));
  }

  return warnings;
}

/** What {@link dialogWarnings} needs to know about how a laser will cut the part. */
export interface LaserCut {
  /**
   * The kerf the part's cuts make up for, 0 for none. Null when there is nothing
   * to say about it: no toolpath cuts the part yet.
   */
  kerf: number | null;
  /** That kerf is an existing toolpath's, set there and not in this dialog. */
  inToolpath?: boolean;
  /** The generator wants a pocket, which a beam cannot stop part way down to cut. */
  pockets: boolean;
  /** That pocket is a recess round a hole: the hole is still cut, and no box would do instead. */
  recess?: boolean;
  /** Every hole stops part way down, so nothing is cut at all. */
  blind?: boolean;
}

/**
 * The kerf to offer for a part inserted on a laser: what this job's cuts already
 * use, else what was typed last time, else 0 (not known, and said so).
 */
export function startingKerf(doc: CADDocument): number {
  const used = [...doc.operations].reverse().find((op) => op.type === "profile" && (op.kerfWidth ?? 0) > 0);
  if (used?.kerfWidth) return used.kerfWidth;
  try {
    const last = Number(localStorage.getItem(StorageKeys.laserKerf));
    return Number.isFinite(last) && last > 0 ? last : 0;
  } catch {
    return 0; // storage blocked: ask
  }
}

/** The kerf an existing feature is cut with: its loosest cut's, or null when nothing cuts it. */
function featureKerf(doc: CADDocument, feature: FeatureInstance): number | null {
  const ids = new Set(doc.groups.find((g) => g.id === feature.groupId)?.entityIds ?? []);
  const cuts = doc.operations.filter((op) => op.type === "profile" && op.entityIds.some((id) => ids.has(id)));
  return cuts.length ? Math.min(...cuts.map((op) => op.kerfWidth ?? 0)) : null;
}

/**
 * The formula a fresh insert seeds a parameter with, when the PROJECT already
 * knows the answer: a generator's "thickness" is the stock (`stock`), its
 * joint clearance the project's joint fit allowance (`fit`), a fixture table's
 * size the stock's (`ParamSpec.follows`).
 *
 * A formula, not a copy of today's number. A copy is what made a Finger-Joint
 * Box keep 17.6 mm fingers after the stock was changed to 12.1 mm ply: the
 * generator had its own thickness, typed in once, and nothing tied the two. A
 * bound parameter regenerates with the stock, like every other `paramExprs`
 * entry does when a variable changes.
 *
 * The clearance means the same on a laser. The beam's own width is not part of
 * it: the cut is moved over by half the kerf, so a part comes out the size it is
 * drawn and only the clearance is left between a finger and its slot.
 */
export function projectBinding(
  spec: ParamSpec,
  doc: CADDocument,
): { expr: string; mm: number } | null {
  if (spec.unit !== "len" || spec.choices) return null;
  if (spec.name === "thickness") return { expr: "stock", mm: doc.stockThickness };
  if (spec.follows) {
    // Not on a cylinder, which has neither keyword.
    const mm = builtinContext(doc)[spec.follows];
    return mm === null ? null : { expr: spec.follows, mm };
  }
  if (isJointClearanceParam(spec.name)) return { expr: "fit", mm: doc.fitAllowance };
  return null;
}

/** Keywords that ARE a project setting, so the hint can say where to change them. */
const PROJECT_KEYWORDS = new Set(["stock", "fit", "stockWidth", "stockHeight"]);

/** What a formula field comes to, e.g. "= 17.60 (Project Settings)"; null for a plain number. */
function exprValueHint(
  spec: ParamSpec,
  read: { mm: number; expr?: string },
  doc: CADDocument,
): string | null {
  if (read.expr === undefined) return null;
  const value =
    spec.unit === "len" ? formatLength(read.mm, doc.displayUnit) : String(Number(read.mm.toFixed(4)));
  const name = read.expr.trim();
  return PROJECT_KEYWORDS.has(name) || doc.boards.some((b) => b.id === name)
    ? t("generator.fromProject", { value })
    : t("generator.exprValue", { value });
}

/**
 * Read one field's text into an internal-mm value, plus the expression to store
 * when the text is a formula rather than a measurement. Returns null when the
 * text is neither.
 *
 * A LENGTH field tries `parseLength` FIRST — the same order dimEditor.ts uses,
 * and for the same reason: a bare "24" in an inch project means 609.6 mm, not
 * 24 mm. It also buys the suffix and fraction forms free, so `10mm` and `1/2"`
 * work in either document. Anything parseLength can't read falls through to the
 * expression evaluator, where bare numbers are already internal mm and are NOT
 * converted — that asymmetry is the repo-wide convention for parametric fields
 * (camBar's `paramRow` states it outright), not a local invention.
 *
 * Both the live re-probe and Apply go through here, so a value previewed on the
 * canvas and the value committed cannot disagree.
 */
function readParam(
  spec: ParamSpec,
  text: string,
  vm: Map<string, number>,
  unit: Unit,
  seed?: Seed,
): { mm: number; expr?: string } | null {
  // Untouched field → the value it already carried, not a re-parse of its own
  // rounded display text. See {@link Seed}.
  if (seed && text === seed.text) return { mm: seed.mm, expr: seed.expr };
  if (spec.unit === "len") {
    const len = parseLength(text, unit);
    if (len !== null) return { mm: len };
  } else if (isPlainNumber(text)) {
    return { mm: parseFloat(text) };
  }
  const v = evalExpr(text, vm);
  return v !== null && Number.isFinite(v) ? { mm: v, expr: text } : null;
}

/** A field's seed text: an expression verbatim, else the value in `unit`. */
function seedText(spec: ParamSpec, mm: number, expr: string | undefined, unit: Unit): string {
  if (expr !== undefined) return expr;
  return spec.unit === "len" ? formatLength(mm, unit) : String(mm);
}

/**
 * What a field was seeded with, so an UNTOUCHED field commits the value it
 * already had instead of a re-parse of its own display text.
 *
 * Without this, opening the dialog in an inch project and pressing Insert
 * rewrites every parameter the user never looked at: 160 mm renders as "6.299"
 * at inch precision and reads back as 159.9946. The drift is far below anything
 * machinable and it converges after one round trip rather than compounding —
 * but it is still a silent edit to a number nobody touched, and "I only changed
 * the width" should mean exactly that.
 */
interface Seed {
  text: string;
  mm: number;
  expr?: string;
  /** The generator's own starting value: re-asked, not kept, while untouched. */
  isDefault?: boolean;
}

export interface GeneratorDialogOptions {
  doc: CADDocument;
  pushHistory: () => void;
  gen: Generator;
  /** Edit this existing feature instead of inserting a new one. */
  editFeatureId?: string;
  /**
   * Runs after a fresh insert commits (fits the view) — not on edit. `offStock`
   * is the parts, as entity ids, when they would not all go on the stock.
   */
  onInserted?: (offStock: string[][]) => void;
  /**
   * Re-solve after a commit. Required, and separate from `onInserted` because
   * BOTH paths need it — insert and edit alike.
   *
   * Adding entities changes the variable count, and the solver's `dof` is read
   * straight off its LAST result. Without a solve here that result still
   * describes the document before the feature existed: on a new project it says
   * `variables = 0`, so `dof = 0`, and SelectTool refuses to drag the thing that
   * was just inserted — reporting "Fully constrained — edit a dimension or
   * remove a constraint" on a document with no constraints at all. Measured: a
   * finger-box inserts at dof 0 and moves 0 of its 9 entities; after a solve it
   * reads dof 136 and all 9 move together.
   *
   * The drawing tools have always called `ctx.solve()` themselves; this dialog
   * was the one commit path that didn't.
   */
  solve: () => void;
  /**
   * Live ghost preview sink (flipDialog precedent): called with the probe's
   * shapes on open and on every debounced edit, and with null when the dialog
   * closes. When provided, the dialog uses the non-dimming "peek" backdrop and
   * docks to the side so the canvas stays visible behind it.
   */
  onPreview?: (shapes: PreviewShape[] | null) => void;
  /** Passed through to the probe run and to the commit (runGenerator/regenerateFeature)
   *  calls; only matters for a generator that uses `Sketch.textToPath`. */
  flatten?: TextFlattener;
}

/**
 * Open the dialog for `opts.gen`. If `opts.editFeatureId` is given, the dialog
 * edits that existing feature (fields seed from its stored params/exprs, Apply
 * regenerates); otherwise it inserts a new feature.
 *
 * A plugin generator answers from runs made in its sandbox (see
 * `Generator.prepare`), so for one the dialog first waits for the run its
 * opening probe needs, and says so if the plugin fails rather than opening a
 * dialog with no fields.
 */
export function openGeneratorDialog(opts: GeneratorDialogOptions): void {
  if (!opts.gen.prepare) {
    openReadyDialog(opts);
    return;
  }
  const inputs = probeInputs(opts.doc, openingParams(opts));
  void prepareGenerator(opts.gen, inputs).then(() => {
    try {
      opts.gen.build(new Sketch(inputs));
    } catch (e) {
      toast(t("plugins.runFailed", { name: generatorName(opts.gen), message: (e as Error).message }));
      return;
    }
    openReadyDialog(opts);
  });
}

/** The params the opening probe runs with: the feature's when editing, else defaults. */
function openingParams(opts: GeneratorDialogOptions): Record<string, number> {
  const f = opts.editFeatureId ? opts.doc.features.find((x) => x.id === opts.editFeatureId) : undefined;
  return f ? { ...f.params } : {};
}

/** A probe run's inputs. The flattener is not one: plugins cannot use it. */
function probeInputs(doc: CADDocument, params: Record<string, number>): SketchInputs {
  return { params, stock: stockDatum(doc), displayUnit: doc.displayUnit };
}

function openReadyDialog(opts: GeneratorDialogOptions): void {
  const { doc, pushHistory, gen, editFeatureId, onInserted } = opts;
  const editing: FeatureInstance | null = editFeatureId
    ? (doc.features.find((f) => f.id === editFeatureId) ?? null)
    : null;
  const initial: Record<string, number> = editing ? { ...editing.params } : {};

  // Probe run: discover the parameter specs without committing anything.
  const probe = new Sketch({
    params: editing ? initial : partParams(doc, gen),
    flatten: opts.flatten ?? (() => []),
    stock: stockDatum(doc),
    displayUnit: doc.displayUnit,
  });
  gen.build(probe);
  // The size of the part it goes on is measured, not asked.
  const askedBy = (s: Sketch): ParamSpec[] => s.params.filter((p) => !p.fromPart);
  let specs: ParamSpec[] = askedBy(probe);

  // close() is the single funnel for Cancel, Apply, and Escape — the preview
  // must clear no matter how the dialog goes away, INCLUDING a debounced
  // re-probe still pending when the dialog closes (it would fire after the
  // null and resurrect the ghost).
  let reprobeTimer: number | undefined;
  const backdrop = makeBackdrop(() => {
    window.clearTimeout(reprobeTimer);
    opts.onPreview?.(null);
  });
  if (opts.onPreview) backdrop.classList.add("tp-backdrop--peek");
  const dialog = makeDialog(
    backdrop,
    editing ? t("generator.editTitle", { name: generatorName(gen) }) : generatorName(gen),
  );
  const body = dialog.querySelector(".tp-dialog-body") as HTMLElement;

  const inputs = new Map<string, ParamInput>();
  const seeds = new Map<string, Seed>();
  const valueHints = new Map<string, { value: HTMLElement; range?: HTMLElement }>();
  const rows = new Map<string, HTMLElement>();
  const fieldsEl = document.createElement("div");
  fieldsEl.className = "gen-fields";
  fieldsEl.style.display = "contents"; // the body lays the fields out itself
  body.appendChild(fieldsEl);

  const makeRow = (spec: ParamSpec): HTMLElement => {
    // Editing always seeds from the stored feature (unchanged). A fresh insert
    // seeds the material thickness and the joint clearance from the PROJECT,
    // as formulas rather than copies (see projectBinding).
    const bound = editing ? null : projectBinding(spec, doc);
    const stored = editing !== null && spec.name in editing.params;
    const expr = stored ? editing.paramExprs?.[spec.name] : bound?.expr;
    const mm = bound ? bound.mm : spec.value;
    const text = seedText(spec, mm, expr, doc.displayUnit);
    // Nobody has chosen this value, the user or the project: it is only what the
    // generator starts at, and may start elsewhere once another field changes.
    // Nor has anyone chosen a looked-up size that is still the one looked up.
    const looked = spec.fromTable === true && Math.abs(mm - spec.def) < 1e-9;
    const isDefault = (!stored || looked) && expr === undefined;
    seeds.set(spec.name, { text, mm, expr, isDefault });
    const field = addField(spec, text, doc.displayUnit, gen.id);
    inputs.set(spec.name, field.input);
    if (field.valueHint) valueHints.set(spec.name, { value: field.valueHint, range: field.rangeHint });
    field.input.addEventListener("input", () => {
      window.clearTimeout(reprobeTimer);
      reprobeTimer = window.setTimeout(reprobe, 150);
    });
    return field.row;
  };

  /**
   * Show the fields the generator asks for now. Some questions only apply once
   * another is answered (a T-track's place, once there is a track), and the
   * generator declares those only then. A field that goes away keeps what was
   * typed in it, for when it comes back. The rows that stay are not touched, so
   * the one being typed in keeps its focus and its caret.
   */
  const syncFields = (now: ParamSpec[]): void => {
    specs = now;
    const names = new Set(now.map((s) => s.name));
    for (const [name, row] of rows) if (!names.has(name)) row.remove();
    let next: ChildNode | null = fieldsEl.firstChild;
    for (const spec of now) {
      let row = rows.get(spec.name);
      if (!row) {
        row = makeRow(spec);
        rows.set(spec.name, row);
      } else {
        followDefault(spec);
      }
      if (row === next) next = next.nextSibling;
      else fieldsEl.insertBefore(row, next);
    }
  };

  /** An untouched default shows what the generator would start at NOW, as does its range. */
  const followDefault = (spec: ParamSpec): void => {
    const input = inputs.get(spec.name)!;
    const seed = seeds.get(spec.name)!;
    if (isUntouchedDefault(spec.name)) {
      const text = seedText(spec, spec.value, undefined, doc.displayUnit);
      seeds.set(spec.name, { ...seed, text, mm: spec.value });
      if (input.value !== text) input.value = text;
    }
    const range = valueHints.get(spec.name)?.range;
    if (range) range.textContent = rangeHint(spec, doc.displayUnit);
  };

  const isUntouchedDefault = (name: string): boolean => {
    const seed = seeds.get(name);
    return seed?.isDefault === true && inputs.get(name)?.value.trim() === seed.text;
  };

  // Advisory generator notes (e.g. the gear's undercut warning). Notes depend
  // on the parameter VALUES, so they re-render from a fresh probe on edit.
  const notesEl = document.createElement("div");
  notesEl.style.cssText =
    "opacity:.7;font-size:11px;margin-top:6px;max-width:260px;white-space:pre-line";
  body.appendChild(notesEl);
  const renderNotes = (notes: readonly NoteMessage[]): void => {
    notesEl.textContent = notes.map((n) => `ⓘ ${noteText(n)}`).join("\n");
    notesEl.style.display = notes.length ? "" : "none";
  };

  // Host-side advisory warnings (M2 thickness-vs-stock, M5 laser kerf) — a
  // separate element from notesEl because these need per-line color and
  // notesEl is a single textContent block.
  const warnEl = document.createElement("div");
  warnEl.style.cssText =
    "opacity:.7;font-size:11px;margin-top:6px;max-width:260px;white-space:pre-line;color:#e0a555";
  body.appendChild(warnEl);
  const renderWarnings = (warnings: string[]): void => {
    warnEl.textContent = warnings.map((w) => `Warning · ${w}`).join("\n");
    warnEl.style.display = warnings.length ? "" : "none";
  };

  // Offer the generator's suggested toolpaths (default on). Edit never re-creates
  // one — after insert they belong to the user — so there the offer shows only while
  // the sizes typed bring a cut the part did not have: finger joints made rabbets.
  let opsCheck: HTMLInputElement | null = null;
  let showNewCuts: (p: Sketch) => void = () => {};
  if (editing ? !doc.isLaser && !doc.isTufting : probe.opSuggestions.length > 0) {
    const row = document.createElement("div");
    row.className = "tp-field";
    const label = document.createElement("label");
    label.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer";
    label.title = t("generator.createToolpathsTip");
    opsCheck = document.createElement("input");
    opsCheck.type = "checkbox";
    opsCheck.checked = true;
    label.appendChild(opsCheck);
    label.appendChild(document.createTextNode(t("generator.createToolpaths")));
    row.appendChild(label);
    body.appendChild(row);
    if (editing) {
      const ids = new Set(doc.groups.find((g) => g.id === editing.groupId)?.entityIds);
      row.style.display = "none";
      showNewCuts = (p) => {
        row.style.display = newCuts(doc, ids, probe, p).length > 0 ? "" : "none";
      };
    }
  }

  // On a laser the created cuts also need the beam's width, or every joint comes
  // out loose by it. Only with toolpaths to put it on: an existing part's kerf is
  // its toolpath's, and is set there.
  let kerfInput: HTMLInputElement | null = null;
  let kerfSeed = { text: "", mm: 0 };
  if (!editing && opsCheck && doc.isLaser && probe.opSuggestions.some((o) => o.kind.startsWith("profile"))) {
    const mm = startingKerf(doc);
    kerfSeed = { mm, text: formatLength(mm, doc.displayUnit) };
    const row = document.createElement("div");
    row.className = "tp-field gen-kerf";
    const label = document.createElement("label");
    label.textContent = t("toolpath.kerf", { unit: doc.displayUnit });
    label.title = CAM_TERMS.kerf;
    kerfInput = document.createElement("input");
    kerfInput.type = "text";
    kerfInput.className = "dim";
    kerfInput.style.width = "90px";
    kerfInput.value = kerfSeed.text;
    kerfInput.title = CAM_TERMS.kerf;
    row.append(label, kerfInput);
    body.appendChild(row);
    kerfInput.addEventListener("input", () => {
      window.clearTimeout(reprobeTimer);
      reprobeTimer = window.setTimeout(reprobe, 150);
    });
    opsCheck.addEventListener("change", () => {
      row.style.display = opsCheck?.checked ? "" : "none";
      reprobe();
    });
  }
  /** The kerf typed, in mm; null when the field does not hold one. */
  const readKerf = (): number | null => {
    if (!kerfInput) return 0;
    const text = kerfInput.value.trim();
    if (text === kerfSeed.text) return kerfSeed.mm; // not its own rounded display text
    const mm = parseLength(text, doc.displayUnit);
    return mm !== null && mm >= 0 ? mm : null;
  };
  const laserCut = (p: Sketch): LaserCut => ({
    pockets: p.opSuggestions.some((o) => o.kind === "pocket"),
    recess: gen.placement === "part",
    blind: p.laidFromCorner,
    inToolpath: editing !== null,
    kerf: editing ? featureKerf(doc, editing) : kerfInput && opsCheck?.checked ? readKerf() : null,
  });

  /**
   * Best-effort params from the current field texts (invalid → declared default).
   * An untouched default is left out, so the generator answers for it.
   */
  const currentParams = (): Record<string, number> => {
    const vm = varMap(doc.variables, builtinContext(doc));
    const out: Record<string, number> = {};
    for (const spec of specs) {
      if (isUntouchedDefault(spec.name)) continue;
      const text = inputs.get(spec.name)!.value.trim();
      const read = readParam(spec, text, vm, doc.displayUnit, seeds.get(spec.name));
      out[spec.name] = read ? read.mm : spec.def;
      const hint = valueHints.get(spec.name);
      if (hint) {
        // A formula says what it follows but not what it comes to; "stock"
        // beside a thickness is only useful with the number next to it.
        // It takes the range hint's place: the dialog docks narrow beside the
        // canvas, and the two side by side pushed the range off its edge.
        const shown = read?.expr !== undefined ? exprValueHint(spec, read, doc) : null;
        hint.value.textContent = shown ?? "";
        hint.value.style.display = shown ? "" : "none";
        hint.value.parentElement?.classList.toggle("gen-shows-value", shown !== null);
        if (hint.range) hint.range.style.display = shown ? "none" : "";
      }
    }
    return out;
  };

  // Debounced re-probe while typing: refreshes the fields, the notes and the live
  // canvas ghost against the values as currently entered. The ghost sits where a
  // commit would place the part: nowhere at all for a stock-placed generator
  // (it drew itself on the blank already), the stored offset when editing,
  // `insertPlacement` for a fresh insert. Getting this wrong is worse than no
  // preview — a clamp ghost drawn at the work-area centre would show it holding
  // the middle of the part. (reprobeTimer is declared beside the close funnel
  // above, which cancels it.)
  // A plugin generator's run for the new values is asynchronous; when several
  // edits overlap, only the latest one's result may draw.
  let probeSeq = 0;
  const reprobe = (): void => {
    // Measured each time: the part can be another one, or have another size, by now.
    const params = { ...currentParams(), ...partParams(doc, gen, editing ?? undefined) };
    if (gen.prepare) {
      const seq = ++probeSeq;
      void prepareGenerator(gen, probeInputs(doc, params)).then(() => {
        if (seq === probeSeq && backdrop.isConnected) showProbe(params);
      });
      return;
    }
    showProbe(params);
  };
  const showProbe = (params: Record<string, number>): void => {
    const p = new Sketch({
      params,
      flatten: opts.flatten ?? (() => []),
      stock: stockDatum(doc),
      displayUnit: doc.displayUnit,
    });
    // Synchronous, and re-run on every debounced edit — so if a generator is
    // what freezes the tab while its options are being changed, this names it.
    try {
      measure(`generator:reprobe:${gen.id}`, () => gen.build(p));
    } catch (e) {
      // Only a plugin gets here: a built-in that throws on its own values is a
      // bug to surface loudly, but a plugin's failure is its author's message,
      // shown where the values that caused it are being typed.
      if (!gen.prepare) throw e;
      renderNotes([{ text: t("plugins.runFailedShort", { message: (e as Error).message }) }]);
      opts.onPreview?.(null);
      return;
    }
    const asked = new Set(specs.map((s) => s.name));
    syncFields(askedBy(p));
    // A field that has just appeared may be one the project answers (`stock`,
    // `fit`) rather than the generator, so what was built is not what it says.
    // Ask once more; a second round adds nothing new, so this ends.
    if (specs.some((s) => !asked.has(s.name) && seeds.get(s.name)?.expr !== undefined)) {
      reprobe();
      return;
    }
    const put = editing ? null : insertPlacement(doc, gen, p);
    const added = put?.boards?.filter((b) => !doc.boards.some((have) => have.id === b.id)) ?? [];
    renderNotes([
      ...p.noteMessages,
      ...added.map((b) => ({ text: t("boards.dialogNote", { board: boardName(doc, b) }) })),
      ...(put?.onPart === false
        ? [{ text: t(p.laidFromCorner ? "generator.noPartEdge" : "generator.noPart") }]
        : []),
      ...(put?.crowds ? [{ text: t("generator.crowdsPart") }] : []),
      ...(put?.onPart === "turned" ? [{ text: t("generator.turnedPart") }] : []),
      ...(put?.onPart === "past" ? [{ text: t("generator.pastPart") }] : []),
    ]);
    renderWarnings(dialogWarnings(specs, effectiveParams(p), doc, laserCut(p)));
    showNewCuts(p);
    if (opts.onPreview) {
      if (editing || !put) {
        const there = gen.placement === "stock" || (editing !== null && moveWithFeature(doc, editing, p));
        const offset = there ? { x: 0, y: 0 } : (editing?.offset ?? { x: 0, y: 0 });
        opts.onPreview(sketchPreviews(p, offset));
      } else {
        const { moves } = put;
        for (let i = 0; i < moves.length; i++) p.entities[i].translate(moves[i]);
        opts.onPreview(sketchPreviews(p, { x: 0, y: 0 }));
      }
    }
  };
  syncFields(specs);
  // Initial render on open: notes/warnings must reflect the SEEDED field
  // values (e.g. thickness seeded from stock above), not the probe's raw
  // defaults, so this always runs; the ghost preview itself is still gated
  // on opts.onPreview inside reprobe().
  reprobe();

  const { cancelBtn, applyBtn } = addFooter(
    dialog,
    backdrop,
    editing ? t("generator.update") : t("generator.insert"),
    () => {
      if (!gen.prepare) return commit();
      // A plugin generator: have the run for exactly the committed values,
      // and check it succeeded, BEFORE the undo step is taken — then commit.
      const read = readAll();
      if (!read) return false;
      const params = editing ? { ...editing.params, ...read.params } : read.params;
      const inputs = probeInputs(doc, params);
      applyBtn.disabled = true;
      void prepareGenerator(gen, inputs).then(() => {
        applyBtn.disabled = false;
        if (!backdrop.isConnected) return;
        try {
          gen.build(new Sketch(inputs));
        } catch (e) {
          toast(t("plugins.runFailed", { name: generatorName(gen), message: (e as Error).message }));
          return;
        }
        if (commit()) backdrop.close();
      });
      return false;
    },
  );

  /** Every field read for a commit, or null after flagging the first bad one. */
  function readAll(): { params: Record<string, number>; paramExprs: Record<string, string> } | null {
    // A change typed less than a moment ago may still be waiting to add or
    // remove fields. (A plugin's run is asynchronous; it commits what it shows.)
    if (!gen.prepare && reprobeTimer !== undefined) {
      window.clearTimeout(reprobeTimer);
      reprobeTimer = undefined;
      reprobe();
    }
    const vm = varMap(doc.variables, builtinContext(doc));
    const params: Record<string, number> = {};
    const paramExprs: Record<string, string> = {};
    for (const spec of specs) {
      if (isUntouchedDefault(spec.name)) {
        // The feature has last time's figure, which would otherwise be used again.
        if (editing && spec.fromTable) params[spec.name] = spec.value;
        continue;
      }
      const inp = inputs.get(spec.name)!;
      const read = readParam(spec, inp.value.trim(), vm, doc.displayUnit, seeds.get(spec.name));
      if (read === null) {
        flashInvalid(inp);
        inp.focus();
        // The red outline is gone in a second and says nothing about why.
        toast(t("generator.cantRead", { text: inp.value.trim(), label: paramLabel(gen.id, spec) }), 7000);
        return null;
      }
      params[spec.name] = read.mm;
      if (read.expr !== undefined) paramExprs[spec.name] = read.expr;
    }
    return { params, paramExprs };
  }

  /** Read the fields and commit: insert, or regenerate the feature being edited. */
  function commit(): boolean {
    const read = readAll();
    if (!read) return false; // stays open, nothing committed
    const { params, paramExprs } = read;
    if (!gen.prepare) {
      // Before the undo step: values there is no part at change nothing.
      const check = new Sketch({
        ...probeInputs(doc, editing ? { ...editing.params, ...params } : params),
        flatten: opts.flatten ?? (() => []),
      });
      gen.build(check);
      if (check.refused) {
        renderNotes(check.noteMessages);
        toast(noteText(check.refused), 7000);
        return false;
      }
    }
    const kerfWidth = kerfInput && opsCheck?.checked ? readKerf() : 0;
    if (kerfWidth === null) {
      flashInvalid(kerfInput!);
      kerfInput!.focus();
      return false;
    }
    if (kerfWidth > 0) {
      try {
        localStorage.setItem(StorageKeys.laserKerf, String(kerfWidth));
      } catch {
        /* storage blocked: asked again next time */
      }
    }

    pushHistory();
    if (editing) {
      // A shrink (e.g. gear bore → 0) can strip an op's last entity via
      // pruneReferences — say so instead of leaving a silent no-op toolpath.
      const hadGeometry = new Set(
        doc.operations
          .filter((op) => op.entityIds.length > 0 || (op.regions?.length ?? 0) > 0)
          .map((op) => op.id),
      );
      const had = new Set(doc.groups.find((g) => g.id === editing.groupId)?.entityIds);
      const wasCut = doc.operations.some((op) => op.entityIds.some((id) => had.has(id)));
      const createOps = opsCheck?.checked ?? false;
      const updated = measure(`generator:update:${gen.id}`, () =>
        regenerateFeature(doc, editing.id, params, {
          flatten: opts.flatten,
          paramExprs,
          partName: partNameText,
          createOps,
          library: createOps ? loadLibrary() : undefined,
        }),
      );
      for (const op of doc.operations) {
        if (hadGeometry.has(op.id) && op.entityIds.length === 0 && !(op.regions?.length ?? 0)) {
          toast(t("generator.lostGeometry", { name: op.name }));
        }
      }
      // A new cut whose toolpath was not wanted, on a part that is cut.
      const isNew = (name: string) => !probe.opSuggestions.some((o) => o.name === name);
      const cut = new Set(doc.operations.flatMap((op) => op.entityIds));
      const uncut = (updated?.sketch.opSuggestions ?? []).filter(
        (o) => isNew(o.name) && !o.targets.some((h) => cut.has(h.id)),
      );
      if (wasCut && uncut.length > 0 && !doc.isLaser) toast(t("generator.newUncut"), 7000);
    } else {
      const createOps = opsCheck?.checked ?? false;
      const inserted = measure(`generator:insert:${gen.id}`, () =>
        runGenerator(doc, gen, params, {
          flatten: opts.flatten,
          paramExprs,
          createOps,
          // The toolpaths cut with your tools (cam/toolPick.ts).
          library: createOps ? loadLibrary() : undefined,
          kerfWidth,
          partName: partNameText,
        }),
      );
      // A toolpath nothing in the library fits keeps the generator's own cutter.
      // That is a tool that exists nowhere but in this job, so say which.
      const invented = doc.isLaser || doc.isTufting ? [] : inserted.operations.filter((op) => !op.toolId);
      if (invented.length > 0) {
        const list = invented
          .map((op) => `${op.name}: ${getToolTypeLabel(op.toolType)} ⌀${formatLengthWithUnit(op.diameter, doc.displayUnit)}`)
          .join("; ");
        toast(t("generator.toolNotInLibrary", { list }), 9000);
      }
      const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
      const ids = inserted.group.entityIds;
      const offStock = inserted.fits
        ? []
        : layoutParts(ids.map((id) => byId.get(id)!)).map((p) => p.members.map((i) => ids[i]));
      // What went on a part is placed next, by its distance from the part's edges.
      if (gen.placement === "part") {
        for (const e of doc.entities) e.selected = ids.includes(e.id);
      }
      onInserted?.(offStock);
    }
    // AFTER both paths, before returning. The feature has changed the variable
    // count, and everything that gates on `dof` — dragging most of all — reads
    // the solver's last result. Leaving it stale makes a freshly inserted
    // feature immovable and blames a constraint that isn't there.
    opts.solve();
    return true;
  }

  // Enter submits from any field except when the Cancel button holds focus
  // (Escape is handled globally by the modal manager) — precedent:
  // newProjectDialog.ts.
  dialog.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && document.activeElement !== cancelBtn) applyBtn.click();
  });

  document.body.appendChild(backdrop);
  // Back where the person last dragged it, if anywhere: these dialogs preview on the
  // canvas, and the spot that keeps the drawing in view is theirs to choose.
  if (restoreDialogPosition(dialog, StorageKeys.generatorDialogPosition)) fitBelowTop(dialog);
  const first = inputs.values().next().value;
  // Synchronously — a deferred focus steals typed input (see ui/modal.ts).
  if (first) first.focus();
}

// --- validation helpers ------------------------------------------------------

/** Same convention as patternDialogs.ts: a bare numeric literal, not an expression. */
function isPlainNumber(s: string): boolean {
  return Number.isFinite(parseFloat(s.trim())) && Number.isNaN(Number(s.trim())) === false;
}

/** Flash a field's outline red for ~800ms (mirrors dimEditor.ts's flash idiom). */
function flashInvalid(input: ParamInput): void {
  input.style.outline = "2px solid #e05555";
  input.style.outlineOffset = "-1px";
  setTimeout(() => {
    input.style.outline = "";
    input.style.outlineOffset = "";
  }, 800);
}

// --- DOM helpers -----------------------------------------------------------

function makeBackdrop(onClose?: () => void): BackdropEl {
  let unregister: () => void = () => {};
  const el = Object.assign(document.createElement("div"), {
    close: () => {
      unregister();
      el.remove();
      onClose?.();
    },
  }) as BackdropEl;
  el.className = "tp-backdrop";
  // Backdrop click-to-close is inert under the --peek variant (pointer-events:
  // none lets clicks reach the canvas instead); Escape and Cancel still close.
  el.addEventListener("click", (e) => {
    if (e.target === el) el.close();
  });
  unregister = registerModal(el, el.close);
  return el;
}

/**
 * Once moved, the dialog's height follows its top edge, so a dialog dropped low
 * scrolls its fields instead of running off the bottom of the window.
 */
function fitBelowTop(dialog: HTMLElement): void {
  const top = parseFloat(dialog.style.top);
  if (!Number.isFinite(top)) return;
  const winH = window.innerHeight / uiScaleFactor();
  dialog.style.maxHeight = `${Math.max(160, winH - top - 12)}px`;
}

function makeDialog(backdrop: HTMLElement, title: string): HTMLElement {
  const dialog = document.createElement("div");
  dialog.className = "tp-dialog";
  dialog.style.width = "300px";
  dialog.addEventListener("click", (e) => e.stopPropagation());

  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  const h3 = document.createElement("h3");
  h3.textContent = title;
  hdr.appendChild(h3);
  dialog.appendChild(hdr);
  // Movable by its title, like every floating panel in Fusion or LightBurn, and it
  // remembers where it was put (shared by every generator: one panel, one place).
  makeDialogDraggable(dialog, hdr, () => fitBelowTop(dialog), StorageKeys.generatorDialogPosition);

  const bodyEl = document.createElement("div");
  bodyEl.className = "tp-dialog-body";
  dialog.appendChild(bodyEl);

  backdrop.appendChild(dialog);
  return dialog;
}

/** "min 2" / "max 30" / "2–30" (both), or null when the spec has neither bound. */
/** The declared range, in the unit the field is being edited in — a "min 0.5"
 *  hint beside a field showing inches would otherwise be a mm number. */
function rangeHint(spec: ParamSpec, unit: Unit): string | null {
  const n = (mm: number): string => (spec.unit === "len" ? formatLength(mm, unit) : String(mm));
  if (spec.min !== undefined && spec.max !== undefined) return `${n(spec.min)}–${n(spec.max)}`;
  if (spec.min !== undefined) return `min ${n(spec.min)}`;
  if (spec.max !== undefined) return `max ${n(spec.max)}`;
  return null;
}

/** Length in Latin letters: a Chinese or Japanese character is two wide. */
const textWidth = (s: string): number =>
  [...s].reduce((n, ch) => n + (ch.codePointAt(0)! >= 0x2e80 ? 2 : 1), 0);

function addField(
  spec: ParamSpec,
  seed: string,
  unit: Unit,
  genId: string,
): { row: HTMLElement; input: ParamInput; valueHint?: HTMLElement; rangeHint?: HTMLElement } {
  const g = document.createElement("div");
  g.className = "tp-field";
  const l = document.createElement("label");
  // The unit rides on the LABEL rather than being baked into the generator's
  // text, so one label reads correctly in both kinds of document — and a
  // generator can no longer hardcode a "(mm)" that an inch project contradicts.
  const base = paramLabel(genId, spec);
  l.textContent = spec.unit === "len" ? `${base} (${unit})` : base;
  g.appendChild(l);

  // A choice parameter is a dropdown of named values. It takes no expression and
  // has no range, so the free-text field and its "1–4" hint would both be lies.
  if (spec.choices) {
    const sel = document.createElement("select");
    sel.className = "unit";
    for (const c of spec.choices) {
      const o = document.createElement("option");
      o.value = String(c.value);
      o.textContent = choiceLabel(genId, spec, c);
      sel.appendChild(o);
    }
    // A seed that isn't one of the choices (a hand-edited file, a renamed
    // option) would leave the select on its first entry while the stored value
    // said otherwise; fall back to the declared value so field and feature agree.
    sel.value = spec.choices.some((c) => String(c.value) === seed) ? seed : String(spec.value);
    // Cut short, "One along the front edge" and "One along the back edge" read the
    // same. Beside the label there is room for about 16 characters.
    if ([...sel.options].some((o) => textWidth(o.text) > 16)) g.classList.add("tp-stacked");
    g.appendChild(sel);
    return { row: g, input: sel };
  }

  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "dim";
  inp.value = seed;
  inp.style.width = "90px";
  g.appendChild(inp);
  // Filled by the live re-probe while the field holds a formula.
  const valueHint = document.createElement("span");
  valueHint.className = "gen-expr-value";
  valueHint.style.cssText = "opacity:.75;font-size:11px;display:none";
  g.appendChild(valueHint);
  const hint = rangeHint(spec, unit);
  let range: HTMLElement | undefined;
  if (hint) {
    range = document.createElement("span");
    range.className = "gen-range-hint";
    range.textContent = hint;
    range.style.cssText = "opacity:.6;font-size:11px;margin-left:6px";
    g.appendChild(range);
  }
  return { row: g, input: inp, valueHint, rangeHint: range };
}

function addFooter(
  dialog: HTMLElement,
  backdrop: BackdropEl,
  applyLabel: string,
  onApply: () => boolean,
): { cancelBtn: HTMLButtonElement; applyBtn: HTMLButtonElement } {
  const ftr = document.createElement("div");
  ftr.className = "tp-dialog-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = t("common.cancel");
  cancelBtn.addEventListener("click", () => backdrop.close());

  const applyBtn = document.createElement("button");
  applyBtn.className = "btn tp-apply-btn";
  applyBtn.textContent = applyLabel;
  applyBtn.addEventListener("click", () => {
    if (onApply()) backdrop.close();
  });

  ftr.appendChild(cancelBtn);
  ftr.appendChild(applyBtn);
  dialog.appendChild(ftr);

  return { cancelBtn, applyBtn };
}
