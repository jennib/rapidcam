/**
 * RapidCAM Internationalization (i18n) Engine.
 *
 * Lightweight, zero-dependency, and type-checked against canonical English.
 */
import { StorageKeys } from "../core/storageKeys";
import { detectSystemLocale } from "./detect";
import { de } from "./locales/de";
import { en, type TranslationDictionary } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { ja } from "./locales/ja";
import { zh } from "./locales/zh";
import {
  type LocaleInfo,
  type LocaleSetting,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type TranslationParams,
} from "./types";

export * from "./types";
export { detectSystemLocale, normalizeLocale } from "./detect";

const DICTIONARIES: Record<SupportedLocale, TranslationDictionary> = {
  en,
  es,
  fr,
  de,
  "zh-CN": zh,
  ja,
};

/**
 * Returns the raw user preference: "auto" | "en" | "es" | "fr" | "de" | "zh-CN" | "ja".
 * Defaults to "auto".
 */
export function getLocaleSetting(): LocaleSetting {
  try {
    const raw = localStorage.getItem(StorageKeys.locale);
    if (raw === "en" || raw === "es" || raw === "fr" || raw === "de" || raw === "zh-CN" || raw === "ja")
      return raw;
  } catch {
    /* localStorage disabled or unavailable */
  }
  return "auto";
}

/**
 * Resolves the currently active locale for UI rendering.
 * If setting is "auto", evaluates system/browser language.
 */
export function getResolvedLocale(): SupportedLocale {
  const setting = getLocaleSetting();
  if (setting !== "auto") return setting;
  // The desktop app needs nothing extra: Electron reports the Windows display
  // language as navigator.language (checked 2026-09-27 with --lang fr-FR,
  // zh-CN, en-US, zh-TW on the built app).
  return detectSystemLocale();
}

/**
 * Keep `<html lang>` in step with the language the interface is actually in.
 *
 * index.html declares "en" and nothing else ever updated it, so a session switched to French or
 * Chinese still told the browser, screen readers and spellcheck that the page was English. The
 * headless CLI and MCP import this module with no `document`, hence the guard.
 */
function syncDocumentLang(): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = getResolvedLocale();
}
syncDocumentLang(); // the first paint after boot already carries the right language

export type LocaleChangeListener = (locale: SupportedLocale) => void;
const localeListeners = new Set<LocaleChangeListener>();

/**
 * Subscribes to live language changes so UI components can re-render in place
 * without reloading the application.
 */
export function onLocaleChange(listener: LocaleChangeListener): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

/**
 * Persists the user's language setting and notifies all subscribers.
 */
export function setLocaleSetting(setting: LocaleSetting): void {
  try {
    if (setting === "auto") {
      localStorage.removeItem(StorageKeys.locale);
    } else {
      localStorage.setItem(StorageKeys.locale, setting);
    }
  } catch {
    /* localStorage disabled */
  }

  const resolved = getResolvedLocale();
  syncDocumentLang(); // before the listeners run, so a re-render that reads it sees the new language
  for (const listener of localeListeners) {
    try {
      listener(resolved);
    } catch (err) {
      console.error("Locale change listener error:", err);
    }
  }
}

function lookupKey(dict: unknown, parts: string[]): unknown {
  let val: unknown = dict;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (val && typeof val === "object") {
      if (part in val) {
        val = (val as Record<string, unknown>)[part];
      } else if (i + 1 < parts.length && `${part}.${parts[i + 1]}` in val) {
        val = (val as Record<string, unknown>)[`${part}.${parts[i + 1]}`];
        i++;
      } else {
        return undefined;
      }
    } else {
      return undefined;
    }
  }
  return val;
}

/**
 * Lookup helper: reads a dot-delimited key (e.g. "common.ok", "menu.file")
 * from the dictionary with fallback to English and parameter replacement.
 */
export function t(key: string, params?: TranslationParams): string {
  const locale = getResolvedLocale();
  const dict = DICTIONARIES[locale] ?? DICTIONARIES.en;

  const parts = key.split(".");
  let val = lookupKey(dict, parts);

  // Fallback to English if not found in active locale
  if (typeof val !== "string" && locale !== "en") {
    const fallbackVal = lookupKey(DICTIONARIES.en, parts);
    if (typeof fallbackVal === "string") {
      val = fallbackVal;
    }
  }

  if (typeof val !== "string") {
    return key;
  }

  if (!params) {
    return val;
  }

  let text = val;
  for (const [k, v] of Object.entries(params)) {
    text = text.replaceAll(`{${k}}`, String(v));
  }
  return text;
}

const pluralRulesCache = new Map<SupportedLocale, Intl.PluralRules>();

/**
 * Returns a cached Intl.PluralRules instance for the specified locale.
 */
export function getPluralRule(locale: SupportedLocale): Intl.PluralRules {
  let rule = pluralRulesCache.get(locale);
  if (!rule) {
    rule = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rule);
  }
  return rule;
}

/**
 * Plural translation helper using Intl.PluralRules.
 * Evaluates the count according to the active locale's plural rules.
 * Expects the dictionary key to point to an object with plural forms (e.g. `{ one, other }`).
 * Automatically falls back to `.other` if the specific form (e.g. `one`) is not defined in the locale (such as zh-CN).
 */
export function tPlural(
  key: string,
  count: number,
  params?: TranslationParams,
): string {
  const locale = getResolvedLocale();
  const rule = getPluralRule(locale);
  const form = rule.select(count);

  const dict = DICTIONARIES[locale] ?? DICTIONARIES.en;
  const parts = key.split(".");
  const node = lookupKey(dict, parts);

  let chosenForm = form;
  if (node && typeof node === "object") {
    if (!(form in node) && "other" in node) {
      chosenForm = "other";
    }
  }

  return t(`${key}.${chosenForm}`, { count, ...params });
}

export function getLocaleInfo(locale: SupportedLocale): LocaleInfo {
  return (
    SUPPORTED_LOCALES.find((l) => l.id === locale) ?? {
      id: "en",
      name: "English",
      nativeName: "English",
    }
  );
}
