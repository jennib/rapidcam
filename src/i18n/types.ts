/**
 * Internationalization (i18n) types for RapidCAM.
 */

export type SupportedLocale = "en" | "fr" | "zh-CN" | "es";

export type LocaleSetting = "auto" | SupportedLocale;

export interface LocaleInfo {
  id: SupportedLocale;
  /** Short 2-letter or standard code for compact display, e.g. "EN", "FR", "中文", "ES". */
  shortLabel: string;
  /** English name of the language. */
  name: string;
  /** Native name of the language in its own script. */
  nativeName: string;
}

export const SUPPORTED_LOCALES: readonly LocaleInfo[] = [
  { id: "en", shortLabel: "EN", name: "English", nativeName: "English" },
  { id: "es", shortLabel: "ES", name: "Spanish", nativeName: "Español" },
  { id: "fr", shortLabel: "FR", name: "French", nativeName: "Français" },
  { id: "zh-CN", shortLabel: "中文", name: "Simplified Chinese", nativeName: "简体中文" },
] as const;

export type TranslationParams = Record<string, string | number>;
