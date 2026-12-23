/**
 * A generated part keeps its shape when something is dimensioned to it.
 *
 * Its corners are ordinary points, so to the solver a hole 100 mm down from a
 * panel's top edge is an equation between the hole and one corner of the panel,
 * and it moved whichever cost less: half the hole, half the corner. Measured in
 * a cabinet whose side went from 900 to 1000 mm tall: one top corner came out
 * 50 mm lower than the other, and the profile toolpath cuts what is drawn.
 *
 * The generator says what the panel is; the hole is what the person placed on
 * it. So a generated shape tied to one of theirs is held still first, and theirs
 * moves. Only if that cannot satisfy it (the hole is locked, the panel itself is
 * dimensioned to another size) is the panel left free, as every shape is.
 */

import { type CADDocument, ORIGIN_ENTITY_ID } from "../model/document";
import { linkedTo, refsOf, remember, satisfied } from "./turnFirst";

/** The generated shapes to hold still while the rest is solved. Usually none. */
export function generatedToHold(
  doc: CADDocument,
  /** Shapes being dragged: those go where the pointer takes them. */
  dragged: ReadonlySet<string> = new Set(),
): Set<string> {
  const held = new Set<string>();
  if (doc.features.length === 0) return held;
  const ofFeature = new Set(doc.features.map((f) => f.groupId));
  const generated = new Set(
    doc.groups.filter((g) => ofFeature.has(g.id)).flatMap((g) => g.entityIds),
  );
  const still = new Set(doc.constraints.flatMap((c) => (c.type === "fixed" ? c.entities : [])));
  still.add(ORIGIN_ENTITY_ID);

  const links = [
    ...doc.constraints.filter((c) => c.type !== "fixed"),
    ...doc.dimensions.filter((d) => d.driving),
  ];
  for (const link of links) {
    const refs = refsOf(link);
    if (!refs.some((id) => !generated.has(id) && !still.has(id))) continue;
    for (const id of refs) if (generated.has(id) && !dragged.has(id)) held.add(id);
  }
  return held;
}

/**
 * Settle with the generated shapes held. Those that leave something unsatisfied
 * are let go, and the rest are still held. Null when that leaves none, with the
 * drawing as it was.
 */
export function settleHolding<R>(
  doc: CADDocument,
  held: ReadonlySet<string>,
  settle: (held: ReadonlySet<string>) => R,
): R | null {
  let hold = held;
  while (hold.size > 0) {
    const undo = remember(doc);
    const result = settle(hold);
    const met = [...hold].filter((id) => satisfied(doc, linkedTo(doc, [id])));
    if (met.length === hold.size) return result;
    undo();
    hold = new Set(met);
  }
  return null;
}
