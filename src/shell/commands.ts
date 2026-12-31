/**
 * The editing commands — one row each, holding every fact a surface needs to
 * offer one: its label, its key binding, whether it is shown, whether it can
 * run right now, and what it does.
 *
 * This is the move `tools/shortcuts.ts` already made for the TOOL table, for
 * the same reason. The editing command set was written down four times — the
 * real bindings in `App.onKeyDown`, label+caption+availability in
 * `App.onContextMenu`, label+caption in `ui/editMenu.ts`, and a hand-typed
 * caption list in `ui/shortcutOverlay.ts` — with nothing making the copies
 * agree. The overlay's own header comment named the cause: those rows were
 * hand-written "because those bindings live in app.ts".
 *
 * Three classes of drift had already arrived, and this table is shaped to make
 * each unrepresentable:
 *
 *  - **A caption that disagrees with the key.** Captions are RENDERED from the
 *    binding ({@link captionShort}, {@link captionLong}), so `^⇧J` and
 *    `Ctrl+Shift+J` are two views of one fact rather than two typed strings.
 *  - **Available here, silently dead there.** One {@link EditCommand.enabled}
 *    predicate that every surface consults, and one {@link runCommand} that
 *    reports a refusal. The Edit menu offered Paste with an empty clipboard and
 *    Copy/Cut/Duplicate/Delete with nothing selected — each a no-op that said
 *    nothing — while the context menu greyed or hid the very same commands.
 *  - **Present in one menu, missing from the other.** Both menu layouts are
 *    declared at the foot of this file, so what one offers and the other does
 *    not is visible side by side instead of being an absence in a far-away
 *    file — and a test cross-checks each against the table.
 *
 * Commands whose work is self-contained run here. The few that need machinery
 * `App` genuinely owns — closing the inline editors before a delete and its
 * async toolpath confirm, the viewport — call back through
 * {@link CommandContext}.
 */

import { selectionBounds } from "../core/transform";
import { dist, sub, type Vec2 } from "../core/vec2";
import { findFeatureForEntities, findGenerator } from "../generators/index";
import { t, tPlural } from "../i18n";
import {
  captureBlockTree,
  enterBlockEdit,
  exitBlockEdit,
  listBlocks,
  saveBlock,
} from "../model/blockLibrary";
import { blockSubtreeEntityIds, dofRootOf, selectionBlockOf } from "../model/blockTree";
import { type CADDocument, type GroupDef, ORIGIN_ENTITY_ID } from "../model/document";
import { ArcEntity, RasterImageEntity, toggleConstruction } from "../model/entities";
import { uniqueId } from "../model/ids";
import { constraintJacobianRankChange } from "../solver/solver";
import { withMod } from "./platformKeys";
import { type BooleanOp, booleanSelected } from "../tools/booleanCommand";
import { type CenterAxis, canCenter, planCenter } from "../tools/centerCommand";
import { explodeSelected } from "../tools/explodeCommand";
import { joinSelected } from "../tools/joinCommand";
import {
  applyFitPlan,
  defaultStockMarginMM,
  moveSelectionBy,
  planAlignSelectionToStock,
  planFitSelectionToStock,
} from "../tools/stockPlacement";
import { isReversibleEntity, reverseSelected } from "../tools/reverseCommand";
import { openBlockLibraryDialog } from "../ui/blockLibraryDialog";
import { openGeneratorDialog } from "../ui/generatorDialog";
import { copyCutList, partRows } from "../ui/cutList";
import { type PartInfo, type PartRow, partAt } from "../cam/parts";
import { engraveNames } from "../ui/partLabelsAction";
import { featureGeneratorName, generatorName } from "../ui/generatorLabels";
import { openImageTraceDialog } from "../ui/imageTraceDialog";
import { promptDialog } from "../ui/modal";
import {
  openCircularPatternDialog,
  openHexPatternDialog,
  openLinearPatternDialog,
} from "../ui/patternDialogs";
import { openRenestDialog } from "../ui/nestDialog";
import { toast } from "../ui/toast";
import type { PreviewShape } from "../view/overlay";
import type { Clipboard } from "./clipboard";
import {
  curveUnderPointer,
  deleteSelectedNodes,
  insertNodeUnderPointer,
  selectedNodes,
  setSelectedNodesSmooth,
  setSelectedNodesSymmetric,
} from "./nodeCommands";

/**
 * A key binding, as data rather than as a caption.
 *
 * `ctrl` means Ctrl **or** Cmd: this app has never distinguished them, and a
 * binding that did would need to know the platform to render itself.
 */
export interface KeyBinding {
  /** `KeyboardEvent.key`, lowercased for letters ("c", "j", "Delete"). */
  key: string;
  ctrl?: boolean;
  shift?: boolean;
}

/** Where a command is offered; see the layouts at the foot of this file. */
export type CommandSurface = "edit-menu" | "context-menu";

/** A menu separator in a layout. */
export const SEP = "---" as const;
export type LayoutEntry = string | typeof SEP;

export interface CommandContext {
  readonly doc: CADDocument;
  readonly clipboard: Clipboard;

  /**
   * Where the gesture that invoked the command happened, when it had a
   * position. Set by the context menu, so Paste lands under the cursor; absent
   * from the keyboard and the Edit menu.
   */
  readonly pointerWorld?: Vec2;

  pushHistory(): void;
  undo(): void;
  solve(): void;
  /** Whether the last committed solve converged; null before the first solve. */
  lastSolveConverged(): boolean | null;

  /** Tell the user something — a refusal, or what just happened. */
  flash(msg: string): void;

  staleCount(): number;
  regenerateStalePatterns(): void;

  /**
   * Delete the selection. Stays with `App`: it closes the inline editors first
   * and may await a confirm when a toolpath references what is being deleted.
   */
  deleteSelection(): void;

  fitView(): void;
  /**
   * Zoom to the selected geometry alone.
   *
   * Separate from {@link fitView} on purpose. A single key that fits the
   * selection when there is one and everything when there is not would be one
   * fewer binding and one more control whose meaning depends on state — and
   * "why did that zoom somewhere else" is a worse failure than an extra row.
   */
  fitSelection(): void;

  /**
   * The dialog preview ghost, which the renderer owns. `hiddenIds` names the
   * entities the ghost stands in for; they are hidden while it is up.
   */
  /** Ask which of these to cut again on its own, and on what piece. */
  cutPart(row: PartRow, part: PartInfo): void;

