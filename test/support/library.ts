import { loadLibrary, removeTools } from "../../src/cam/toolLibrary";

/**
 * A tool library with no end mill in it, so a new toolpath starts on the
 * built-in ⌀6 mm cutter (`DEFAULTS`), in millimetres, as every new toolpath did
 * before they started on a library tool.
 *
 * For tests about something else (tab widths, area warnings) whose numbers were
 * worked out against that cutter. It is also a real case, not a stand-in: it is
 * what a person who has deleted every end mill gets. Which tool a new toolpath
 * starts on is test/toolsFromLibrary.test.ts's business.
 */
export function libraryWithoutEndMills(): void {
  localStorage.clear();
  removeTools(loadLibrary().filter((t) => t.toolType === "end-mill").map((t) => t.id));
}
