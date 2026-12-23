/**
 * "Engrave part names": the command, and what it says afterwards. Finding a
 * place for each name is generators/partLabels.ts.
 */

import { loadLibrary } from "../cam/toolLibrary";
import { initBundledFonts } from "../core/fontManager";
import {
  engravePartNames,
  type PartLabelOptions,
  type PartLabelReport,
  updatePartNames,
} from "../generators/partLabels";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import { partRows } from "./cutList";
import { partNameText } from "./generatorLabels";
import { toast } from "./toast";

const options = (): PartLabelOptions => ({
  library: loadLibrary(),
  say: partNameText,
  unnamed: (n) => t("parts.unnamed", { n }),
});

/** Which parts went without, and why. */
function skippedNotes(report: PartLabelReport): string[] {
  const names = (reason: string) =>
    report.skipped.filter((s) => s.reason === reason).map((s) => s.name);
  const noRoom = names("no-room");
  const noLetters = names("no-letters");
  return [
    ...(noRoom.length > 0 ? [t("parts.labelNoRoom", { names: noRoom.join(", ") })] : []),
    ...(noLetters.length > 0 ? [t("parts.labelNoLetters", { names: noLetters.join(", ") })] : []),
  ];
}

export async function engraveNames(doc: CADDocument, pushHistory: () => void): Promise<void> {
  if (partRows(doc).length === 0) {
    toast(t("nest.noParts"));
    return;
  }
  // A no-op once they are in. Without them there is no telling how long a name is.
  await initBundledFonts();
  pushHistory();
  const report = engravePartNames(doc, options());
  doc.emitChange();
  const said =
    report.changed > 0
      ? [tPlural("parts.labelled", report.changed)]
      : report.labelled > 0
        ? [t("parts.labelsUpToDate")]
        : [];
  toast([...said, ...skippedNotes(report)].join(" "), 7000);
}

/** After a rename in the Parts list. The caller has history and the change event. */
export function renameEngraved(doc: CADDocument): void {
  const notes = skippedNotes(updatePartNames(doc, options()));
  if (notes.length > 0) toast(notes.join(" "), 7000);
}
