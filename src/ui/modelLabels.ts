/**
 * Localized names for model enums whose English tables live in `model/`
 * (`CONSTRAINT_LABELS`, `CORNER_TYPE_LABELS`). Those stay English for the
 * headless paths; the i18n test pins the English dictionary to them.
 */

import { TOOL_TYPE_LABELS, type ToolType } from "../cam/types";
import { t } from "../i18n";
import { CONSTRAINT_LABELS, type ConstraintType } from "../model/constraints";
import { MACHINE_KINDS, type MachineKind } from "../model/document";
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

const TOOL_TYPE_KEYS: Record<ToolType, string> = {
  "end-mill": "toolTypes.endMill",
  "ball-nose": "toolTypes.ballNose",
  "v-bit": "toolTypes.vBit",
  drill: "toolTypes.drill",
  "tapered-ball-nose": "toolTypes.taperedBallNose",
  "thread-mill": "toolTypes.threadMill",
};

/**
 * A tool type's name in the reader's language. Lives in the UI, not beside
 * `TOOL_TYPE_LABELS` in cam/types: `cam/` is headless (CLI, MCP, the G-code
 * worker) and importing i18n there bundled every dictionary into all of them.
 */
export function getToolTypeLabel(type: ToolType): string {
  const key = TOOL_TYPE_KEYS[type];
  const s = key ? t(key) : key;
  return s && s !== key ? s : (TOOL_TYPE_LABELS[type] ?? type);
}

const MACHINE_KIND_KEYS: Record<MachineKind, string> = {
  mill: "machineKinds.mill",
  "mill-rotary": "machineKinds.millRotary",
  laser: "machineKinds.laser",
  "laser-rotary": "machineKinds.laserRotary",
  tufting: "machineKinds.tufting",
};

/** A machine kind's menu label in the reader's language (English: `MACHINE_KINDS`). */
export function getMachineKindLabel(kind: MachineKind): string {
  const key = MACHINE_KIND_KEYS[kind];
  const s = key ? t(key) : key;
  if (s && s !== key) return s;
  return MACHINE_KINDS.find(([k]) => k === kind)?.[1] ?? kind;
}
