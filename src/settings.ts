import { api } from "./api";
import { resolveLocale, setCurrentLocale, type LanguagePreference, type MessageKey } from "./i18n";
import type { AiSettings } from "./types";

export type Theme = "dark" | "light";
export type FontSizePreset = "small" | "normal" | "large" | "xlarge";

export interface AppSettings {
  theme: Theme;
  language: LanguagePreference;
  fontSize: FontSizePreset;
  autoCheckUpdate: boolean;
  ai: AiSettings;
}

export const DEEPSEEK_DEFAULT_BASE_URL = "https://api.deepseek.com";

export const DEEPSEEK_MODELS: { value: string; label: string; hintKey: MessageKey }[] = [
  { value: "deepseek-flash", label: "deepseek-flash", hintKey: "settings.ai.model.flashHint" },
  { value: "deepseek-v4-pro", label: "deepseek-v4-pro", hintKey: "settings.ai.model.proHint" },
];

export const LANGUAGE_OPTIONS: { value: LanguagePreference; labelKey: MessageKey }[] = [
  { value: "system", labelKey: "settings.language.system" },
  { value: "zh-CN", labelKey: "settings.language.zh-CN" },
  { value: "en-US", labelKey: "settings.language.en-US" },
];

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  baseUrl: DEEPSEEK_DEFAULT_BASE_URL,
  apiKey: "",
  model: "deepseek-flash",
  maxSampleRows: 20,
  allowSendRows: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  language: "system",
  fontSize: "normal",
  autoCheckUpdate: true,
  ai: DEFAULT_AI_SETTINGS,
};

export const FONT_SIZE_OPTIONS: {
  value: FontSizePreset;
  labelKey: MessageKey;
  scale: number;
  hintKey: MessageKey;
}[] = [
  { value: "small", labelKey: "settings.fontSize.small", scale: 0.92, hintKey: "settings.fontSize.smallHint" },
  { value: "normal", labelKey: "settings.fontSize.normal", scale: 1, hintKey: "settings.fontSize.normalHint" },
  { value: "large", labelKey: "settings.fontSize.large", scale: 1.12, hintKey: "settings.fontSize.largeHint" },
  { value: "xlarge", labelKey: "settings.fontSize.xlarge", scale: 1.25, hintKey: "settings.fontSize.xlargeHint" },
];

const STORAGE_KEY = "opennavicat.settings.v1";

function normalizeAiSettings(raw: Partial<AiSettings> | undefined): AiSettings {
  const maxRows = Number(raw?.maxSampleRows);
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_AI_SETTINGS.enabled,
    baseUrl:
      typeof raw?.baseUrl === "string" && raw.baseUrl.trim()
        ? raw.baseUrl.trim()
        : DEFAULT_AI_SETTINGS.baseUrl,
    apiKey: typeof raw?.apiKey === "string" ? raw.apiKey : "",
    model:
      typeof raw?.model === "string" && raw.model.trim()
        ? raw.model.trim()
        : DEFAULT_AI_SETTINGS.model,
    maxSampleRows:
      Number.isFinite(maxRows) && maxRows >= 0 ? Math.min(100, Math.floor(maxRows)) : 20,
    allowSendRows: typeof raw?.allowSendRows === "boolean" ? raw.allowSendRows : true,
  };
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      theme: parsed.theme === "light" ? "light" : "dark",
      language:
        parsed.language === "zh-CN" || parsed.language === "en-US" || parsed.language === "system"
          ? parsed.language
          : "system",
      fontSize: FONT_SIZE_OPTIONS.some((opt) => opt.value === parsed.fontSize)
        ? (parsed.fontSize as FontSizePreset)
        : "normal",
      autoCheckUpdate:
        typeof parsed.autoCheckUpdate === "boolean"
          ? parsed.autoCheckUpdate
          : DEFAULT_SETTINGS.autoCheckUpdate,
      ai: normalizeAiSettings(parsed.ai),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function applySettings(settings: AppSettings): void {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.style.colorScheme = settings.theme;
  const scale = FONT_SIZE_OPTIONS.find((opt) => opt.value === settings.fontSize)?.scale ?? 1;
  root.style.fontSize = `${13 * scale}px`;
  root.style.setProperty("--font-scale", String(scale));
  const locale = resolveLocale(settings.language);
  setCurrentLocale(locale);
  void api.setLocale(locale).catch(() => undefined);
}

export function persistSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage failures; settings still apply for this session.
  }
}
