/**
 * The in-app clipboard: copy / cut / paste / duplicate, and the state those
 * four share.
 *
 * Lifted out of `App` because the state is what goes wrong. Three fields —
 * the detached clones, the group structure among them, and the cascade counter
 * — have to move together, and they were being set field-by-field at each call
 * site: `copySelected` and `cutSelected` held byte-identical three-line blocks,
 * so a fourth clipboard field would have had to be remembered in both. That is
 * this repo's recurring defect class, one fact written down twice with nothing
 * making the copies agree. Here `load()` is the only writer.
 *
 * Every operation returns a boolean rather than failing silently: `false` means
 * the command declined (nothing selected, or an empty clipboard). `App` has
 * historically dropped that answer on the floor, which is why Edit → Paste with
 * an empty clipboard does nothing and says nothing. Returning it does not fix
 * that on its own, but it makes the refusal something a caller CAN report —
 * the seam a silent no-op needs.
 *
 * Constructible with a plain object in place of the editor, so the cascade,
 * the group round-trip and the refusals are testable without a DOM.
 */

import type { FingerJointDef } from "../model/fingerJoint";
import { jointsForCopy } from "../model/fingerJointEdit";
import { pasteOffset, placePasteClones } from "../core/paste";
import { blockSubtreeEntityIds } from "../model/blockTree";
import { selectionBounds } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import type { Entity } from "../model/entities";
import { uniqueId } from "../model/ids";

/** What the clipboard needs from the editor around it. */
export interface ClipboardHost {
  /** Open a history entry, so the operation is undoable as one step. */
  pushHistory(): void;
  /** Settle geometry after the document changed. */
  solve(): void;
}

/** A group wholly inside the copied selection, with its block metadata. */
interface GroupCopy {
  idxs: number[];
  /**
   * Index into the same `groups` array of this group's parent block, or -1 for a
   * top-level one. Positional, because the copy has no ids yet: carrying the
   * source `parentGroupId` would name a group in the document being copied FROM.
   * Without it, copying a nested block and pasting it silently FLATTENED the
   * nesting into sibling blocks.
   */
  parentIdx?: number;
  rigid?: boolean;
  origin?: Vec2;
  angle?: number;
}

/** A detached copy of a selection: clones, plus the groups wholly inside it. */
interface Snapshot {
  clones: Entity[];
  groups: GroupCopy[];
  /**
   * Finger joints whose BOTH shapes were copied, with their sides named by
   * position in `clones` (re-pointed at each paste's fresh ids). A joint with
   * one side outside the copy stays behind: its other half has nothing to mate.
   */
  joints: FingerJointDef[];
}

export class Clipboard {
  private entities: Entity[] = [];
  private groups: GroupCopy[] = [];
  private joints: FingerJointDef[] = [];

  /**
   * How many times the current clipboard has been plain-pasted, so repeat
   * pastes cascade (the offset grows) instead of stacking. Reset by `load`.
   */
  private pasteCount = 0;

  constructor(
    private readonly doc: CADDocument,
    private readonly host: ClipboardHost,
  ) {}

  /** Whether a paste would produce anything. */
  get isEmpty(): boolean {
    return this.entities.length === 0;
  }

  /**
   * Take the selection. Returns false when nothing is selected.
   *
   * No history entry: copying does not change the document.
   */
  copy(): boolean {
    const snap = this.snapshot();
    if (!snap) return false;
    this.load(snap);
    return true;
  }

  /** Take the selection and remove it. Returns false when nothing is selected. */
  cut(): boolean {
    if (this.doc.partialPatternSelection()) return false;
    const snap = this.snapshot();
    if (!snap) return false;
    this.load(snap);
    this.host.pushHistory();
    this.doc.removeSelected(); // emits the document change itself
    this.host.solve();
    return true;
  }

  /**
   * Paste at `at` (the clipboard's bounds centred on it) or, without a target,
   * offset from the source — cascading, so repeat pastes don't stack.
   *
   * Returns false when the clipboard is empty.
   */
  paste(at?: Vec2): boolean {
    if (this.isEmpty) return false;
    this.host.pushHistory();
    // Placement (clone-then-offset, never mutating the stored clones) lives in
    // the pure placePasteClones helper; the cascade counter is the only state.
    const count = at ? 0 : ++this.pasteCount;
    const clones = placePasteClones(this.entities, count, at);
    const offset = at
      ? (() => {
          const b = selectionBounds(this.entities);
          return b
            ? { x: at.x - (b.min.x + b.max.x) / 2, y: at.y - (b.min.y + b.max.y) / 2 }
            : { x: 0, y: 0 };
        })()
      : pasteOffset(count);
    this.insert(clones, this.groups, offset, this.joints);
    return true;
  }

