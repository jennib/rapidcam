import { describe, expect, test } from "vitest";
import { classifyDrop, IMPORT_ACCEPT, IMPORT_EXTENSIONS } from "../src/ui/fileDrop";

/**
 * The start screen's Open or Import offers IMPORT_EXTENSIONS and projects, then runs
 * the same classifier a drop uses. If the two disagree, a file the picker offers
 * is refused, or a file the drop takes is missing from the picker. Both lists are
 * written by hand, so these tests hold them equal.
 */
describe("the start screen's Open or Import takes what a drop takes", () => {
  test.each(IMPORT_EXTENSIONS)("%s is classified as a drawing or picture", (ext) => {
    const kind = classifyDrop(`part${ext}`, "");
    expect(kind, `${ext} is offered by the picker but refused by the drop`).not.toBeNull();
    expect(kind).not.toBe("rcam");
    expect(kind).not.toBe("setup");
  });

  test("the picker's accept attribute is exactly the same list", () => {
    expect(IMPORT_ACCEPT.split(",")).toEqual(IMPORT_EXTENSIONS);
  });

  test(".rcam is opened, not imported", () => {
    expect(IMPORT_EXTENSIONS).not.toContain(".rcam");
    expect(classifyDrop("part.rcam", "")).toBe("rcam");
  });
});
