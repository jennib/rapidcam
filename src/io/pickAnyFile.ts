/**
 * Pick one file of any kind the app takes: a project to open, or a drawing, picture or
 * model to import.
 *
 * Through the system picker where the browser has one, because it comes with the handle
 * that lets a project opened here be saved back into its own file. An input element
 * everywhere else (Firefox, Safari), as for File → Open.
 */

import { IMPORT_ACCEPT, IMPORT_EXTENSIONS } from "../ui/fileDrop";

export interface PickedFile {
  file: File;
  /** What a Save writes to. Null where the browser gives none. */
  handle: FileSystemFileHandle | null;
}

/** The type each kind of import is offered under. A system picker wants one for every ending. */
function pickerTypes(): Record<string, string[]> {
  const isPicture = (ext: string) => /^\.(png|jpe?g|webp|bmp|gif)$/.test(ext);
  const pictures = IMPORT_EXTENSIONS.filter(isPicture);
  const rest = IMPORT_EXTENSIONS.filter((ext) => !isPicture(ext) && ext !== ".svg");
  return {
    "application/json": [".rcam"],
    "image/*": [...pictures, ".svg"],
    "application/octet-stream": rest,
  };
}

/** Null when the picker was closed without a choice; "unreadable" when the file could not be read. */
export async function pickAnyFile(description: string): Promise<PickedFile | null | "unreadable"> {
  if ("showOpenFilePicker" in window) {
    try {
      const [handle] = await (
        window as unknown as {
          showOpenFilePicker: (o: unknown) => Promise<FileSystemFileHandle[]>;
        }
      ).showOpenFilePicker({ types: [{ description, accept: pickerTypes() }] });
      return { file: await handle.getFile(), handle };
    } catch (e) {
      // Closing the picker is a choice, not a failure.
      return (e as Error).name === "AbortError" ? null : "unreadable";
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = `.rcam,${IMPORT_ACCEPT}`;
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      resolve(file ? { file, handle: null } : null);
    });
    input.click();
  });
}