  previewSink(shapes: PreviewShape[] | null, hiddenIds?: ReadonlySet<string>): void;
}

export interface EditCommand {
  id: string;

  /** Canonical label. A function where it depends on what is selected. */
  label: string | ((ctx: CommandContext) => string);

  /**
   * Label for a top-level menu, where the canonical one would be ambiguous:
   * "Edit → Delete" does not say what it deletes, while a context menu opened
   * on the object does. One row, with the difference declared rather than
   * discovered as two independent strings in two files.
   */
  menuLabel?: string;

  /**
   * Every chord that runs this command. Absent when it has none.
   *
   * Plural because a command can genuinely have more than one, and pretending
   * otherwise loses the extras: redo is Ctrl+Shift+Z **and** Ctrl+Y, and the one
   * that was not written down went undocumented in both help surfaces for as
   * long as it has existed.
   *
   * **`bindings[0]` is the one menus display.** A menu row has space for one
   * caption, and showing a list there would be noise — but every entry
   * dispatches, and every entry must appear in the help. Use
   * {@link primaryBinding} to get the displayed one rather than indexing, so
   * that convention is stated at each call site instead of assumed.
   */
  bindings?: KeyBinding[];

  /**
   * Whether a *context* menu shows the row at all. Absent means always.
   *
   * Distinct from {@link enabled}, and both are needed: Join with nothing
   * selected is not shown, while Join with one thing selected is shown greyed.
   * Collapsing the two would flip one of those. A menu popped over empty space
   * should not be a column of greyed-out rows.
   */
  visible?(ctx: CommandContext): boolean;

  /** Whether the command can run right now. Absent means always. */
  enabled?(ctx: CommandContext): boolean;

  /**
   * The active TOOL sees this key before the command does.
   *
   * Only Delete: a tool mid-gesture uses it to drop the last point of a
   * polyline, and that has always taken precedence over deleting the selection.
   * Every other binding is claimed before the tool gets a look, exactly as
   * before. Dispatching the whole table in one place would silently hand
   * Delete to the selection while a polyline was still being drawn.
   */
  toolFirst?: boolean;

  /** Why it is unavailable. Shown when it is invoked anyway. */
  why?(ctx: CommandContext): string;

  run(ctx: CommandContext): void;
}

// --- caption rendering -------------------------------------------------------

/** How a key prints. Letters uppercase; the long form spells names out. */
function keyName(key: string, long: boolean): string {
  if (key.length === 1) return key.toUpperCase();
  if (key === "Delete") return long ? "Delete" : "Del";
  return key;
}

/**
 * The chord a menu row shows for this command — the first, by convention.
 *
 * Every other binding still dispatches and is still documented; a row simply
 * cannot show three captions.
 */
export function primaryBinding(cmd: EditCommand): KeyBinding | undefined {
  return cmd.bindings?.[0];
}

/**
 * Compact caption for a menu row: `⌘⇧J` on a Mac, `Ctrl+Shift+J` elsewhere.
 *
 * This used to print `^⇧J` everywhere. `^` is nobody's convention for the key
 * these chords use: Windows and Linux menus spell out `Ctrl+`, and on a Mac `^`
 * (⌃) means CONTROL — a different key from the ⌘ the binding is pressed with
 * there. The File menu already said `Ctrl+S`, so the Edit menu beside it
 * disagreed on how to write the same modifier. Both now go through
 * {@link withMod}; only the key name stays short (`Del`).
 */
export function captionShort(b: KeyBinding | undefined): string {
  if (!b) return "";
  const parts: string[] = [];
  if (b.ctrl) parts.push("Mod");
  if (b.shift) parts.push("Shift");
  parts.push(keyName(b.key, false));
  return withMod(parts.join("+"));
}

/** Spelled-out caption for the shortcut reference: `Ctrl+Shift+J`. */
export function captionLong(b: KeyBinding | undefined): string {
  if (!b) return "";
  const parts: string[] = [];
  if (b.ctrl) parts.push("Mod");
  if (b.shift) parts.push("Shift");
  parts.push(keyName(b.key, true));
  return withMod(parts.join("+"));
}

/**
 * Whether a keyboard event matches a binding. Ctrl and Cmd are interchangeable.
 *
 * The key is compared case-insensitively because the modifier flags already say
 * what was held: with Shift down `ev.key` is "P", and with Caps Lock on it can
 * be "P" with no Shift at all. The old Ctrl+Shift+P handler compared against a
 * literal "P" and so missed whenever Caps Lock inverted the case.
 */
export function matchesBinding(ev: KeyboardEvent, b: KeyBinding): boolean {
  if ((ev.ctrlKey || ev.metaKey) !== !!b.ctrl) return false;
  if (ev.shiftKey !== !!b.shift) return false;
  return ev.key.toLowerCase() === b.key.toLowerCase();
}

// --- shared helpers ----------------------------------------------------------

/** Push history, apply, and roll back again if it reports a refusal. */
function attempt(ctx: CommandContext, apply: () => string | null | undefined): void {
  ctx.pushHistory();
  const why = apply();
  if (why) {
    ctx.undo();
    ctx.flash(why);
  } else {
    ctx.solve();
  }
}

/**
 * How close a right-click must be to a curve to add a point to it, in mm.
 *
 * A world distance rather than screen pixels because a command does not know
 * the zoom — the context menu hands it a world position and nothing else.
 * Generous on purpose: the alternative to a hit is a menu row that is not
 * there, which reads as the feature missing rather than as a near miss.
 */
const NODE_PICK_MM = 4;
/**
 * `attempt`, plus the change notification a node edit needs.
 *
 * `attempt` ends at `solve()`, which is enough for every command that adds or
 * removes an ENTITY — the selection changes and the panels rebuild off that.
 * A node edit changes one entity's insides and touches neither, so nothing told
 * the Properties panel anything: it went on reading "Segments 2" beside a curve
 * that had just grown a third. Caught by driving the app and looking at the
 * screenshot, not by the model, which was right all along.
 */
function nodeEdit(ctx: CommandContext, apply: () => string | null | undefined): void {
  attempt(ctx, apply);
  ctx.doc.emitChange();
}

const hasSelection = (ctx: CommandContext): boolean => ctx.doc.selected.length > 0;

