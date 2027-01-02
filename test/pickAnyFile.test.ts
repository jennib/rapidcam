// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { pickAnyFile } from "../src/io/pickAnyFile";
import { IMPORT_EXTENSIONS } from "../src/ui/fileDrop";

/**
 * The start screen has one way in for a file, and it has to offer every kind the app
 * takes: what the picker leaves out cannot be chosen, and nothing says why.
 */

const win = window as unknown as { showOpenFilePicker?: unknown };
afterEach(() => {
  delete win.showOpenFilePicker;
  vi.restoreAllMocks();
});

const everything = [".rcam", ...IMPORT_EXTENSIONS].sort();

describe("with a system file picker", () => {
  test("offers a project and every kind that can be imported", async () => {
    const picker = vi.fn(async (_: { types: { accept: Record<string, string[]> }[] }) => [
      { getFile: async () => new File(["x"], "a.stl") },
    ]);
    win.showOpenFilePicker = picker;
    await pickAnyFile("Anything");
    const { accept } = picker.mock.calls[0][0].types[0];
    expect(Object.values(accept).flat().sort()).toEqual(everything);
  });

  test("keeps the handle, so that a project saves back into its own file", async () => {
    const handle = { getFile: async () => new File(["{}"], "part.rcam") };
    win.showOpenFilePicker = async () => [handle];
    const picked = await pickAnyFile("Anything");
    expect(picked).toMatchObject({ handle });
    expect((picked as { file: File }).file.name).toBe("part.rcam");
  });

  test("closing it is not an error, and a file that cannot be read is one", async () => {
    win.showOpenFilePicker = async () => {
      throw new DOMException("closed", "AbortError");
    };
    expect(await pickAnyFile("Anything")).toBeNull();
    win.showOpenFilePicker = async () => [
      {
        getFile: async () => {
          throw new DOMException("gone", "NotFoundError");
        },
      },
    ];
    expect(await pickAnyFile("Anything")).toBe("unreadable");
  });
});

describe("without one, as in Firefox", () => {
  /** The input element it opens, caught at its click. */
  function caught(): HTMLInputElement[] {
    const inputs: HTMLInputElement[] = [];
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
      this: HTMLInputElement,
    ) {
      inputs.push(this);
    });
    return inputs;
  }

  test("offers the same kinds", () => {
    const inputs = caught();
    void pickAnyFile("Anything");
    expect(inputs[0].accept.split(",").sort()).toEqual(everything);
  });

  test("closing it ends the wait", async () => {
    const inputs = caught();
    const picked = pickAnyFile("Anything");
    inputs[0].dispatchEvent(new Event("cancel"));
    expect(await picked).toBeNull();
  });
});
