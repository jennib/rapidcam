/**
 * Localized text for the parametric generators. The generators themselves are
 * headless (the CLI and MCP server run them), so their English stays in
 * src/generators and the UI looks each string up by id here, falling back to
 * the English it was given. The i18n test pins the English dictionary to the
 * generator definitions.
 */

import { findGenerator, type Generator } from "../generators/index";
import { pluginIdOf } from "../plugins/definition";
import type { PartNamer } from "../generators/partNames";
import type { NoteMessage, ParamSpec } from "../generators/sketch";
import { t, tPlural } from "../i18n";

function tOr(key: string, fallback: string): string {
  const s = t(key);
  return s !== key ? s : fallback;
}

export function generatorName(g: Pick<Generator, "id" | "name">): string {
  return tOr(`generators.${g.id}.name`, g.name);
}

/**
 * What to call the generator a feature was made with, in the properties panel
 * and in messages. A plugin generator that is not installed here is named by
 * its plugin's id — the only name the file carries.
 */
export function featureGeneratorName(generatorId: string): string {
  const gen = findGenerator(generatorId);
  if (gen) return generatorName(gen);
  return pluginIdOf(generatorId) ?? generatorId;
}

/** A generated part's name in the reader's language (generators/partNames.ts). */
export const partNameText: PartNamer = (label) =>
  label.i18n ? tOr(label.i18n, label.text) : label.text;

export function generatorDescription(g: Pick<Generator, "id" | "description">): string {
  return tOr(`generators.${g.id}.description`, g.description);
}

export function paramLabel(genId: string, spec: ParamSpec): string {
  if (spec.labelKey) {
    const key = `generators.${genId}.params.${spec.labelKey}`;
    const s = t(key, spec.labelParams);
    return s !== key ? s : (spec.label ?? spec.name);
  }
  return tOr(`generators.${genId}.params.${spec.name}`, spec.label ?? spec.name);
}

export function choiceLabel(
  genId: string,
  spec: ParamSpec,
  c: { value: number; label: string },
): string {
  return tOr(`generators.${genId}.choices.${spec.name}.${c.value}`, c.label);
}

/** A generator's advisory note in the reader's language; its English otherwise. */
export function noteText(n: NoteMessage): string {
  if (!n.key) return n.text;
  const key = `generatorNotes.${n.key}`;
  const s = n.count !== undefined ? tPlural(key, n.count, n.params) : t(key, n.params);
  return s.startsWith(key) ? n.text : s;
}