/**
 * Whether Reverse is offered: something selected can flip, or is an arc. An arc
 * can't, but hiding the row would leave nobody to say why, so it runs and explains.
 */
const offersReverse = (ctx: CommandContext): boolean =>
  ctx.doc.selected.some((e) => isReversibleEntity(e) || e instanceof ArcEntity);

/** Whether any selected entity belongs to a rigid block. */
const hasBlockSelection = (ctx: CommandContext): boolean =>
  ctx.doc.selected.some((e) => {
    const g = ctx.doc.groupOf(e.id);
    return g !== null && dofRootOf(ctx.doc, g) !== null;
  });

/**
 * Whether any selected entity is in a block that is NOT open for editing.
 *
 * Being inside a block no longer bars Make Block: nesting is the point, and
 * grouping a few members of the block you are editing into a child block is the
 * ordinary way to build one (plan §14.6). What is still barred is grouping
 * geometry that belongs to a block you are *outside* of — that would tear it.
 */
const selectionInClosedBlock = (ctx: CommandContext): boolean =>
  ctx.doc.selected.some((e) => {
    const g = ctx.doc.groupOf(e.id);
    if (!g) return false;
    return !ctx.doc.isEditingBlock(g.id);
  });

/**
 * Why Make Block is refused, naming what the selection is actually caught in.
 *
 * "Selection is already part of another block" is FALSE when the group is a
 * generator feature: there is no block, and the user is looking at a bolt
 * circle. Refusing with a reason that does not match what is on screen is the
 * modify-tool defect class this repo has already been through once, so the
 * message names the feature and says what to do instead.
 */
const makeBlockRefusal = (ctx: CommandContext): string => {
  const blocked = ctx.doc.selected.filter((e) => {
    const g = ctx.doc.groupOf(e.id);
    return g !== null && !ctx.doc.isEditingBlock(g.id);
  });
  const feat = findFeatureForEntities(
    ctx.doc,
    blocked.map((e) => e.id),
  );
  if (feat) {
    const gen = findGenerator(feat.generatorId);
    const name = gen ? generatorName(gen) : t("commandMsgs.aFeature");
    return t("commandMsgs.belongsToFeature", { name });
  }
  return t("commandMsgs.alreadyInBlock");
};

/** The rigid block a Make Block would nest inside — the block being edited. */
const enclosingBlockId = (ctx: CommandContext): string | undefined =>
  ctx.doc.editingBlock ?? undefined;

/** The blocks a selection touches, outermost-first and de-duplicated. */
const selectedBlocks = (ctx: CommandContext): GroupDef[] => {
  const out: GroupDef[] = [];
  for (const e of ctx.doc.selected) {
    const g = ctx.doc.groupOf(e.id);
    if (!g) continue;
    const target = selectionBlockOf(ctx.doc, g, ctx.doc.editingBlockPath) ?? g;
    if (!out.includes(target)) out.push(target);
  }
  return out;
};

// --- the table ---------------------------------------------------------------

/** The part under the pointer, looked up once for each time the menu opens. */
const partsUnder = new WeakMap<CommandContext, ReturnType<typeof partAt>>();
function partUnder(ctx: CommandContext): ReturnType<typeof partAt> {
  if (!ctx.pointerWorld) return null;
  let at = partsUnder.get(ctx);
  if (at === undefined) {
    at = partAt(partRows(ctx.doc), ctx.pointerWorld);
    partsUnder.set(ctx, at);
  }
  return at;
}

