/**
 * "At the machine", in words: the stock, where zero goes, which bits and when,
 * and what the cut does. One list, shown in the export window and printed on the
 * setup sheet, so the two can never say different things.
 *
 * What the program does comes from the program ({@link ../cam/jobFacts}). What
 * only the person can do (put the board on, set zero) comes from the drawing,
 * because no program can say it.
 */

import { type CAMOperation, resolveOpLaser } from "../cam/types";
import type { BitChange, BitLoad, CutRates, JobFacts, LaserFacts } from "../cam/jobFacts";
import { formatFeed, formatLength } from "../core/units";
import { t, tPlural } from "../i18n";
import { type CADDocument, stockFootprint } from "../model/document";
import { materialLabel } from "./materialLabels";
import { getToolTypeLabel } from "./modelLabels";

export interface SetupRow {
  label: string;
  /** `sub`: belongs to the line above it, and is set in from it. */
  lines: { text: string; warn?: boolean; sub?: boolean }[];
}

/** Which program of a job of two this is, where that changes what to do at the machine. */
export type ProgramPart =
  | { kind: "side-a"; pins: number }
  | { kind: "side-b"; axis: "h" | "v"; pins: number }
  | { kind: "pocket" }
  /** `needs`: how big its board must be at least, when the drawn stock is too small. */
  | { kind: "plug"; needs?: { widthMM: number; heightMM: number; thicknessMM: number } };

/**
 * Side B's zero is side A's: the turned board lies in the same place, and only its
 * new top face is somewhere else (cam/flip.ts mirrors the drawing, never the zero).
 */
function partLines(part: ProgramPart, doc: CADDocument): SetupRow["lines"] {
  switch (part.kind) {
    case "side-a":
      return [
        { text: t("setupSheet.sideA") },
        ...(part.pins > 0 ? [{ text: t("setupSheet.sideAPins", { count: String(part.pins) }) }] : []),
      ];
    case "side-b":
      return [
        { text: t(part.axis === "h" ? "setupSheet.sideBLeftRight" : "setupSheet.sideBFrontBack") },
        { text: t(part.pins > 0 ? "setupSheet.sideBPins" : "setupSheet.sideBNoPins") },
        { text: t(doc.origin.z === "bed" ? "setupSheet.sideBZeroBed" : "setupSheet.sideBZeroTop") },
      ];
    case "pocket":
      return [{ text: t("setupSheet.boardPocket") }];
    case "plug":
      return [
        { text: t("setupSheet.boardPlug") },
        ...(part.needs
          ? [
              {
                text: t("setupSheet.boardPlugNeeds", {
                  w: len(part.needs.widthMM, doc),
                  h: len(part.needs.heightMM, doc),
                  t: len(part.needs.thicknessMM, doc),
                }),
                warn: true,
              },
            ]
          : []),
      ];
  }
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
      : [stockFootprint(doc).width, stockFootprint(doc).height, doc.stockThickness]
          .map((v) => Number(formatLength(v, doc.displayUnit)))
          .join(" × ") + ` ${doc.displayUnit}`;
  return [{ text: doc.material ? `${size}, ${materialLabel(doc.material)}` : size }];
}

/** A laser and a tufting gun: no depth, and no height of zero. */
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

/** The lowest and the highest, once when they read the same: "600–1000". */
function range(values: readonly number[], format: (v: number) => string): string {
  const [low, high] = [format(values[0]), format(values[values.length - 1])];
  return low === high ? low : `${low}–${high}`;
}

/** Feeds as exact as the toolpath dialog shows them: "1000 mm/min", "39.4 in/min". */
function feed(values: readonly number[], doc: Pick<CADDocument, "displayUnit">): string {
  const unit = doc.displayUnit;
  return `${range(values, (v) => String(Number(formatFeed(v, unit))))} ${unit}/min`;
}

