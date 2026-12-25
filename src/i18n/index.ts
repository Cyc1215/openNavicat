import { useSyncExternalStore } from "react";
import { enUS } from "./en-US";
import { zhCN, type MessageKey } from "./zh-CN";

export type { MessageKey };
export type Locale = "zh-CN" | "en-US";
export type LanguagePreference = "system" | Locale;

export type TranslationParams = Record<string, string | number>;

const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  "zh-CN": zhCN,
  "en-US": enUS,
};

let currentLocale: Locale = detectSystemLocale();
const listeners = new Set<() => void>();

export function detectSystemLocale(): Locale {
  if (typeof navigator === "undefined") return "zh-CN";
  const lang = (navigator.language || navigator.languages?.[0] || "zh-CN").toLowerCase();
  return lang.startsWith("zh") ? "zh-CN" : "en-US";
}

export function resolveLocale(preference: LanguagePreference | undefined): Locale {
  if (preference === "zh-CN" || preference === "en-US") return preference;
  return detectSystemLocale();
}

export function getLocale(): Locale {
  return currentLocale;
}

export function setCurrentLocale(locale: Locale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
  if (currentLocale === locale) return;
  currentLocale = locale;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: TranslationParams,
): string {
  const template = MESSAGES[locale][key] ?? MESSAGES["zh-CN"][key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

export function t(key: MessageKey, params?: TranslationParams): string {
  return translate(currentLocale, key, params);
}

export function formatLocaleNumber(value: number, locale: Locale = currentLocale): string {
  return value.toLocaleString(locale);
}

export function useI18n(): {
  locale: Locale;
  t: (key: MessageKey, params?: TranslationParams) => string;
  formatNumber: (value: number) => string;
} {
  const locale = useSyncExternalStore(subscribe, getLocale, getLocale);
  return {
    locale,
    t: (key: MessageKey, params?: TranslationParams) => translate(locale, key, params),
    formatNumber: (value: number) => formatLocaleNumber(value, locale),
  };
}
