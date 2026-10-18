// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";

/**
 * `<html lang>` follows the language the interface is in.
 *
 * index.html declares "en" and nothing ever updated it, so a session switched to French or Chinese
 * still told the browser, screen readers and spellcheck that the page was English. Each test loads a
 * fresh copy of the i18n module, because the first sync happens at import.
 */

const htmlLang = () => document.documentElement.lang;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = "en"; // what index.html ships
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("at load", () => {
  it.each([
    ["es", "es"],
    ["fr", "fr"],
    ["de", "de"],
    ["zh-CN", "zh-CN"],
  ])("a saved %s is on the page from the start", async (saved, expected) => {
    localStorage.setItem(StorageKeys.locale, saved);

    await import("../src/i18n");

    expect(htmlLang()).toBe(expected);
  });

  it("with nothing saved it follows the system language", async () => {
    vi.stubGlobal("navigator", { language: "es-ES", languages: ["es-ES"] });

    await import("../src/i18n");

    expect(htmlLang()).toBe("es");
  });

  it("importing it with no document at all (the headless CLI and MCP) does not throw", async () => {
    vi.stubGlobal("document", undefined);

    await expect(import("../src/i18n")).resolves.toBeDefined();
  });
});

describe("when the setting changes", () => {
  it.each([
    ["es", "es"],
    ["fr", "fr"],
    ["de", "de"],
    ["zh-CN", "zh-CN"],
    ["en", "en"],
  ])("choosing %s makes <html lang> %s", async (choice, expected) => {
    const { setLocaleSetting } = await import("../src/i18n");
    // Start somewhere else, so a no-op could not pass for a change.
    document.documentElement.lang = "xx";

    setLocaleSetting(choice as "es" | "fr" | "de" | "zh-CN" | "en");

    expect(htmlLang()).toBe(expected);
  });

  it("Auto goes back to the system language", async () => {
    const { setLocaleSetting } = await import("../src/i18n");
    setLocaleSetting("fr");
    expect(htmlLang()).toBe("fr"); // control: it really was French
    vi.stubGlobal("navigator", { language: "zh-CN", languages: ["zh-CN"] });

    setLocaleSetting("auto");

    expect(htmlLang()).toBe("zh-CN");
  });

  it("a listener that re-renders already sees the new language", async () => {
    const { setLocaleSetting, onLocaleChange } = await import("../src/i18n");
    let seenByListener = "";
    onLocaleChange(() => {
      seenByListener = htmlLang();
    });

    setLocaleSetting("fr");

    expect(seenByListener).toBe("fr");
  });

  it("with no document it still saves the setting and tells its listeners", async () => {
    const { setLocaleSetting, onLocaleChange, getLocaleSetting } = await import("../src/i18n");
    const heard = vi.fn();
    onLocaleChange(heard);
    vi.stubGlobal("document", undefined);

    expect(() => setLocaleSetting("fr")).not.toThrow();

    expect(heard).toHaveBeenCalledWith("fr");
    expect(getLocaleSetting()).toBe("fr");
  });
});
