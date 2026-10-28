/**
 * Language detection for browser and desktop environments.
 */
import type { SupportedLocale } from "./types";

/**
 * Normalizes an arbitrary locale or BCP 47 language tag (e.g. "fr-FR", "zh-CN",
 * "en-US", "fr") to one of RapidCAM's supported locales.
 */
export function normalizeLocale(tag: string | null | undefined): SupportedLocale | null {
  if (!tag) return null;
  const clean = tag.trim().toLowerCase();
  if (clean.startsWith("fr")) return "fr";
  if (clean.startsWith("es")) return "es";
  if (clean === "de" || clean.startsWith("de-")) return "de";
  if (clean === "ja" || clean.startsWith("ja-")) return "ja";
  if (
    clean.startsWith("zh-tw") ||
    clean.startsWith("zh-hk") ||
    clean.startsWith("zh-mo") ||
    clean.startsWith("zh-hant")
  ) {
    return null;
  }
  if (
    clean === "zh" ||
    clean.startsWith("zh-cn") ||
    clean.startsWith("zh-sg") ||
    clean.startsWith("zh-hans")
  ) {
    return "zh-CN";
  }
  if (clean.startsWith("en")) return "en";
  return null;
}

/**
 * Detects the user's preferred language from the environment.
 * Evaluates candidates in priority order:
 * 1. `overrideLocale`, when a caller passes one (the tests do)
 * 2. `navigator.languages` array
 * 3. `navigator.language`
 * Defaults to "en" if no match is found.
 */
export function detectSystemLocale(overrideLocale?: string | null): SupportedLocale {
  if (overrideLocale) {
    const matched = normalizeLocale(overrideLocale);
    if (matched) return matched;
  }

  if (typeof navigator !== "undefined") {
    if (Array.isArray(navigator.languages)) {
      for (const lang of navigator.languages) {
        const matched = normalizeLocale(lang);
        if (matched) return matched;
      }
    }
    if (navigator.language) {
      const matched = normalizeLocale(navigator.language);
      if (matched) return matched;
    }
  }

  return "en";
}
