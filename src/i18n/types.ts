/**
 * Internationalization (i18n) types for RapidCAM.
 */

export type SupportedLocale = "en" | "fr" | "zh-CN" | "es" | "de" | "ja";

export type LocaleSetting = "auto" | SupportedLocale;

export interface LocaleInfo {
  id: SupportedLocale;
  /** English name of the language. */
  name: string;
  /** Native name of the language in its own script. */
  nativeName: string;
}

export const SUPPORTED_LOCALES: readonly LocaleInfo[] = [
  { id: "en", name: "English", nativeName: "English" },
  { id: "es", name: "Spanish", nativeName: "Español" },
  { id: "fr", name: "French", nativeName: "Français" },
  { id: "de", name: "German", nativeName: "Deutsch" },
  { id: "zh-CN", name: "Simplified Chinese", nativeName: "简体中文" },
  { id: "ja", name: "Japanese", nativeName: "日本語" },
] as const;

export type TranslationParams = Record<string, string | number>;