function ratesText(r: CutRates, doc: CADDocument): string {
  const speeds = r.rpm.filter((v) => v > 0);
  return [
    ...(speeds.length > 0 ? [t("setupSheet.rpm", { speed: range(speeds, String) })] : []),
    ...(r.cut.length > 0 ? [t("setupSheet.cutFeed", { feed: feed(r.cut, doc) })] : []),
    ...(r.plunge.length > 0 ? [t("setupSheet.plungeFeed", { feed: feed(r.plunge, doc) })] : []),
    ...(r.perMove ? [t("setupSheet.feedPerMove")] : []),
  ].join(", ");
}

/** A bit's speeds under its own line; by toolpath only where they are not all the same. */
function rateLines(bit: BitLoad, doc: CADDocument): SetupRow["lines"] {
  const lines: SetupRow["lines"] = bit.rates.map((r) => ({
    text:
      bit.rates.length === 1
        ? ratesText(r, doc)
        : t("setupSheet.forToolpaths", { toolpaths: r.ops.join(", "), settings: ratesText(r, doc) }),
    sub: true,
  }));
  if (bit.rates.some((r) => r.rpm.includes(0))) lines.push({ text: t("setupSheet.noRpm"), warn: true, sub: true });
  return lines;
}

function bitLines(facts: JobFacts, doc: CADDocument): SetupRow["lines"] {
  return facts.bits.flatMap((bit) => [
    {
      text: t("setupSheet.bit", {
        bit: bitName(bit, doc),
        when: t(CHANGE[bit.change]),
        depth: len(bit.depth, doc),
        toolpaths: bit.ops.join(", "),
      }),
      ...(bit.change === "runs-on" ? { warn: true } : {}),
    },
    ...rateLines(bit, doc),
  ]);
}

/**
 * What the beam does, a line for each set of settings. The kerf is the one thing here that
 * is not in the program: it only moved the path, so it is read from the toolpath.
 */
function beamLines(facts: LaserFacts, ops: readonly CAMOperation[], doc: CADDocument): SetupRow["lines"] {
  const bySettings = new Map<string, string[]>();
  facts.cuts.forEach((cut, i) => {
    if (!cut) return;
    const op = facts.cuts.length === ops.length ? resolveOpLaser(ops[i], doc.layers, doc.entities) : null;
    const kerf = op?.type === "profile" && op.side !== "on" ? (op.kerfWidth ?? 0) : 0;
    const settings = [
      t(cut.varies ? "setupSheet.powerUpTo" : "setupSheet.power", {
        percent: String(cut.percent),
        s: `S${cut.s}`,
      }),
      feed(cut.feed, doc),
      tPlural("setupSheet.passes", cut.passes),
      ...(kerf > 0 ? [t("setupSheet.kerf", { kerf: len(kerf, doc) })] : []),
    ].join(", ");
    bySettings.set(settings, [...(bySettings.get(settings) ?? []), op?.name ?? cut.name]);
  });
  return [...bySettings].map(([settings, names]) => ({
    text: t("setupSheet.forToolpaths", { toolpaths: names.join(", "), settings }),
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
 * The rows for one program, which cuts `ops`. `facts` is null for a program there is
 * nothing to read from (a tufting gun). On a cylinder the program turns instead of
 * travelling, so what it says about depth and reach is not measured there.
 */
export function setupRows(
  doc: CADDocument,
  ops: readonly CAMOperation[],
  facts: JobFacts | LaserFacts | null,
  part?: ProgramPart,
): SetupRow[] {
  const bare = surfacesSpoilboard(ops);
  const rows: SetupRow[] = [
    ...(part ? [{ label: t("setupSheet.part"), lines: partLines(part, doc) }] : []),
    { label: t("setupSheet.stock"), lines: stockLines(doc, bare) },
    { label: t("setupSheet.zero"), lines: zeroLines(doc, bare) },
  ];
  if (facts && "cuts" in facts) {
    rows.push({ label: t("setupSheet.laser"), lines: beamLines(facts, ops, doc) });
  } else if (facts && !flat(doc)) {
    rows.push({ label: t("setupSheet.bits"), lines: bitLines(facts, doc) });
    if (!doc.isRotary) rows.push({ label: t("setupSheet.cut"), lines: cutLines(facts, doc, bare) });
  }
  return rows.filter((r) => r.lines.length > 0);
}
