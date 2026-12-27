/**
 * What a generator's parts are called.
 *
 * A generator names its pieces by key so a rebuild can tell them apart
 * (`s.key("front-wall")`). That key is also the only record of which piece is
 * which, so the name a person sees is made from it here.
 *
 * The name is written on the piece's outline when it is inserted, as if typed
 * there, and is theirs from then on (cam/parts.ts says why it lives there).
 */

import type { CADDocument } from "../model/document";
import type { Entity } from "../model/entities";
import type { Sketch } from "./sketch";

/** A name in English, and where its translations are (none for a plugin's own words). */
export interface PartLabel {
  i18n?: string;
  text: string;
}

/**
 * Turns a label into the reader's language. The generators are headless, so
 * they only know the English: the app passes `partNameText` (ui/generatorLabels.ts).
 */
export type PartNamer = (label: PartLabel) => string;

const english: PartNamer = (label) => label.text;

/** Entity key, its string in the `partNames` section, and that string in English. */
export const PART_NAMES: readonly (readonly [string, string, string])[] = [
  ["front-wall", "frontWall", "Front wall"],
  ["back-wall", "backWall", "Back wall"],
  ["left-wall", "leftWall", "Left wall"],
  ["right-wall", "rightWall", "Right wall"],
  ["bottom", "bottom", "Bottom"],
  ["bottom-panel", "bottom", "Bottom"],
  ["panel-bottom", "bottom", "Bottom"],
  ["panel-top", "top", "Top"],
  ["lid", "lid", "Lid"],
  ["lid-panel", "lid", "Lid"],
  ["side-left", "leftSide", "Left side"],
  ["side-right", "rightSide", "Right side"],
  ["shelf", "shelf", "Shelf"],
  ["lengthwise", "lengthwise", "Lengthwise board"],
  ["crosswise", "crosswise", "Crosswise board"],
  ["upright", "upright", "Upright"],
  ["base", "base", "Base"],
  ["plate", "plate", "Plate"],
  ["key", "key", "Test key"],
  ["fingers", "fingers", "Fingers"],
  ["slots", "slots", "Slots"],
];

/** A number on the end only tells equal pieces apart: shelf-1 and shelf-2 are two of one part. */
const kindOf = (key: string): string => key.replace(/-\d+$/, "");

function knownLabel(key: string): PartLabel | null {
  const kind = kindOf(key);
  const row = PART_NAMES.find(([k]) => k === kind);
  return row ? { i18n: `partNames.${row[1]}`, text: row[2] } : null;
}

/** The label for a piece keyed `key`; one with no entry (a plugin's) is spelled out. */
function labelForKey(key: string): PartLabel {
  const known = knownLabel(key);
  if (known) return known;
  const words = kindOf(key).replace(/[-_]+/g, " ").trim();
  return { text: words.charAt(0).toUpperCase() + words.slice(1) };
}

/** The entities of `sketch` that a piece is cut out along. */
function outlines(sketch: Sketch): Set<Entity> {
  const out = new Set<Entity>();
  for (const op of sketch.opSuggestions) {
    if (op.kind === "profile-outside") for (const h of op.targets) out.add(h.entity);
  }
  return out;
}

/** Write each piece's name on its outline. One that already has a name keeps it. */
export function nameSketchParts(
  gen: { id: string; name: string },
  sketch: Sketch,
  say: PartNamer = english,
): void {
  const cutOut = outlines(sketch);
  sketch.entities.forEach((e, i) => {
    if (!cutOut.has(e) || e.name) return;
    const key = sketch.entityKeys[i];
    // The only piece there is: "Spur Gear" says more than "Body".
    if (cutOut.size === 1) e.name = say({ i18n: `generators.${gen.id}.name`, text: gen.name });
    else if (key) e.name = say(labelForKey(key));
  });
}

/**
 * The name for a generated piece whose outline carries none: one inserted
 * before pieces were named. Null when it is nobody's, or its key is not one of
 * the names above (a lone "outer" or "body" would say nothing).
 */
export function generatedPartName(
  doc: CADDocument,
  entityId: string,
  say: PartNamer = english,
): string | null {
  for (const f of doc.features) {
    for (const [key, id] of Object.entries(f.keyIds ?? {})) {
      if (id !== entityId) continue;
      const label = knownLabel(key);
      return label && say(label);
    }
  }
  return null;
}
