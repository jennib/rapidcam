/**
 * Map a probe sketch's entities to overlay {@link PreviewShape}s so the
 * generator dialog can ghost its output on the canvas while the user types —
 * without committing anything to the document. Pure: reads the sketch, applies
 * `offset` arithmetically (probe entities are never translated), and returns
 * plain shape descriptors for the renderer's existing preview channel.
 *
 * The entity → shape mapping itself lives in `view/entityPreview.ts`, shared
 * with the pattern dialogs; this is the sketch-shaped door onto it.
 */

import type { PreviewShape } from "../view/overlay";
import { entityPreviews } from "../view/entityPreview";
import type { Pt, Sketch } from "./sketch";

export function sketchPreviews(sketch: Sketch, offset: Pt): PreviewShape[] {
  return entityPreviews(sketch.entities, offset);
}
