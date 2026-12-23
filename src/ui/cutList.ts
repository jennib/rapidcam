/**
 * The cut list: the parts of the drawing as rows for a spreadsheet, or for the
 * person at the saw. Tab-separated, which is what Excel, Google Sheets and
 * LibreOffice split into cells on paste.
 */

import { listParts, type PartRow } from "../cam/parts";
import type { MaterialId } from "../cam/materials";
import { formatLength } from "../core/units";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import { copyToClipboard } from "./clipboard";
import { partNameText } from "./generatorLabels";
import { materialLabel } from "./materialLabels";
import { toast } from "./toast";

/** The drawing's parts, named in the reader's language. */
export function partRows(doc: CADDocument): PartRow[] {
  return listParts(doc, partNameText);
}

/** What to call a row: the name it was given, or its number. */
export function partRowName(row: Pick<PartRow, "name" | "number">): string {
  return row.name ?? t("parts.unnamed", { n: row.number });
}

/**
 * Text that stays text in a spreadsheet. A tab or a new line would break the
 * row up, and a cell that starts with one of these is run as a formula: a name
 * comes out of a file, and the file can be someone else's.
 */
function cell(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return /^[=+\-@]/.test(flat) ? `'${flat}` : flat;
}

const materialText = (id: MaterialId | undefined): string => (id ? materialLabel(id) : "");

/** The cut list as text, header first, in the drawing's own unit. */
export function cutListText(doc: CADDocument, rows: readonly PartRow[]): string {
  const unit = doc.displayUnit;
  const len = (mm: number) => formatLength(mm, unit);
  const materialOf = (r: PartRow) => r.board?.material ?? doc.material;
  const material = rows.some(materialOf);
  // Only when some part has one: most drawings say nothing about grain.
  const grain = rows.some((r) => r.grain);
  const head = [
    t("parts.colPart"),
    t("parts.colQty"),
    t("parts.colLength", { unit }),
    t("parts.colWidth", { unit }),
    t("parts.colThickness", { unit }),
    ...(grain ? [t("parts.colGrain")] : []),
    ...(material ? [t("parts.colMaterial")] : []),
  ];
  const lines = rows.map((r) => [
    cell(partRowName(r)),
    String(r.parts.length),
    len(r.length),
    len(r.width),
    len(r.board?.thickness ?? doc.stockThickness),
    ...(grain ? [r.grain ? t(r.grain === "length" ? "parts.grainLength" : "parts.grainWidth") : ""] : []),
    ...(material ? [cell(materialText(materialOf(r)))] : []),
  ]);
  return [head, ...lines].map((l) => l.join("\t")).join("\n");
}

/** Copy the drawing's cut list, and say so, or say why not. */
export async function copyCutList(doc: CADDocument): Promise<void> {
  const rows = partRows(doc);
  if (rows.length === 0) {
    toast(t("nest.noParts"));
    return;
  }
  const count = rows.reduce((n, r) => n + r.parts.length, 0);
  const ok = await copyToClipboard(cutListText(doc, rows));
  toast(ok ? tPlural("parts.copied", count) : t("parts.copyFailed"));
}
