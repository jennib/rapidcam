/** "Put on the 6 mm board": move parts to a sheet of another board (cam/boards.ts). */

import { adoptBoards, boardOfThickness, newBoard, putOnBoard } from "../cam/boards";
import { partsMovedRigidly } from "../cam/nest/nestDoc";
import type { PartInfo, PartRow } from "../cam/parts";
import { formatLength, parseLength } from "../core/units";
import { usualThinner } from "../generators/boxSizes";
import { t, tPlural } from "../i18n";
import type { Board, CADDocument } from "../model/document";
import { boardName } from "./boardNames";
import { promptDialog } from "./modal";
import { toast } from "./toast";

export interface PutOnBoardDeps {
  doc: CADDocument;
  pushHistory(): void;
  undo(): void;
  solve(): void;
}

/** The ones meant: those selected on the drawing when that is some of them, else all. */
function meant(doc: CADDocument, row: PartRow): PartInfo[] {
  const selected = new Set(doc.selected.map((e) => e.id));
  const picked = row.parts.filter((p) => p.outlineIds.every((id) => selected.has(id)));
  return picked.length > 0 ? picked : row.parts;
}

/** Ask how thick, and find or make the board. Undefined when they back out. */
async function askBoard(doc: CADDocument): Promise<Board | null | undefined> {
  const unit = doc.displayUnit;
  const text = await promptDialog({
    title: t("boards.newTitle"),
    label: t("boards.newThickness", { unit }),
    initial: String(Number(formatLength(usualThinner(doc.stockThickness), unit))),
  });
  if (text === null) return undefined;
  const mm = parseLength(text, unit);
  if (mm === null || !Number.isFinite(mm) || mm <= 0) {
    toast(t("boards.badThickness"));
    return undefined;
  }
  const have = boardOfThickness(doc.boards, doc.stockThickness, mm);
  return have === undefined ? newBoard(doc, mm) : have;
}

/** `to`: null for the stock, "new" to ask how thick a board. */
export async function movePartsToBoard(
  deps: PutOnBoardDeps,
  row: PartRow,
  to: Board | null | "new",
): Promise<void> {
  const { doc } = deps;
  const board = to === "new" ? await askBoard(doc) : to;
  if (board === undefined) return;
  const parts = meant(doc, row).filter((p) => p.board?.id !== board?.id || p.offSheet);
  if (parts.length === 0) {
    toast(t("boards.alreadyThere", { board: boardName(doc, board) }));
    return;
  }
  const first = new Set(parts.map((p) => p.outlineIds[0]));
  deps.pushHistory();
  if (board) adoptBoards(doc, [board]);
  const report = putOnBoard(doc, (p) => first.has(p.outlineIds[0]), board);
  if (!report) {
    deps.undo();
    toast(tPlural("boards.tooBig", parts.length), 8000);
    return;
  }
  deps.solve();
  if (!partsMovedRigidly(doc, report.expected)) {
    deps.undo();
    toast(t("boards.bent"), 9000);
    return;
  }
  doc.emitChange();
  const notes = [
    tPlural("boards.moved", parts.length - report.tooBig.length, { board: boardName(doc, board) }),
  ];
  if (report.tooBig.length > 0) notes.push(tPlural("boards.tooBig", report.tooBig.length));
  const removed = report.removedConstraints + report.removedDimensions;
  if (removed > 0) notes.push(tPlural("nest.removedLinks", removed));
  if (report.removedPatterns > 0) notes.push(tPlural("nest.removedPatterns", report.removedPatterns));
  toast(notes.join(" "), 7000);
}
