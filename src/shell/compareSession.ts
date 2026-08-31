/**
 * Compare With: the open design against another `.rcam` on disk.
 *
 * Owns the two things the renderer cannot build for itself — the diff, and a
 * second CADDocument the "before" geometry is drawn from. That second document
 * is never edited, never solved and never hit-tested; it exists so the past can
 * be drawn by the same {@link Renderer.drawEntity} that draws the present, which
 * is what keeps every entity type (text, images, beziers) working without a
 * second geometry path to forget to update.
 *
 * Compare is a VIEW. Nothing here is persisted, no `.rcam` field is added, and
 * leaving the mode restores the renderer exactly as it was.
 */

import { applyFile, serializeDoc, type RcamFile } from "../io/fileio";
import { diffRcam, type RcamDiff } from "../io/rcamDiff";
import { CADDocument } from "../model/document";
import type { Entity, EntityId } from "../model/entities";
import type { DiffView, DrawnDiffClass } from "../view/diffView";
import { buildChangeRows, type ChangeRow } from "./compareChanges";

export interface CompareSession {
  /** Name of the file being compared against, for the bar. */
  otherName: string;
  diff: RcamDiff;
  view: DiffView;
  /** The change list, collapsed: one row per distinct change. */
  rows: ChangeRow[];
  /** Index into `rows` of the change being looked at, or -1 for none. */
  focus: number;
  /**
   * The other file, and the document restored from it, kept so an edit can be
   * folded in without parsing and rebuilding the whole of the past again.
   */
  readonly other: RcamFile;
  readonly beforeDoc: CADDocument;
  readonly beforeById: ReadonlyMap<EntityId, Entity>;
}

/**
 * Build a compare of `doc` (the open design, the AFTER side) against `other`.
 *
 * The open document is serialised rather than compared field by field, so both
 * sides of the diff are the same shape — the persisted form. A comparison
 * between a live CADDocument and a parsed file would be comparing two different
 * representations and would report every place they merely spell things
 * differently.
 */
export function buildCompare(
  doc: CADDocument,
  other: RcamFile,
  otherName: string,
  docName: string,
): CompareSession {
  // The other file, restored into a throwaway document purely to get Entity
  // objects with real bounds() and a real draw path. Built ONCE: the past does
  // not change, and re-parsing it on every keystroke would be the expensive
  // half of keeping a compare current.
  const beforeDoc = new CADDocument(other.canvas);
  applyFile(beforeDoc, other);
  const beforeById = new Map<EntityId, Entity>(beforeDoc.entities.map((e) => [e.id, e]));

  const session: CompareSession = {
    otherName,
    other,
    beforeDoc,
    beforeById,
    diff: { entities: [], other: [], counts: { added: 0, removed: 0, changed: 0 } },
    rows: [],
    focus: -1,
    view: {
      classOf: new Map(),
      removed: [],
      before: new Map(),
      show: { added: true, removed: true, changed: true, unchanged: true },
      focused: new Set(),
    },
  };
  refreshCompare(session, doc, docName);
  return session;
}

/**
 * Recompute the comparison against the document as it stands now.
 *
 * Editing is not blocked while comparing — spotting a mistake and fixing it on
 * the spot is the natural thing to do with a diff on screen — so the diff has to
 * follow the document. Without this the new shape carried no diff class at all
 * and fell through to the ordinary colours, drawing an under-defined BLUE
 * outline in the middle of a diff while the change list still said nothing had
 * happened.
 *
 * Per-class visibility survives; the focused row does not. Row indices shift
 * when the list is rebuilt, and silently moving the highlight to whatever now
 * sits at that index would point at the wrong change.
 */
export function refreshCompare(
  session: CompareSession,
  doc: CADDocument,
  docName: string,
): void {
  const { other, beforeDoc, beforeById } = session;
  const mine = serializeDoc(doc, docName);
  const diff = diffRcam(other, mine);

  const classOf = new Map<EntityId, DrawnDiffClass>();
  const before = new Map<EntityId, Entity>();
  const removedIds = new Set<EntityId>();
  for (const d of diff.entities) {
    if (d.cls === "removed") {
      removedIds.add(d.id);
      continue;
    }
    classOf.set(d.id, d.cls);
    if (d.cls === "changed") {
      const prev = beforeById.get(d.id);
      if (prev) before.set(d.id, prev);
    }
  }
  // Everything the diff did not mention is unchanged. Filled in explicitly so a
  // missing entry means the compare has gone stale, not that nothing happened.
  for (const e of doc.entities) if (!classOf.has(e.id)) classOf.set(e.id, "unchanged");

  const afterById = new Map<EntityId, Entity>(doc.entities.map((e) => [e.id, e]));
  session.diff = diff;
  session.rows = buildChangeRows(diff, beforeById, afterById, doc.displayUnit);
  session.focus = -1;
  session.view = {
    classOf,
    removed: beforeDoc.entities.filter((e) => removedIds.has(e.id)),
    before,
    show: session.view.show, // the user's toggles are theirs, not the diff's
    focused: new Set(),
  };
}