export const EDIT_COMMANDS: EditCommand[] = [
  {
    id: "copy",
    label: "Copy",
    bindings: [{ key: "c", ctrl: true }],
    visible: hasSelection,
    enabled: hasSelection,
    why: () => t("commandMsgs.selectToCopy"),
    run: (ctx) => {
      ctx.clipboard.copy();
    },
  },
  {
    id: "cut",
    label: "Cut",
    bindings: [{ key: "x", ctrl: true }],
    visible: hasSelection,
    enabled: hasSelection,
    why: () => t("commandMsgs.selectToCut"),
    run: (ctx) => {
      if (ctx.doc.partialPatternSelection()) {
        ctx.flash("Select a whole linked copy, or use Make Independent before cutting part of it.");
        return;
      }
      ctx.clipboard.cut();
    },
  },
  {
    id: "duplicate",
    label: "Duplicate",
    bindings: [{ key: "d", ctrl: true }],
    visible: hasSelection,
    enabled: hasSelection,
    why: () => t("commandMsgs.selectToDuplicate"),
    run: (ctx) => {
      ctx.clipboard.duplicate();
    },
  },
  {
    id: "paste",
    label: "Paste",
    bindings: [{ key: "v", ctrl: true }],
    // Always shown, greyed when there is nothing to paste: unlike the commands
    // above, its availability is about the clipboard, not the selection, and a
    // user who just copied needs to see that Paste is there.
    enabled: (ctx) => !ctx.clipboard.isEmpty,
    why: () => t("commandMsgs.nothingToPaste"),
    run: (ctx) => {
      ctx.clipboard.paste(ctx.pointerWorld);
    },
  },
  {
    id: "select-all",
    label: "Select All",
    bindings: [{ key: "a", ctrl: true }],
    run: (ctx) => {
      let changed = false;
      for (const e of ctx.doc.entities) {
        // The WCS origin is a hidden PointEntity on every document and
        // `isPickable` does not exclude it — selecting it would put a handle on
        // the datum itself.
        if (e.id === ORIGIN_ENTITY_ID || e.selected) continue;
        if (!ctx.doc.isPickable(e)) continue;
        e.selected = true;
        changed = true;
      }
      if (changed) ctx.doc.emitChange();
    },
  },
  {
    id: "delete",
    label: "Delete",
    menuLabel: "Delete Selected",
    bindings: [{ key: "Delete" }],
    toolFirst: true,
    visible: hasSelection,
    // Wider than a selection of entities: a lone constraint or dimension glyph
    // is deletable too, and is what `selectedConstraintId`/`selectedDimensionId`
    // carry.
    enabled: (ctx) =>
      hasSelection(ctx) ||
      ctx.doc.selectedPoints.length > 0 ||
      ctx.doc.selectedConstraintId !== null ||
      ctx.doc.selectedDimensionId !== null,
    why: () => t("commandMsgs.selectToDelete"),
    run: (ctx) => ctx.deleteSelection(),
  },
  {
    id: "join",
    label: "Join",
    bindings: [{ key: "j", ctrl: true }],
    visible: hasSelection,
    // Two entities is the floor. Anything subtler — endpoints too far apart, an
    // already-closed loop — is explained by joinSelected itself.
    enabled: (ctx) => ctx.doc.selected.length >= 2,
    // The wording joinSelected itself uses for this case, so reaching the
    // refusal by keyboard and by command reads the same.
    why: () => t("commandMsgs.selectToJoin"),
    run: (ctx) => attempt(ctx, () => joinSelected(ctx.doc).why),
  },
  ...booleanCommands(),
  {
    id: "node-insert",
    label: "Add Point Here",
    // No binding: it needs a POSITION on the curve, and only the context menu
    // carries one. A keyboard shortcut would have to invent a place to put it.
    visible: (ctx) => curveUnderPointer(ctx.doc, ctx.pointerWorld, NODE_PICK_MM) !== null,
    run: (ctx) =>
      nodeEdit(ctx, () => insertNodeUnderPointer(ctx.doc, ctx.pointerWorld, NODE_PICK_MM)),
  },
  {
    id: "node-delete",
    label: (ctx) =>
      selectedNodes(ctx.doc).length > 1
        ? t("commands.node-delete-plural")
        : t("commands.node-delete"),
    menuLabel: "Delete Curve Point",
    visible: (ctx) => selectedNodes(ctx.doc).length > 0,
    run: (ctx) => nodeEdit(ctx, () => deleteSelectedNodes(ctx.doc)),
  },
  {
    id: "node-corner",
    label: "Make Corner",
    // Hidden for a FITTED curve: its joints are smooth because that is what
    // fitting means, so offering to change one would be a control that ticks
    // and does nothing — the exact bug the whole-shape version of this had.
    visible: (ctx) =>
      selectedNodes(ctx.doc).some((n) => !n.entity.fit && n.entity.nodes[n.index].smooth),
    run: (ctx) => nodeEdit(ctx, () => setSelectedNodesSmooth(ctx.doc, false)),
  },
  {
    id: "node-smooth",
    label: "Make Smooth",
    visible: (ctx) =>
      selectedNodes(ctx.doc).some((n) => !n.entity.fit && !n.entity.nodes[n.index].smooth),
    run: (ctx) => nodeEdit(ctx, () => setSelectedNodesSmooth(ctx.doc, true)),
  },
  {
    id: "node-symmetric",
    label: "Make Symmetric",
    // Hidden for a node already symmetric — offering it would be a no-op.
    visible: (ctx) =>
      selectedNodes(ctx.doc).some((n) => !n.entity.fit && !n.entity.nodes[n.index].symmetric),
    run: (ctx) => nodeEdit(ctx, () => setSelectedNodesSymmetric(ctx.doc)),
  },
  {
    id: "explode",
    label: "Explode",
    bindings: [{ key: "j", ctrl: true, shift: true }],
    visible: hasSelection,
    enabled: hasSelection,
    why: () => t("commandMsgs.selectToExplode"), // explodeSelected's own wording
    run: (ctx) => attempt(ctx, () => explodeSelected(ctx.doc).why),
  },
  {
    id: "reverse",
    label: "Reverse",
    // No binding: the obvious chord (Ctrl+R) is the browser's reload, and a
    // direction-flip reached beside Join/Explode in the menus needs no key.
    visible: offersReverse,
    enabled: offersReverse,
    why: () => t("commandMsgs.selectToReverse"),
    run: (ctx) =>
      nodeEdit(ctx, () => {
        const out = reverseSelected(ctx.doc);
        if (out.reversed > 0) {
          const done = tPlural("commandMsgs.reversed", out.reversed);
          ctx.flash(out.arcsLeft > 0 ? t("commandMsgs.reversedNotArcs", { done }) : done);
        }
        return out.why;
      }),
  },
  {
    id: "toggle-construction",
    /**
     * With a selection this toggles THOSE entities' own `isConstruction`; with
     * nothing selected the keyboard binding toggles the mode new geometry is
     * drawn in. Only the first case is ever shown in a menu (`visible` requires
     * a selection), so the label names that one.
     */
    label: (ctx) =>
      ctx.doc.selected.every((e) => e.isConstruction)
        ? t("commands.make-normal")
        : t("commands.make-construction"),
    bindings: [{ key: "x" }],
    visible: hasSelection,
    run: (ctx) => {
      const selected = ctx.doc.selected;
      ctx.pushHistory();
      if (selected.length > 0) {
        toggleConstruction(selected);
      } else {
        ctx.doc.isConstructionMode = !ctx.doc.isConstructionMode;
      }
      ctx.doc.emitChange();
    },
  },
  {
    id: "make-block",
    label: "Make Block",
    bindings: [{ key: "g", ctrl: true }],
    visible: hasSelection,
    enabled: (ctx) => ctx.doc.selected.length >= 2 && !selectionInClosedBlock(ctx),
    why: (ctx) =>
      ctx.doc.selected.length < 2 ? t("commandMsgs.selectTwoForBlock") : makeBlockRefusal(ctx),
    run: (ctx) => {
      // Guarded here, not only by `enabled`, so a direct run can never build a
      // degenerate one-entity block or one that overlaps another.
      if (ctx.doc.selected.length < 2 || selectionInClosedBlock(ctx)) return;
      const bounds = selectionBounds(ctx.doc.selected);
      if (!bounds) return;
      const parentGroupId = enclosingBlockId(ctx);
      ctx.pushHistory();
      const selectedIds = new Set(ctx.doc.selected.map((e) => e.id));
      // Inside Edit Block, the chosen members LEAVE the block being edited and
      // join the new child - otherwise they would sit in two groups at once,
      // which is the disjointness invariant (plan §14.1).
      if (parentGroupId) {
        const parent = ctx.doc.groups.find((g) => g.id === parentGroupId);
        if (parent) parent.entityIds = parent.entityIds.filter((id) => !selectedIds.has(id));
      }
      ctx.doc.groups.push({
        id: uniqueId("grp"),
        name: "",
        entityIds: ctx.doc.selected.map((e) => e.id),
        ...(parentGroupId ? { parentGroupId } : {}),
        rigid: true,
        origin: {
          x: (bounds.min.x + bounds.max.x) / 2,
          y: (bounds.min.y + bounds.max.y) / 2,
        },
        angle: 0,
      });
      ctx.doc.emitChange();
    },
  },
  {
    id: "edit-block",
    label: (ctx) => (ctx.doc.editingBlock ? t("commands.finish-block") : t("commands.edit-block")),
    bindings: [{ key: "e", ctrl: true }],
    visible: (ctx) => hasBlockSelection(ctx) || ctx.doc.editingBlock !== null,
    enabled: (ctx) => hasBlockSelection(ctx) || ctx.doc.editingBlock !== null,
    why: () => t("commandMsgs.selectBlockToEdit"),
    run: (ctx) => {
      // With a rigid block selected while already inside one, ENTER it: that is
      // the nested case, and "Finish" would be the wrong reading of the gesture.
      const target = selectedBlocks(ctx).find((g) => g.rigid === true);
      if (target) {
        ctx.pushHistory();
        enterBlockEdit(ctx.doc, target.id);
        return;
      }
      if (ctx.doc.editingBlock) {
        ctx.pushHistory();
        exitBlockEdit(ctx.doc);
      }
    },
  },
  {
    id: "remove-from-block",
    label: "Remove from Block",
    visible: hasBlockSelection,
    enabled: hasBlockSelection,
    why: () => t("commandMsgs.selectBlockMember"),
    run: (ctx) => {
      const selectedIds = new Set(ctx.doc.selected.map((e) => e.id));
      const touched = ctx.doc.groups.filter(
        (g) => g.rigid === true && g.entityIds.some((id) => selectedIds.has(id)),
      );
      // A fully-selected CHILD block detaches from its parent as a block rather
      // than having its members torn out of it — the same one-level rule as
      // Explode (plan §14.6).
      const detached = ctx.doc.groups.filter(
        (g) =>
          g.parentGroupId !== undefined &&
          g.entityIds.length > 0 &&
          blockSubtreeEntityIds(ctx.doc, g).every((id) => selectedIds.has(id)),
      );
      if (touched.length === 0 && detached.length === 0) return;
      ctx.pushHistory();
      for (const g of detached) g.parentGroupId = undefined;
      const detachedIds = new Set(detached.flatMap((g) => blockSubtreeEntityIds(ctx.doc, g)));
      for (const g of touched) {
        g.entityIds = g.entityIds.filter((id) => !selectedIds.has(id) || detachedIds.has(id));
      }
      // A block with no members left is meaningless — drop it (and its feature).
      const empty = touched.filter((g) => blockSubtreeEntityIds(ctx.doc, g).length === 0);
      if (empty.length > 0) {
        const emptyIds = new Set(empty.map((g) => g.id));
        ctx.doc.groups = ctx.doc.groups.filter((g) => !emptyIds.has(g.id));
        ctx.doc.features = ctx.doc.features.filter((f) => !emptyIds.has(f.groupId));
      }
      ctx.doc.pruneBlockDefinitions();
      ctx.doc.emitChange();
    },
  },
  {
    id: "explode-block",
    label: "Explode Block",
    bindings: [{ key: "g", ctrl: true, shift: true }],
    visible: hasBlockSelection,
    enabled: hasBlockSelection,
    why: () => t("commandMsgs.selectBlockToExplode"),
    run: (ctx) => {
      // ONE LEVEL, as AutoCAD EXPLODE does: the block record goes, its direct
      // entities become loose geometry, and its nested child blocks are revealed
      // as top-level blocks rather than flattened (plan §14.6).
      const removed = selectedBlocks(ctx).filter((g) => g.rigid === true);
      if (removed.length === 0) return;
      ctx.pushHistory();
      const removedGroupIds = new Set(removed.map((g) => g.id));
      for (const g of ctx.doc.groups) {
        if (g.parentGroupId !== undefined && removedGroupIds.has(g.parentGroupId)) {
          const parent = removed.find((r) => r.id === g.parentGroupId);
          g.parentGroupId = parent?.parentGroupId;
        }
      }
      ctx.doc.groups = ctx.doc.groups.filter((g) => !removed.includes(g));
      // Exploding a block is the explicit "back to plain geometry" gesture — a
      // feature can't outlive the group that tracks its entities, so drop it too.
      const removedIds = new Set(removed.map((g) => g.id));
      ctx.doc.features = ctx.doc.features.filter((f) => !removedIds.has(f.groupId));
      ctx.doc.pruneBlockDefinitions();
      ctx.doc.emitChange();
    },
  },
  {
    id: "save-block",
    label: "Save Block to Library",
    visible: hasBlockSelection,
    enabled: hasBlockSelection,
    why: () => t("commandMsgs.selectBlockToSave"),
    run: async (ctx) => {
      const selectedIds = new Set(ctx.doc.selected.map((e) => e.id));
      const blk = ctx.doc.groups.find(
        (g) => g.rigid === true && g.entityIds.some((id) => selectedIds.has(id)),
      );
      if (!blk) return;
      // The whole TREE: a saved block carries its nested children and their
      // definitions, so inserting it elsewhere brings the nesting with it.
      const captured = captureBlockTree(ctx.doc, blk);
      if (captured.entities.length === 0 && captured.children.length === 0) {
        ctx.flash(t("designTree.blockEmpty"));
        return;
      }
      const name = await promptDialog({
        title: t("designTree.saveBlockToLibrary"),
        label: t("designTree.blockName"),
        initial: blk.name || undefined,
        placeholder: t("designTree.blockNamePlaceholder"),
      });
      if (name === null) return; // cancelled
      saveBlock(name, captured.entities, captured);
      ctx.flash(t("designTree.blockSaved", { name: name.trim() || t("designTree.block") }));
    },
  },
  {
    id: "insert-block",
    label: "Insert Block…",
    visible: () => listBlocks().length > 0,
    enabled: () => listBlocks().length > 0,
    why: () => t("commandMsgs.libraryEmpty"),
    run: (ctx) => {
      const origin = ctx.pointerWorld ?? {
        x: ctx.doc.canvas.width / 2,
        y: ctx.doc.canvas.height / 2,
      };
      openBlockLibraryDialog(ctx.doc, { origin, begin: () => ctx.pushHistory() }, () =>
        ctx.solve(),
      );
    },
  },
  ...centerCommands(),
  {
    // The commonest fix after an import: the DXF landed wherever the source CAD
    // drew it. A context-menu row because a freshly imported drawing is already
    // selected, so a right-click on it is the shortest path there is.
    id: "center-on-stock",
    label: "Center on Stock",
    visible: hasSelection,
    enabled: hasSelection,
    why: () => t("commandMsgs.selectToPlaceOnStock"),
    run: (ctx) => {
      const d = planAlignSelectionToStock(ctx.doc, "center");
      if (!d) {
        ctx.flash(t("commandMsgs.alreadyOnStock"));
        return;
      }
      ctx.pushHistory();
      moveSelectionBy(ctx.doc, d);
      ctx.solve();
      ctx.doc.emitChange();
    },
  },
  {
    id: "fit-to-stock",
    label: "Fit to Stock",
    visible: hasSelection,
    enabled: hasSelection,
    why: () => t("commandMsgs.selectToPlaceOnStock"),
    run: (ctx) => {
      const plan = planFitSelectionToStock(ctx.doc, defaultStockMarginMM(ctx.doc.displayUnit));
      if (!plan) {
        ctx.flash(t("commandMsgs.cannotFitToStock"));
        return;
      }
      ctx.pushHistory();
      applyFitPlan(ctx.doc, plan);
      ctx.solve();
      ctx.doc.emitChange();
      ctx.flash(t("commandMsgs.fittedToStock", { pct: Math.round(plan.scale * 100) }));
    },
  },
  {
    id: "linear-pattern",
    label: "Linear Pattern…",
    visible: hasSelection,
    run: (ctx) =>
      openLinearPatternDialog(
        ctx.doc,
        () => ctx.pushHistory(),
        (s, hidden) => ctx.previewSink(s, hidden),
      ),
  },
  {
    id: "circular-pattern",
    label: "Circular Pattern…",
    visible: hasSelection,
    run: (ctx) =>
      openCircularPatternDialog(
        ctx.doc,
        () => ctx.pushHistory(),
        (s, hidden) => ctx.previewSink(s, hidden),
      ),
  },
  {
    id: "hex-pattern",
    label: "Hexagonal Pattern…",
    visible: hasSelection,
    run: (ctx) =>
      openHexPatternDialog(
        ctx.doc,
        () => ctx.pushHistory(),
        (s, hidden) => ctx.previewSink(s, hidden),
      ),
  },
  {
    id: "regenerate-patterns",
    label: "Regenerate Patterns",
    bindings: [{ key: "p", ctrl: true, shift: true }],
    // Shown only when there is something to do: a menu row that says
    // "Regenerate Patterns" on a document with no stale patterns is noise.
    visible: (ctx) => ctx.staleCount() > 0,
    enabled: (ctx) => ctx.staleCount() > 0,
    why: () => t("commandMsgs.noPatternsStale"),
    run: (ctx) => ctx.regenerateStalePatterns(),
  },
  {
    id: "edit-feature",
    label: "Edit Feature…",
    run: (ctx) => {
      const feat = findFeatureForEntities(
        ctx.doc,
        ctx.doc.selected.map((e) => e.id),
      );
      if (!feat) {
        toast(t("commandMsgs.selectFeatureToEdit"));
        return;
      }
      const gen = findGenerator(feat.generatorId);
      if (!gen) {
        // Made with a plugin that is not installed here: the geometry is all
        // in the file, but nothing can re-run it.
        toast(t("plugins.notInstalled", { name: featureGeneratorName(feat.generatorId) }));
        return;
      }
      openGeneratorDialog({
        solve: () => ctx.solve(),
        doc: ctx.doc,
        pushHistory: () => ctx.pushHistory(),
        gen,
        editFeatureId: feat.id,
        onPreview: (s) => ctx.previewSink(s),
      });
    },
  },
  {
    // Also a button on the CAM bar; this row is what makes it findable from
    // the menus, where Vectric and LightBurn keep their nesting.
    id: "nest-parts",
    label: "Nest Parts on Sheets…",
    enabled: (ctx) => !ctx.doc.isRotary && !ctx.doc.isTufting,
    why: () => t("nest.flatOnly"),
    run: (ctx) =>
      openRenestDialog({
        doc: ctx.doc,
        pushHistory: () => ctx.pushHistory(),
        undo: () => ctx.undo(),
        solve: () => ctx.solve(),
      }),
  },
  {
    // Also a button under the Parts list in the Design Tree.
    id: "copy-cut-list",
    label: "Copy Cut List",
    enabled: (ctx) => !ctx.doc.isRotary && !ctx.doc.isTufting,
    why: () => t("nest.flatOnly"),
    run: (ctx) => void copyCutList(ctx.doc),
  },
  {
    // Also a button under the Parts list in the Design Tree.
    id: "engrave-part-names",
    label: "Engrave Part Names",
    enabled: (ctx) => !ctx.doc.isRotary && !ctx.doc.isTufting,
    why: () => t("nest.flatOnly"),
    run: (ctx) => void engraveNames(ctx.doc, () => ctx.pushHistory()),
  },
  {
    // For the right-click menu: one panel out of a cabinet, whose click takes all of it.
    id: "select-part",
    label: "Select This Part",
    visible: (ctx) => {
      const at = partUnder(ctx);
      if (!at) return false;
      const its = new Set(at.part.entityIds);
      return its.size > 1 && !(ctx.doc.selected.length === its.size && ctx.doc.selected.every((e) => its.has(e.id)));
    },
    run: (ctx) => {
      const at = partUnder(ctx);
      if (!at) return;
      const its = new Set(at.part.entityIds);
      for (const e of ctx.doc.entities) e.selected = its.has(e.id);
      ctx.doc.emitChange();
    },
  },
  {
    // Also on the rows of the Parts list in the Design Tree.
    id: "cut-part",
    label: "Cut This Part Again…",
    visible: (ctx) =>
      !ctx.doc.isRotary && !ctx.doc.isTufting && ctx.doc.operations.length > 0 && partUnder(ctx) !== null,
    run: (ctx) => {
      const at = partUnder(ctx);
      if (at) ctx.cutPart(at.row, at.part);
    },
  },
  {
    id: "trace-image",
    label: "Trace Outline…",
    visible: (ctx) => ctx.doc.selected?.some((e) => e instanceof RasterImageEntity) ?? false,
    enabled: (ctx) => ctx.doc.selected?.some((e) => e instanceof RasterImageEntity) ?? false,
    why: () => t("commandMsgs.selectImageToTrace"),
    run: (ctx) => {
      const img = ctx.doc.selected?.find(
        (e): e is RasterImageEntity => e instanceof RasterImageEntity,
      );
      if (img) {
        openImageTraceDialog({ entity: img, doc: ctx.doc, pushHistory: () => ctx.pushHistory() });
      }
    },
  },
  {
    id: "fit-view",
    label: "Fit View",
    run: (ctx) => ctx.fitView(),
  },
  {
    id: "zoom-selection",
    label: "Zoom to Selection",
    // `z` is free: every single letter the tool palette claims is in
    // TOOL_SHORTCUTS, and `x` is the construction toggle. Ctrl+Z is undo, which
    // is a different chord. AutoCAD spells this ZOOM → Object; the mnemonic
    // survives the abbreviation.
    bindings: [{ key: "z" }],
    // Both, and they answer different questions. A CONTEXT menu popped over
    // empty space hides the row — a column of greyed rows is not a menu. The
    // Edit and View menus show it greyed, because a top-level menu lists what
    // the app can do. `test/editCommands.test.ts` pins the distinction and
    // caught this row offering itself over empty space.
    visible: (ctx) => ctx.doc.selected.length > 0,
    enabled: (ctx) => ctx.doc.selected.length > 0,
    // Short on purpose: the status bar carries cursor, zoom, solve state, this
    // message AND the active tool's hint on one row, and Select's hint is the
    // longest in the app. The first draft ran to 52 characters and wrapped the
    // bar to two lines — the same trap the offset refusals hit.
    why: () => t("commandMsgs.selectToZoom"),
    run: (ctx) => ctx.fitSelection(),
  },
];

