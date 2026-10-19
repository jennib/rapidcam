// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type OpenFileText, openFile } from "../src/io/fileio";
import { showError } from "../src/ui/errorNotice";

/**
 * File → Open through the File System Access picker (Chrome, Edge). The input-element
 * fallback is the branch the rest of the suite reaches; this is the picker's. What each
 * test guards: a `.rcam` that will not parse used to come back as `null`, exactly as a
 * cancel did, so the person picked a broken file and nothing happened. Cancelling must
 * stay silent, and a file the browser cannot read must say so.
 */

vi.mock("../src/ui/errorNotice", () => ({ showError: vi.fn() }));

const words: OpenFileText = {
  pickerDescription: "RapidCAM Project (.rcam)",
  notRcam: "NOT-RCAM",
  unreadable: "UNREADABLE",
};

/** A picker that hands back one file whose text comes from `contents`. */
const pickerReturning = (contents: () => Promise<string>, name = "Bracket.rcam") =>
  vi.fn(async () => [{ getFile: async () => ({ name, text: contents }) }]);

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("File → Open through the system picker", () => {
  it("a file that is not a .rcam says so, and opens nothing", async () => {
    vi.stubGlobal(
      "showOpenFilePicker",
      pickerReturning(async () => "this is not json"),
    );
    expect(await openFile(words)).toBeNull();
    expect(showError).toHaveBeenCalledTimes(1);
    expect(showError).toHaveBeenCalledWith("NOT-RCAM");
  });

  it("cancelling the picker is silent: AbortError is the person choosing not to open", async () => {
    vi.stubGlobal(
      "showOpenFilePicker",
      vi.fn(async () => {
        throw new DOMException("The user aborted a request.", "AbortError");
      }),
    );
    expect(await openFile(words)).toBeNull();
    expect(showError).not.toHaveBeenCalled();
  });

  it("a file the browser cannot read says so, rather than failing silently", async () => {
    vi.stubGlobal(
      "showOpenFilePicker",
      pickerReturning(async () => {
        throw new DOMException("The requested file could not be read.", "NotReadableError");
      }),
    );
    expect(await openFile(words)).toBeNull();
    expect(showError).toHaveBeenCalledTimes(1);
    expect(showError).toHaveBeenCalledWith("UNREADABLE");
  });

  it("a .rcam that parses opens under its name, and says nothing (control)", async () => {
    vi.stubGlobal(
      "showOpenFilePicker",
      pickerReturning(async () => JSON.stringify({ version: 3, name: "Bracket" })),
    );
    const opened = await openFile(words);
    expect(opened?.name).toBe("Bracket");
    expect(opened?.file.version).toBe(3);
    expect(showError).not.toHaveBeenCalled();
  });
});