  /**
   * Copy the selection in place, offset by one cascade step. Returns false when
   * nothing is selected.
   *
   * Deliberately does NOT touch the clipboard: duplicating is not copying, and
   * a duplicate must not discard what the user had ready to paste.
   */
  duplicate(): boolean {
    const snap = this.snapshot();
    if (!snap) return false;
    this.host.pushHistory();
    // pasteOffset(1) rather than a hand-written {PASTE_OFFSET_MM, -PASTE_OFFSET_MM}:
    // that literal was a second copy of the rule placePasteClones applies, and
    // the two had to agree on the sign of y for a duplicate to land where the
    // first paste of the same selection would.
    const step = pasteOffset(1);
    for (const c of snap.clones) c.translate(step);
    this.insert(snap.clones, snap.groups, step, snap.joints);
    return true;
  }

  /** The only writer of the three fields that must change together. */
  private load(snap: Snapshot): void {
    this.entities = snap.clones;
    this.groups = snap.groups;
    this.joints = snap.joints;
    this.pasteCount = 0;
  }

  /**
   * Detached clones of the selection plus its fully-contained groups (as index
   * lists into the clone array), or null when nothing is selected.
   *
   * Only groups every one of whose members is selected travel: a group half
   * inside the selection would otherwise arrive naming entities that were never
   * copied.
   */
  private snapshot(): Snapshot | null {
    const sel = this.doc.selected;
    if (sel.length === 0) return null;
    const idToIdx = new Map(sel.map((e, i) => [e.id, i]));
    // A container block owns no entities directly, so `every` over an empty
    // `entityIds` is vacuously true and it would come along even when none of
    // its geometry was selected. Require that its subtree is actually covered.
    const copied = this.doc.groups.filter(
      (g) =>
        blockSubtreeEntityIds(this.doc, g).length > 0 &&
        blockSubtreeEntityIds(this.doc, g).every((id) => idToIdx.has(id)),
    );
    const groupPos = new Map(copied.map((g, i) => [g.id, i]));
    const positional = new Map(sel.map((e, i) => [e.id, String(i)]));
    return {
      joints: jointsForCopy(this.doc.fingerJoints, positional),
      clones: sel.map((e) => e.duplicate()),
      groups: copied.map((g) => ({
        idxs: g.entityIds.map((id) => idToIdx.get(id)!),
        parentIdx: g.parentGroupId !== undefined ? (groupPos.get(g.parentGroupId) ?? -1) : -1,
        ...(g.rigid ? { rigid: true } : {}),
        ...(g.origin ? { origin: { ...g.origin } } : {}),
        ...(g.angle !== undefined ? { angle: g.angle } : {}),
      })),
    };
  }

  /** Add clones to the document as the new selection, recreating groups (and a
   *  block's transform, shifted by the paste offset). */
  private insert(clones: Entity[], groups: GroupCopy[], offset: Vec2, joints: FingerJointDef[] = []): void {
    this.doc.clearSelection();
    for (const c of clones) {
      this.doc.entities.push(c);
      c.selected = true;
    }
    // Ids first, so a child can name its parent: `parentIdx` is positional
    // precisely because the copy predates them.
    const ids = groups.map(() => uniqueId("grp"));
    // Pasting INSIDE Edit Block puts the paste in the block being edited, the
    // same rule as geometry drawn there (AutoCAD BEDIT). Entities that land in a
    // pasted group of their own must not ALSO be listed by the edited block, or
    // the disjointness invariant breaks.
    const editing = this.doc.editingBlock;
    const parentOfTop = editing ?? undefined;
    const inPastedGroup = new Set(groups.flatMap((g) => g.idxs));
    for (const [i, g] of groups.entries()) {
      this.doc.groups.push({
        id: ids[i],
        name: "",
        entityIds: g.idxs.map((j) => clones[j].id),
        ...(g.parentIdx !== undefined && g.parentIdx >= 0
          ? { parentGroupId: ids[g.parentIdx] }
          : parentOfTop
            ? { parentGroupId: parentOfTop }
            : {}),
        ...(g.rigid ? { rigid: true } : {}),
        ...(g.origin ? { origin: { x: g.origin.x + offset.x, y: g.origin.y + offset.y } } : {}),
        ...(g.angle !== undefined ? { angle: g.angle } : {}),
      });
    }
    if (editing !== null) {
      const blk = this.doc.groups.find((g) => g.id === editing);
      if (blk) {
        for (const [i, c] of clones.entries()) {
          if (!inPastedGroup.has(i)) blk.entityIds.push(c.id);
        }
      }
    }
    if (joints.length > 0) {
      const byPos = new Map(clones.map((c, i) => [String(i), c.id]));
      this.doc.fingerJoints.push(...jointsForCopy(joints, byPos));
    }
    this.host.solve();
    this.doc.emitChange();
  }
}