/**
 * Union / Subtract / Intersect, from one builder.
 *
 * Three rows differing only in the op and its caption. Written out separately
 * they drift — the middle one ends up running the wrong operation, which is
 * exactly the failure `centerCommands` below was built to avoid.
 *
 * `enabled` asks only for two selected entities. Anything subtler — nothing
 * CLOSED in the selection, shapes that do not overlap, a subtraction that
 * cancels out — is a real geometric answer and `booleanSelected` gives it in
 * words, the way `joinSelected` does.
 */
function booleanCommands(): EditCommand[] {
  const captions: Record<BooleanOp, string> = {
    union: "Union",
    // Names the rule rather than leaving it to be discovered: the shape BEHIND
    // survives, which is Illustrator's "Minus Front" and the order the Design
    // Tree already shows.
    subtract: "Subtract (front from back)",
    intersect: "Intersect",
  };
  return (Object.keys(captions) as BooleanOp[]).map((op) => ({
    id: `boolean-${op}`,
    label: captions[op],
    visible: hasSelection,
    enabled: (ctx: CommandContext) => ctx.doc.selected.length >= 2,
    why: () => t(`commandMsgs.selectToBoolean-${op}`),
    run: (ctx: CommandContext) => attempt(ctx, () => booleanSelected(ctx.doc, op).why),
  }));
}

