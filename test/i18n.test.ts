// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { StorageKeys } from "../src/core/storageKeys";
import {
  detectSystemLocale,
  getLocaleSetting,
  normalizeLocale,
  onLocaleChange,
  setLocaleSetting,
  t,
} from "../src/i18n";
import { en } from "../src/i18n/locales/en";
import { fr } from "../src/i18n/locales/fr";
import { zh } from "../src/i18n/locales/zh";
import { LanguageMenu } from "../src/ui/languageMenu";

describe("i18n language detection and normalization", () => {
  it("normalizes locale tags accurately", () => {
    expect(normalizeLocale("fr-FR")).toBe("fr");
    expect(normalizeLocale("fr-CA")).toBe("fr");
    expect(normalizeLocale("fr")).toBe("fr");
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("en-GB")).toBe("en");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("de-DE")).toBeNull();
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(null)).toBeNull();
  });

  it("prioritizes desktop bridge override over navigator", () => {
    expect(detectSystemLocale("fr-FR")).toBe("fr");
    expect(detectSystemLocale("zh-CN")).toBe("zh-CN");
  });

  it("falls back to en when no supported languages match", () => {
    expect(detectSystemLocale("de-DE")).toBe("en");
  });
});

describe("i18n dictionaries parity", () => {
  it("ensures French dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        expect(
          targetObj,
          `French dictionary missing key: ${fullKey}`,
        ).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(
      en as unknown as Record<string, unknown>,
      fr as unknown as Record<string, unknown>,
    );
  });

  it("ensures Chinese dictionary contains all English keys with non-empty strings", () => {
    function verifyKeys(
      enObj: Record<string, unknown>,
      targetObj: Record<string, unknown>,
      prefix = "",
    ) {
      for (const [key, enVal] of Object.entries(enObj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        expect(
          targetObj,
          `Chinese dictionary missing key: ${fullKey}`,
        ).toHaveProperty(key);

        const targetVal = targetObj[key];
        if (typeof enVal === "object" && enVal !== null) {
          expect(typeof targetVal).toBe("object");
          verifyKeys(
            enVal as Record<string, unknown>,
            targetVal as Record<string, unknown>,
            fullKey,
          );
        } else {
          expect(typeof targetVal).toBe("string");
          expect((targetVal as string).length).toBeGreaterThan(0);
        }
      }
    }

    verifyKeys(
      en as unknown as Record<string, unknown>,
      zh as unknown as Record<string, unknown>,
    );
  });
});

describe("t() translation helper", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("translates common keys in English", () => {
    setLocaleSetting("en");
    expect(t("common.ok")).toBe("OK");
    expect(t("common.cancel")).toBe("Cancel");
    expect(t("cam.spoilboard")).toBe("Spoilboard Grid");
  });

  it("translates common keys in French", () => {
    setLocaleSetting("fr");
    expect(t("common.ok")).toBe("OK");
    expect(t("common.cancel")).toBe("Annuler");
    expect(t("cam.spoilboard")).toBe("Grille de martyr");
    expect(t("cam.profile")).toBe("Contournage");
  });

  it("translates common keys in Simplified Chinese", () => {
    setLocaleSetting("zh-CN");
    expect(t("common.ok")).toBe("确定");
    expect(t("common.cancel")).toBe("取消");
    expect(t("cam.spoilboard")).toBe("垫板 / 废料板网格");
    expect(t("cam.profile")).toBe("轮廓切割");
  });

  it("interpolates parameters", () => {
    setLocaleSetting("en");
    expect(t("topbar.autoLanguage", { detected: "Français" })).toBe(
      "System default (Auto: Français)",
    );
  });

  it("returns key as-is for non-existent path", () => {
    expect(t("non.existent.path")).toBe("non.existent.path");
  });
});

describe("locale preference settings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to auto", () => {
    expect(getLocaleSetting()).toBe("auto");
  });

  it("persists explicit setting", () => {
    setLocaleSetting("fr");
    expect(localStorage.getItem(StorageKeys.locale)).toBe("fr");
    expect(getLocaleSetting()).toBe("fr");

    setLocaleSetting("auto");
    expect(localStorage.getItem(StorageKeys.locale)).toBeNull();
    expect(getLocaleSetting()).toBe("auto");
  });

  it("notifies listeners on onLocaleChange without page reload", () => {
    const fired: string[] = [];
    const unsubscribe = onLocaleChange((loc) => fired.push(loc));

    setLocaleSetting("fr");
    setLocaleSetting("zh-CN");
    unsubscribe();
    setLocaleSetting("en");

    expect(fired).toEqual(["fr", "zh-CN"]);
  });
});

describe("LanguageMenu UI component", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("mounts button in host with flag and label", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    const menu = new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn");
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain("EN");
    expect(btn?.innerHTML).toContain("svg");

    menu.close();
  });

  it("opens dropdown with all options on click", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    const menu = new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn") as HTMLButtonElement;

    btn.click();
    const dropdown = document.body.querySelector(".language-dropdown") as HTMLElement;
    expect(dropdown).not.toBeNull();
    expect(dropdown.style.display).toBe("block");

    const items = dropdown.querySelectorAll(".lang-menu-item");
    // Auto + 3 supported locales = 4 options
    expect(items.length).toBe(4);

    menu.close();
    expect(dropdown.style.display).toBe("none");
  });

  it("updates button in-place when a language is selected without reloading", () => {
    setLocaleSetting("en");
    const host = document.createElement("div");
    document.body.appendChild(host);

    new LanguageMenu(host);
    const btn = host.querySelector("button.language-menu-btn") as HTMLButtonElement;
    expect(btn.textContent).toContain("EN");

    // Open and pick French (index 2: 0=Auto, 1=en, 2=fr, 3=zh-CN)
    btn.click();
    const dropdown = document.body.querySelector(".language-dropdown") as HTMLElement;
    const items = dropdown.querySelectorAll(".lang-menu-item");
    (items[2] as HTMLElement).click();

    expect(getLocaleSetting()).toBe("fr");
    expect(btn.textContent).toContain("FR");
  });
});
