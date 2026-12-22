/**
 * "These parts grew and no longer fit where they were nested — nest again?"
 *
 * Shown after a change rebuilt a generator (a new board thickness, a new joint
 * clearance, Edit…) and a part it kept in its nested place came out bigger and
 * now crowds a neighbour or runs past the stock (cam/nest/outgrown.ts decides).
 * Fusion marks an arrangement out of date when its parts change; this is that
 * prompt, with the fix one click away. Pre-flight's collision error stays the
 * net under it: nothing here is needed to stop a miscut.
 *
 * An insert that could not put every part on the stock (generators/placeOnStock.ts)
 * says so in the same box, since Nest is the answer to that too.
 *
 * `role="status"`, bottom-right, like the update notice: news, not a failure.
 * It goes away by itself once those parts change again (an undo, a drag, the
 * nest itself), because by then it describes a layout that no longer exists.
 */

import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";

/** The crowded parts' geometry, as one comparable string; null once any is gone. */
function footprint(doc: CADDocument, ids: readonly string[]): string | null {
  const parts: string[] = [];
  for (const id of ids) {
    const e = doc.entities.find((x) => x.id === id);
    if (!e) return null;
    const b = e.bounds();
    parts.push(`${b.min.x},${b.min.y},${b.max.x},${b.max.y}`);
  }
  return parts.join(";");
}

export function showRenestNotice(
  doc: CADDocument,
  crowded: readonly string[][],
  openNest: () => void,
  why: "outgrown" | "inserted" = "outgrown",
): void {
  document.querySelector(".renest-notice")?.remove();

  const box = document.createElement("div");
  box.className = "renest-notice";
  box.setAttribute("role", "status");

  const text = document.createElement("div");
  text.className = "renest-notice-text";
  const title = document.createElement("div");
  title.textContent = tPlural(why === "inserted" ? "nest.offStock" : "nest.outgrown", crowded.length);
  const hint = document.createElement("div");
  hint.className = "renest-notice-hint";
  hint.textContent = t(why === "inserted" ? "nest.offStockHint" : "nest.outgrownHint");
  text.append(title, hint);

  const ids = crowded.flat();
  const was = footprint(doc, ids);
  let off: (() => void) | null = null;
  const close = () => {
    off?.();
    off = null;
    box.remove();
  };
  off = doc.onChange(() => {
    if (footprint(doc, ids) !== was) close();
  });

  const go = document.createElement("button");
  go.type = "button";
  go.className = "renest-notice-go";
  go.textContent = t(why === "inserted" ? "nest.nestParts" : "nest.again");
  go.addEventListener("click", () => {
    close();
    openNest();
  });

  const later = document.createElement("button");
  later.type = "button";
  later.className = "renest-notice-later";
  later.textContent = t("export.later");
  later.addEventListener("click", close);

  box.append(text, go, later);
  document.body.appendChild(box);
}