/**
 * Centre the selection inside the largest selected shape, per axis.
 *
 * Three rows from one builder: they differ only in the axis and the wording of
 * the confirmation, and writing them out separately is how the middle one ends
 * up pinning the wrong coordinate.
 */
function centerCommands(): EditCommand[] {
  const axes: [CenterAxis, string, string][] = [
    ["h", "Center Horizontally", "centredH"],
    ["v", "Center Vertically", "centredV"],
    ["both", "Center in Shape", "centred"],
  ];
  return axes.map(([axis, label, done]): EditCommand => {
    const available = (ctx: CommandContext): boolean => hasSelection(ctx) && canCenter(ctx.doc);
    return {
      id: `center-${axis}`,
      label,
      visible: available,
      enabled: available,
      why: () => t("commandMsgs.selectToCentre"),
      run: (ctx) => {
        const plan = planCenter(ctx.doc, axis);
        if (!plan.ok) {
          ctx.flash(plan.reason);
          return;
        }
        // The rank-based guard the Constraints bar uses: reject a redundant or
        // over-constraining add rather than fighting the solver.
        const { variables, rankWithout, rankWith } = constraintJacobianRankChange(
          ctx.doc,
          plan.constraints,
        );
        if (rankWith - rankWithout === 0) {
          ctx.flash(t("commandMsgs.alreadyCentred"));
          return;
        }
        if (rankWith - rankWithout > variables - rankWithout) {
          ctx.flash(t("commandMsgs.alreadyPositioned"));
          return;
        }
        const sizes = () =>
          plan.movers.map((ids) => {
            const b = selectionBounds(ctx.doc.entities.filter((e) => ids.includes(e.id)));
            return b ? sub(b.max, b.min) : { x: 0, y: 0 };
          });
        const before = sizes();
        ctx.pushHistory();
        for (const c of plan.constraints) ctx.doc.addConstraint(c);
        ctx.solve();
        if (ctx.lastSolveConverged() === false) {
          ctx.undo();
          ctx.flash(t("commandMsgs.centreConflicts"));
          return;
        }
        // One edge held by a dimension: only stretching the shape would centre it.
        if (sizes().some((size, i) => dist(size, before[i]) > 1e-2)) {
          ctx.undo();
          ctx.flash(t("commandMsgs.alreadyPositioned"));
          return;
        }
        ctx.flash(t(`commandMsgs.${done}`));
      },
    };
  });
}

