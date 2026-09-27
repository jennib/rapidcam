/**
 * Localized text for the parametric generators. The generators themselves are
 * headless (the CLI and MCP server run them), so their English stays in
 * src/generators and the UI looks each string up by id here, falling back to
 * the English it was given. The i18n test pins the English dictionary to the
 * generator definitions.
 */

import type { Generator } from "../generators/index";
import type { ParamSpec } from "../generators/sketch";
import { t } from "../i18n";

function tOr(key: string, fallback: string): string {
  const s = t(key);
  return s !== key ? s : fallback;
}

export function generatorName(g: Pick<Generator, "id" | "name">): string {
  return tOr(`generators.${g.id}.name`, g.name);
}

export function generatorDescription(g: Pick<Generator, "id" | "description">): string {
  return tOr(`generators.${g.id}.description`, g.description);
}

export function paramLabel(genId: string, spec: ParamSpec): string {
  return tOr(`generators.${genId}.params.${spec.name}`, spec.label ?? spec.name);
}

export function choiceLabel(
  genId: string,
  spec: ParamSpec,
  c: { value: number; label: string },
): string {
  return tOr(`generators.${genId}.choices.${spec.name}.${c.value}`, c.label);
}
