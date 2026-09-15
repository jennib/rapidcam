/**
 * The colour an operation is drawn in — its list swatch, its selected row, the
 * geometry it is assigned, and its cutter path on the canvas. One colour, four
 * places, so the four read as one thing.
 *
 * ## Why it is not the list index
 *
 * It was `TP_PALETTE[index % 8]`, and that makes the colour a property of an
 * operation's POSITION rather than of the operation. Drag a toolpath from third
 * to first and every colour in the document changes: the swatch you were
 * following, the row you had selected, and now the cutter path on the drawing.
 * The panel supports reordering (it is how cut order is set), so this was not a
 * hypothetical.
 *
 * Assignments live here, keyed by document, and are handed out in list order
 * the first time an operation is seen. Reordering moves rows, not colours.
 * Deleting an operation frees its slot for the next one added.
 *
 * Not persisted, on purpose: a reopened file assigns in list order and gets the
 * same colours it would have had, and the `.rcam` format gains no field whose
 * only job is to remember a shade. See docs/rcam-format-v3.md for what the
 * format does carry.
 */

import type { CADDocument } from "../../model/document";

/**
 * Eight colours for eight toolpaths, measured against everything else the
 * canvas draws — because a cutter path is drawn ON that canvas, beside the
 * geometry, the dimensions and the diff.
 *
 * Three entries were a colour that already meant something else, which is a
 * defect and not a matter of taste:
 *
 * - `#4aa3ff` WAS `--accent` exactly (ΔE 0.0) — so the first toolpath in every
 *   document was the interface's generic "this is active" blue, and it was 8.6
 *   from `entityUnderDefined`, the blue that means "this geometry can still
 *   move". Now `#38bdf8`: 24.5 from `--accent`.
 * - `#f55a5a` was 3.3 from `--danger` and 9.3 from `entityConflict`, the red a
 *   conflicted entity is drawn in. Now `#fca5a5`: 31.8 from both.
 * - `#5ad8e0` was 8.1 from `--dimension`. That is the one the canvas could least
 *   afford: dimensions are on screen constantly and are drawn as thin lines,
 *   exactly what a cutter path is, so the two were a glance apart. Drawn side by
 *   side at the unfocused path's own weight and opacity they were barely two
 *   colours. Now `#bef264`: 34.4 from anything, and the app keeps cyan.
 *
 * What is left, measured (CIE76 ΔE against src/view/colors.ts and the :root
 * tokens), closest first — none is an identity, and each is listed so the next
 * reader does not have to re-derive it:
 *
 * | palette         | nearest             | ΔE   | why it is tolerable          |
 * |-----------------|---------------------|------|------------------------------|
 * | `#f59e42` (1)   | `fixture`           |  9.9 | fixtures are drawn DASHED    |
 * | `#f5e04c` (5)   | `snapMarker`        | 11.6 | a snap mark is transient     |
 * | `#b97cf5` (4)   | `preview`           | 16.4 | a ghost is transient         |
 * | `#38bdf8` (0)   | `--accent`          | 24.5 | clear                        |
 * | `#4cdc9a` (2)   | `diffAdded`         | 24.9 | clear                        |
 * | `#fca5a5` (7)   | `entityConflict`    | 31.8 | clear                        |
 * | `#bef264` (6)   | `diffAdded`         | 34.4 | clear                        |
 * | `#e05a9f` (3)   | `entityConflict`    | 38.6 | clear                        |
 *
 * The three that remain under 20 are all TRANSIENT or DASHED marks, which is
 * the difference that makes them liveable: a snap glyph and a drag ghost are
 * gone by the time you look again, and a fixture is drawn dashed. The binding
 * constraint is now the orange against the fixture amber, not anything the
 * canvas draws solid and keeps.
 *
 * `test/toolpathPalette.test.ts` holds these numbers. Change a colour and it
 * tells you what the new distance is, so the table cannot quietly rot.
 */
export const TP_PALETTE = [
  "#38bdf8",
  "#f59e42",
  "#4cdc9a",
  "#e05a9f",
  "#b97cf5",
  "#f5e04c",
  "#bef264",
  "#fca5a5",
];

/** opId → palette index, per document. */
const byDoc = new WeakMap<CADDocument, Map<string, number>>();

function slots(doc: CADDocument): Map<string, number> {
  let m = byDoc.get(doc);
  if (!m) {
    m = new Map();
    byDoc.set(doc, m);
  }
  return m;
}

/** The lowest palette slot no live operation is using. */
function freeSlot(m: Map<string, number>): number {
  const used = new Set(m.values());
  for (let i = 0; i < TP_PALETTE.length; i++) if (!used.has(i)) return i;
  // More operations than colours: wrap, which is what the index version always
  // did. Two toolpaths then share a colour and the list order tells them apart.
  return m.size % TP_PALETTE.length;
}

/**
 * Reconcile a document's colour assignments with the operations it now has:
 * drop the ones whose operation is gone, and give a colour, in list order, to
 * any operation that does not have one.
 *
 * Called from `CamBar.renderOps`, which runs on every document change. List
 * order matters here and nowhere else — it is what makes a freshly opened file
 * colour its toolpaths top to bottom, the way the index version did.
 */
export function syncOpColors(doc: CADDocument): void {
  const m = slots(doc);
  const live = new Set(doc.operations.map((o) => o.id));
  for (const id of [...m.keys()]) if (!live.has(id)) m.delete(id);
  for (const op of doc.operations) {
    if (!m.has(op.id)) m.set(op.id, freeSlot(m));
  }
}

/**
 * The colour for one operation. Assigns one if the operation has not been seen
 * — so a caller that runs before {@link syncOpColors} still gets an answer
 * rather than a fallback that would disagree with the swatch.
 */
export function opColor(doc: CADDocument, opId: string): string {
  const m = slots(doc);
  let idx = m.get(opId);
  if (idx === undefined) {
    idx = freeSlot(m);
    m.set(opId, idx);
  }
  return TP_PALETTE[idx % TP_PALETTE.length];
}
