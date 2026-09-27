/**
 * Localized names for the laser enums. `cam/` is headless (the CLI and MCP
 * server post programs with it), so its label tables stay English; the UI
 * reads these instead.
 */

import type { DitherMode } from "../cam/dither";
import { DITHER_LABELS } from "../cam/dither";
import type { LaserPresetKind } from "../cam/laserPresets";
import type { LaserJobKind } from "../cam/types";
import { t } from "../i18n";

/** Dropdown label for a dither mode. The algorithm names are proper nouns. */
export function ditherLabel(mode: DitherMode): string {
  if (mode === "none") return t("laser.ditherOff");
  if (mode === "ordered") return t("laser.ditherOrdered");
  return DITHER_LABELS[mode];
}

/** What a layer is for, in the layers panel's job menu (same order as cam/laserJob). */
export function jobKindLabels(): Record<LaserJobKind, string> {
  return {
    cut: t("laser.jobCut"),
    score: t("laser.jobScore"),
    engrave: t("laser.jobEngrave"),
    fill: t("laser.jobFill"),
  };
}

/** The lower-case noun a preset kind reads as inside a sentence. */
export function presetKindLabel(kind: LaserPresetKind): string {
  switch (kind) {
    case "cut":
      return t("laser.presetKindCut");
    case "engrave":
      return t("laser.presetKindEngrave");
    case "score":
      return t("laser.presetKindScore");
  }
}
