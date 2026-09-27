/**
 * Localized names for model enums whose English tables live in `model/`
 * (`CONSTRAINT_LABELS`, `CORNER_TYPE_LABELS`). Those stay English for the
 * headless paths; the i18n test pins the English dictionary to them.
 */

import { t } from "../i18n";
import { CONSTRAINT_LABELS, type ConstraintType } from "../model/constraints";
import { CORNER_TYPE_LABELS, type CornerType } from "../model/entities";

export function constraintLabel(type: ConstraintType): string {
  const key = `constraints.${type}`;
  const s = t(key);
  return s === key ? (CONSTRAINT_LABELS[type] ?? type) : s;
}

const CORNER_KEYS: Record<CornerType, string> = {
  round: "properties.cornerRound",
  inverted: "properties.cornerInverted",
  chamfer: "properties.cornerChamfer",
};

export function cornerTypeLabel(type: CornerType): string {
  return CORNER_KEYS[type] ? t(CORNER_KEYS[type]) : CORNER_TYPE_LABELS[type];
}