/**
 * Look one up by id. Throws rather than returning undefined: every caller has a
 * literal id, so a miss is a typo, not a runtime condition.
 */
export function command(id: string): EditCommand {
  const c = EDIT_COMMANDS.find((x) => x.id === id);
  if (!c) throw new Error(`unknown edit command: ${id}`);
  return c;
}

/**
 * What each menu shows, and in what order.
 *
 * Order is genuinely per-surface — the context menu leads with the clipboard
 * because that is what a right-click is usually for, while the Edit menu groups
 * by category — so it is declared per surface rather than forced to one list.
 * Both layouts live here, next to the table, so "offered in one menu but not
 * the other" is visible at a glance instead of being an absence in a far-away
 * file. `test/editCommands.test.ts` checks every id against the table and every
 * table row against the layouts, so neither a typo nor an omission is silent.
 */
/**
 * The Edit menu. NOTE it shows every row here and greys the disabled ones —
 * `visible` governs the CONTEXT menu only (see EditCommand). So a row added
 * here is a row always on screen, and this menu is already tall enough that
 * three more pushed the pattern rows off the bottom of a 900px window, where
 * Playwright found them "outside of the viewport" rather than missing.
 *
 * That is why the curve-node commands are context-menu only: they act on a
 * point you Ctrl+clicked on the canvas, so the right-click that knows where you
 * are is their natural home, and a permanent row for them would be dead weight
 * in every document that has no curve in it.
 */
