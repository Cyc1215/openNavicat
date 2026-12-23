export type Theme = "dark" | "light";
export type FontSizePreset = "small" | "normal" | "large" | "xlarge";

export interface AppSettings {
  theme: Theme;
  fontSize: FontSizePreset;
}

export const DEFAULT_SETTINGS: AppSettings = { theme: "dark", fontSize: "normal" };

export const FONT_SIZE_OPTIONS: { value: FontSizePreset; label: string; scale: number; hint: string }[] = [
  { value: "small", label: "小", scale: 0.92, hint: "约 12px" },
  { value: "normal", label: "标准", scale: 1, hint: "13px" },
  { value: "large", label: "大", scale: 1.12, hint: "约 14.5px" },
  { value: "xlarge", label: "特大", scale: 1.25, hint: "约 16px" },
];

const STORAGE_KEY = "opennavicat.settings.v1";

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
