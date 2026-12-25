import type { AiSettings } from "./types";

export type Theme = "dark" | "light";
export type FontSizePreset = "small" | "normal" | "large" | "xlarge";

export interface AppSettings {
  theme: Theme;
  fontSize: FontSizePreset;
  autoCheckUpdate: boolean;
  ai: AiSettings;
}

export const DEEPSEEK_DEFAULT_BASE_URL = "https://api.deepseek.com";

export const DEEPSEEK_MODELS: { value: string; label: string; hint: string }[] = [
  { value: "deepseek-flash", label: "deepseek-flash", hint: "响应快、日常分析" },
  { value: "deepseek-v4-pro", label: "deepseek-v4-pro", hint: "更强推理与复杂分析" },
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
  fontSize: "normal",
  autoCheckUpdate: true,
  ai: DEFAULT_AI_SETTINGS,
};

export const FONT_SIZE_OPTIONS: { value: FontSizePreset; label: string; scale: number; hint: string }[] = [
  { value: "small", label: "小", scale: 0.92, hint: "约 12px" },
  { value: "normal", label: "标准", scale: 1, hint: "13px" },
  { value: "large", label: "大", scale: 1.12, hint: "约 14.5px" },
  { value: "xlarge", label: "特大", scale: 1.25, hint: "约 16px" },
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
}

export function persistSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage failures; settings still apply for this session.
  }
}
