/**
 * Drop a file on the window to open or import it.
 *
 * Until this existed the app took no dropped files at all, and that is worse
 * than a missing feature. A page that does not cancel a file drop lets the
 * browser do what it does for any page: open the file in this tab. Drag a
 * `.svg` onto the editor and the editor is replaced by the picture. Dragging a
 * file in is the first thing someone bringing existing work reaches for, so the
 * rule here is that **a drop that carries files is always cancelled**, whether
 * or not RapidCAM knows what to do with it.
 *
 * What a drop does is what the matching menu item does, because it calls the
 * same importer. There is no second copy of "how to import a DXF" here; the
 * kind decides which existing path runs (see `main.ts`).
 */

import { t } from "../i18n";
import { toast } from "./toast";

export type DropKind = "rcam" | "setup" | "svg" | "dxf" | "stl" | "image";

/**
 * What a dropped file is, by name first and MIME type second.
 *
 * The same sets the Insert-menu pickers accept (`.svg,image/svg+xml`, `.dxf`,
 * `.stl`, png/jpeg/webp/bmp/gif), so a file the picker would offer is a file a
 * drop takes and nothing else is. SVG is checked before "image" because its MIME
 * type is `image/svg+xml`, and a drawing must not be read as a picture to carve.
 * Operating systems often report an empty type for `.stl`, `.dxf` and `.rcam`,
 * so the extension decides those.
 */
export function classifyDrop(name: string, mime: string): DropKind | null {
  const n = name.toLowerCase();
  if (n.endsWith(".rcam")) return "rcam";
  if (n.endsWith(".rcamsetup")) return "setup";
  if (n.endsWith(".svg") || mime === "image/svg+xml") return "svg";
  if (n.endsWith(".dxf")) return "dxf";
  if (n.endsWith(".stl")) return "stl";
  if (/\.(png|jpe?g|webp|bmp|gif)$/.test(n) || /^image\/(png|jpeg|webp|bmp|gif)$/.test(mime)) {
    return "image";
  }
  return null;
}

/**
 * What can be imported: every drop kind except `.rcam`, which is opened, and a setup
 * file, which is not a drawing. The start screen's Open or Import offers these beside
 * projects. `classifyDrop` must agree with this list; test/importAccept.test.ts holds
 * the two equal.
 */
export const IMPORT_EXTENSIONS = [
  ".svg",
  ".dxf",
  ".stl",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".gif",
];
/** The same list as a file picker's `accept` attribute. */
export const IMPORT_ACCEPT = IMPORT_EXTENSIONS.join(",");

export interface FileDropHandlers {
  /** Run the importer for `kind`. Errors surface through the importer's own dialogs. */
  onFile(kind: DropKind, file: File): Promise<unknown> | undefined;
}

/** True when the drag carries files (not a row dragged inside the app, which carries text). */
function carriesFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

/**
 * An editor dialog is open. The welcome screen is not one for this purpose:
 * dropping a design onto it is the natural way to start.
 */
function dialogOpen(): boolean {
  return document.querySelector(".tp-backdrop") != null;
}

/**
 * Listen for dropped files on the whole document. Returns the disposer, which
 * removes the listeners and the overlay.
 */
export function installFileDrop(handlers: FileDropHandlers): () => void {
  let depth = 0;
  let overlay: HTMLElement | null = null;

  const show = () => {
    if (overlay || dialogOpen()) return;
    overlay = document.createElement("div");
    overlay.className = "file-drop-overlay";
    overlay.setAttribute("aria-hidden", "true");
    const card = document.createElement("div");
    card.className = "file-drop-card";
    const title = document.createElement("div");
    title.className = "file-drop-title";
    title.textContent = t("fileDrop.title");
    const hint = document.createElement("div");
    hint.className = "file-drop-hint";
    hint.textContent = t("fileDrop.hint");
    card.append(title, hint);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  };
  const hide = () => {
    depth = 0;
    overlay?.remove();
    overlay = null;
  };

  const onDragEnter = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    depth++;
    show();
  };
  const onDragOver = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    // Without this the drop event never fires and the browser's own "open the
    // file" runs instead.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = dialogOpen() ? "none" : "copy";
  };
  const onDragLeave = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    depth = Math.max(0, depth - 1);
    // `relatedTarget` is null when the pointer left the window altogether, which
    // the enter/leave counter alone misses when a drag is cancelled with Escape.
    if (depth === 0 || e.relatedTarget === null) hide();
  };
  const onDrop = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    hide();
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    if (dialogOpen()) {
      toast(t("fileDrop.closeDialog"), 4000);
      return;
    }
    const known = files
      .map((file) => ({ file, kind: classifyDrop(file.name, file.type) }))
      .filter((f): f is { file: File; kind: DropKind } => f.kind !== null);
    if (known.length === 0) {
      toast(t("fileDrop.unsupported", { name: files[0].name }), 7000);
      return;
    }
    const [{ file, kind }] = known;
    if (files.length > 1) toast(t("fileDrop.oneAtATime", { name: file.name }), 5000);
    void handlers.onFile(kind, file);
  };

  document.addEventListener("dragenter", onDragEnter);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("dragleave", onDragLeave);
  document.addEventListener("drop", onDrop);
  return () => {
    document.removeEventListener("dragenter", onDragEnter);
    document.removeEventListener("dragover", onDragOver);
    document.removeEventListener("dragleave", onDragLeave);
    document.removeEventListener("drop", onDrop);
    hide();
  };
}