export const EDIT_MENU_LAYOUT: LayoutEntry[] = [
  "copy",
  "cut",
  "paste",
  "duplicate",
  "select-all",
  SEP,
  "delete",
  "join",
  "explode",
  "reverse",
  "boolean-union",
  "boolean-subtract",
  "boolean-intersect",
  "make-block",
  "edit-block",
  "remove-from-block",
  "explode-block",
  "save-block",
  "insert-block",
  "trace-image",
  SEP,
  "linear-pattern",
  "circular-pattern",
  "hex-pattern",
  "regenerate-patterns",
  SEP,
  "nest-parts",
  "copy-cut-list",
  "engrave-part-names",
  SEP,
  "edit-feature",
];

export const CONTEXT_MENU_LAYOUT: LayoutEntry[] = [
  "copy",
  "cut",
  "duplicate",
  "paste",
  SEP,
  "delete",
  "join",
  "explode",
  "reverse",
  "boolean-union",
  "boolean-subtract",
  "boolean-intersect",
  "make-block",
  "edit-block",
  "remove-from-block",
  "explode-block",
  "save-block",
  "insert-block",
  "trace-image",
  "toggle-construction",
  SEP,
  "select-part",
  "cut-part",
  SEP,
  "node-insert",
  "node-delete",
  "node-corner",
  "node-smooth",
  "node-symmetric",
  SEP,
  "center-h",
  "center-v",
  "center-both",
  SEP,
  "center-on-stock",
  "fit-to-stock",
  SEP,
  "linear-pattern",
  "circular-pattern",
  "hex-pattern",
  SEP,
  "regenerate-patterns",
  "fit-view",
  "zoom-selection",
];

/** Commands that no menu offers — keyboard only. Derived, never typed. */
export function keyboardOnlyCommands(): EditCommand[] {
  const shown = new Set([...EDIT_MENU_LAYOUT, ...CONTEXT_MENU_LAYOUT]);
  return EDIT_COMMANDS.filter((c) => !shown.has(c.id));
}

/**
 * Resolve a layout for the current document: drop what is not visible, then
 * collapse the separators that leaves behind.
 *
 * The collapse is what lets a layout be written once, flat, instead of as
 * nested conditionals around each separator — which is how a menu ends up with
 * a rule at the top or two rules in a row on an empty canvas.
 */
export function resolveLayout(
  layout: LayoutEntry[],
  ctx: CommandContext,
  respectVisibility = true,
): (EditCommand | typeof SEP)[] {
  const kept: (EditCommand | typeof SEP)[] = [];
  for (const entry of layout) {
    if (entry === SEP) {
      if (kept.length > 0 && kept[kept.length - 1] !== SEP) kept.push(SEP);
      continue;
    }
    const cmd = command(entry);
    if (respectVisibility && cmd.visible && !cmd.visible(ctx)) continue;
    kept.push(cmd);
  }
  while (kept.length > 0 && kept[kept.length - 1] === SEP) kept.pop();
  return kept;
}

/** A command's label, resolved against the document and the surface asking. */
export function labelFor(cmd: EditCommand, ctx: CommandContext, surface?: CommandSurface): string {
  if (surface === "edit-menu" && cmd.menuLabel)
    return tOr(`commands.${cmd.id}-menu`, cmd.menuLabel);
  // A function label depends on the selection ("Finish Block" while editing
  // one); it translates itself. Looking it up by id here used to override it
  // with the fixed id's text, so the menu said "Edit Block" mid-edit.
  if (typeof cmd.label === "function") return cmd.label(ctx);
  return tOr(`commands.${cmd.id}`, cmd.label);
}

/** The dictionary text for `key`, or `fallback` when there is none. */
function tOr(key: string, fallback: string): string {
  const s = t(key);
  return s && s !== key ? s : fallback;
}

/**
 * Run a command, saying why when it declines.
 *
 * The single entry point every surface uses. Invoking an unavailable command
 * used to do nothing and say nothing — Edit → Paste with an empty clipboard,
 * Ctrl+C with nothing selected — while the context menu greyed or hid the very
 * same commands. Two of the fourteen had been patched individually; the rest
 * were silent.
 *
 * The menus grey their unavailable rows and so never reach the refusal (a
 * disabled row does not fire). The keyboard has no such affordance, which is
 * where `why` earns its keep.
 *
 * A command with a specific story to tell should NOT lean on `why`. Join
 * distinguishes "select two or more", "only lines and arcs can be joined" and
 * "those ends are 3mm apart" — a boolean predicate cannot, so `join` and
 * `explode` use `enabled` to grey the row and go on doing their own explaining
 * once they actually run.
 */
export function runCommand(cmd: EditCommand, ctx: CommandContext): void {
  if (cmd.enabled && !cmd.enabled(ctx)) {
    ctx.flash(cmd.why?.(ctx) ?? t("commandMsgs.unavailable", { label: labelFor(cmd, ctx) }));
    return;
  }
  cmd.run(ctx);
}

/**
 * The command a keyboard event triggers, if any.
 *
 * `phase` keeps the dispatch order the editor has always had: everything is
 * claimed before the active tool sees the key, except the rows marked
 * {@link EditCommand.toolFirst}, which are offered afterwards.
 */
export function commandForEvent(
  ev: KeyboardEvent,
  phase: "before-tool" | "after-tool",
): EditCommand | null {
  const wantToolFirst = phase === "after-tool";
  return (
    EDIT_COMMANDS.find(
      (c) =>
        !!c.toolFirst === wantToolFirst && (c.bindings ?? []).some((b) => matchesBinding(ev, b)),
    ) ?? null
  );
}
