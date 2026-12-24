/**
 * "At the machine", in words: the stock, where zero goes, which bits and when,
 * and what the cut does. One list, shown in the export window and printed on the
 * setup sheet, so the two can never say different things.
 *
 * What the program does comes from the program ({@link ../cam/jobFacts}). What
 * only the person can do (put the board on, set zero) comes from the drawing,
 * because no program can say it.
 */

import type { CAMOperation } from "../cam/types";
import type { BitChange, BitLoad, JobFacts } from "../cam/jobFacts";
import { formatLength } from "../core/units";
import { t } from "../i18n";
import { type CADDocument, stockFootprint } from "../model/document";
import { materialLabel } from "./materialLabels";
import { getToolTypeLabel } from "./modelLabels";

export interface SetupRow {
  label: string;
  lines: { text: string; warn?: boolean }[];
}

/** Below this a cut is "exactly" through, or exactly at the edge: under what a bit can hold. */
const LEVEL = 0.005;

/** A length as a person writes it: 18 mm, 12.7 mm, 0.75 in. */
function len(mm: number, doc: Pick<CADDocument, "displayUnit">): string {
  const unit = doc.displayUnit;
  return `${Number(formatLength(mm, unit))} ${unit}`;
}

/** Only the spoilboard is cut: no stock on the machine, and zero is on the board itself. */
function surfacesSpoilboard(ops: readonly CAMOperation[]): boolean {
  return ops.length > 0 && ops.every((op) => op.type === "face" && op.faceTarget === "bed");
}

function stockLines(doc: CADDocument, bare: boolean): SetupRow["lines"] {
  if (bare) return [{ text: t("setupSheet.noStock") }];
  const s = doc.stock;
  const size =
    s.kind === "cylinder"
      ? t("setupSheet.cylinder", { diameter: len(s.diameter, doc), length: len(s.length, doc) })
      : [stockFootprint(doc).width, stockFootprint(doc).height, ...(flat(doc) ? [] : [doc.stockThickness])]
          .map((v) => Number(formatLength(v, doc.displayUnit)))
          .join(" × ") + ` ${doc.displayUnit}`;
  return [{ text: doc.material ? `${size}, ${materialLabel(doc.material)}` : size }];
}

/** A laser and a tufting gun: no depth, so no thickness and no height of zero. */
const flat = (doc: CADDocument): boolean => doc.isLaser || doc.isTufting;

function zeroLines(doc: CADDocument, bare: boolean): SetupRow["lines"] {
  if (bare) return [{ text: t("setupSheet.zeroSpoilboard") }];
  const s = doc.stock;
  if (s.kind === "cylinder" && doc.rotary) {
    // The drawing's other side is wrapped round: along the length there is an end
    // to measure from, and the turn starts wherever the cylinder happens to stand.
    const { wrapAxis, axisWord, zero } = doc.rotary;
    return [
      { text: t(`setupSheet.zeroEnd.${wrapAxis === "y" ? doc.origin.x : doc.origin.y}`) },
      {
        text:
          zero === "center"
            ? t("setupSheet.zeroAxis", { radius: len(s.diameter / 2, doc) })
            : t("setupSheet.zeroCylinderTop"),
      },
      { text: t("setupSheet.zeroTurn", { axis: axisWord }) },
    ];
  }
  const lines = [{ text: t(`setupSheet.zeroAt.${doc.origin.x}-${doc.origin.y}`) }];
  if (!flat(doc)) {
    lines.push({ text: t(doc.origin.z === "bed" ? "setupSheet.zeroBed" : "setupSheet.zeroTop") });
  }
  return lines;
}

const CHANGE: Record<BitChange, string> = {
  first: "setupSheet.bitFirst",
  changer: "setupSheet.bitChanger",
  stops: "setupSheet.bitStops",
  "runs-on": "setupSheet.bitRunsOn",
};

/** "T2 · End Mill 6 mm". */
export function bitName(bit: BitLoad, doc: Pick<CADDocument, "displayUnit">): string {
  const kind = bit.kind === "drag-knife" ? t("setupSheet.dragKnife") : getToolTypeLabel(bit.kind);
  const size = bit.diameter === undefined ? "" : ` ${len(bit.diameter, doc)}`;
  const angle = bit.angle === undefined || bit.kind === "drill" ? "" : `, ${bit.angle}°`;
  return `T${bit.tool} · ${kind}${size}${angle}`;
}

function bitLines(facts: JobFacts, doc: CADDocument): SetupRow["lines"] {
  return facts.bits.map((bit) => ({
    text: t("setupSheet.bit", {
      bit: bitName(bit, doc),
      when: t(CHANGE[bit.change]),
      depth: len(bit.depth, doc),
      toolpaths: bit.ops.join(", "),
    }),
    ...(bit.change === "runs-on" ? { warn: true } : {}),
  }));
}

function cutLines(facts: JobFacts, doc: CADDocument, bare: boolean): SetupRow["lines"] {
  if (facts.depth === 0) return [];
  if (bare) return [{ text: t("setupSheet.depth", { depth: len(facts.depth, doc) }) }];
  const depth = len(facts.depth, doc);
  const under =
    facts.below > LEVEL
      ? t("setupSheet.depthBelow", { depth, below: len(facts.below, doc) })
      : facts.below < -LEVEL
        ? t("setupSheet.depthLeft", { depth, left: len(-facts.below, doc) })
        : t("setupSheet.depthThrough", { depth });
  const sides = (["left", "right", "front", "back"] as const)
    .filter((side) => facts.past[side] > LEVEL)
    .map((side) => t(`setupSheet.past.${side}`, { reach: len(facts.past[side], doc) }));
  return [
    { text: under },
    {
      text: sides.length > 0 ? t("setupSheet.reaches", { sides: sides.join(", ") }) : t("setupSheet.inside"),
    },
  ];
}

/**
 * The rows for one program, which cuts `ops`. `facts` is null for a program that has no bits to
 * read (a laser, a tufting gun). On a cylinder the program turns instead of
 * travelling, so what it says about depth and reach is not measured there.
 */
export function setupRows(
  doc: CADDocument,
  ops: readonly CAMOperation[],
  facts: JobFacts | null,
): SetupRow[] {
  const bare = surfacesSpoilboard(ops);
  const rows: SetupRow[] = [
    { label: t("setupSheet.stock"), lines: stockLines(doc, bare) },
    { label: t("setupSheet.zero"), lines: zeroLines(doc, bare) },
  ];
  if (facts && !flat(doc)) {
    rows.push({ label: t("setupSheet.bits"), lines: bitLines(facts, doc) });
    if (!doc.isRotary) rows.push({ label: t("setupSheet.cut"), lines: cutLines(facts, doc, bare) });
  }
  return rows.filter((r) => r.lines.length > 0);
}
