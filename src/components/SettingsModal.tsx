import { useEffect, useState } from "react";
import { api, toDbError } from "../api";
import { useI18n } from "../i18n";
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_MODELS,
  DEFAULT_AI_SETTINGS,
  DEFAULT_SETTINGS,
  FONT_SIZE_OPTIONS,
  LANGUAGE_OPTIONS,
  type AppSettings,
  type FontSizePreset,
  type Theme,
} from "../settings";

export type SettingsTab = "general" | "ai";

interface Props {
  settings: AppSettings;
  initialTab?: SettingsTab;
  onChange: (settings: AppSettings) => void;
  onClose: () => void;
}

export default function SettingsModal({
  settings,
  initialTab = "general",
  onChange,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [showKey, setShowKey] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(
    () => !DEEPSEEK_MODELS.some((m) => m.value === settings.ai.model),
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ai = settings.ai;

  function patchAi(patch: Partial<typeof ai>) {
    setTestResult(null);
    onChange({ ...settings, ai: { ...ai, ...patch } });
  }

  async function handleTestAi() {
    setTesting(true);
    setTestResult(null);
    try {
      const msg = await api.aiTestConnection({
        baseUrl: ai.baseUrl,
        apiKey: ai.apiKey,
        model: ai.model,
      });
      setTestResult({ ok: true, text: msg });
    } catch (reason) {
      setTestResult({ ok: false, text: toDbError(reason).message });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div
      className="modal-backdrop settings-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="conn-modal settings-modal">
        <div className="modal-title">
          <span>{t("settings.title")}</span>
          <button type="button" className="modal-x" onClick={onClose} aria-label={t("common.close")}>
            ×
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={tab === "general" ? "active" : ""}
            onClick={() => setTab("general")}
          >
            {t("settings.tab.general")}
          </button>
          <button
            type="button"
            className={tab === "ai" ? "active" : ""}
            onClick={() => setTab("ai")}
          >
            {t("settings.tab.ai")}
            <span className="ai-exp-badge">{t("common.experimental")}</span>
          </button>
        </div>

        <div className="modal-body settings-body">
          {tab === "general" ? (
            <>
              <div className="setting-row">
                <div className="setting-label">
                  <strong>{t("settings.theme.title")}</strong>
                  <span className="muted">{t("settings.theme.desc")}</span>
                </div>
                <div className="segmented">
                  {(
                    [
                      { value: "dark", label: t("settings.theme.dark") },
                      { value: "light", label: t("settings.theme.light") },
                    ] as { value: Theme; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={settings.theme === opt.value ? "active" : ""}
                      onClick={() => onChange({ ...settings, theme: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-label">
                  <strong>{t("settings.language.title")}</strong>
                  <span className="muted">{t("settings.language.desc")}</span>
                </div>
                <div className="segmented">
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={settings.language === opt.value ? "active" : ""}
                      onClick={() => onChange({ ...settings, language: opt.value })}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-label">
                  <strong>{t("settings.fontSize.title")}</strong>
                  <span className="muted">{t("settings.fontSize.desc")}</span>
                </div>
                <div className="segmented">
                  {FONT_SIZE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={settings.fontSize === opt.value ? "active" : ""}
                      onClick={() => onChange({ ...settings, fontSize: opt.value as FontSizePreset })}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="font-preview">
                <span className="muted">
                  {t("settings.fontPreview.label", {
                    hint: t(
                      FONT_SIZE_OPTIONS.find((opt) => opt.value === settings.fontSize)?.hintKey ??
                        "settings.fontSize.normalHint",
                    ),
                  })}
                </span>
                <span className="font-preview-sample">
                  {t("settings.fontPreview.sample")}
                </span>
              </div>

              <div className="setting-row">
                <div className="setting-label">
                  <strong>{t("settings.autoUpdate.title")}</strong>
                  <span className="muted">
                    {settings.autoCheckUpdate
                      ? t("settings.autoUpdate.descOn")
                      : t("settings.autoUpdate.descOff")}
                  </span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={settings.autoCheckUpdate ? "active" : ""}
                    onClick={() => onChange({ ...settings, autoCheckUpdate: true })}
                  >
                    {t("common.on")}
                  </button>
                  <button
                    type="button"
                    className={!settings.autoCheckUpdate ? "active" : ""}
                    onClick={() => onChange({ ...settings, autoCheckUpdate: false })}
                  >
                    {t("common.off")}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="ai-settings-form">
              <div className="setting-row ai-enable-row">
                <div className="setting-label">
                  <strong className="ai-setting-heading">
                    {t("settings.ai.enableTitle")}
                    <span className="ai-exp-badge">{t("common.experimental")}</span>
                  </strong>
                  <span className="muted">
                    {ai.enabled ? t("settings.ai.descOn") : t("settings.ai.descOff")}
                  </span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={ai.enabled ? "active" : ""}
                    onClick={() => patchAi({ enabled: true })}
                  >
                    {t("common.on")}
                  </button>
                  <button
                    type="button"
                    className={!ai.enabled ? "active" : ""}
                    onClick={() => patchAi({ enabled: false })}
                  >
                    {t("common.off")}
                  </button>
                </div>
              </div>

              <div className="ai-setting-field">
                <label htmlFor="ai-base-url">{t("settings.ai.baseUrl")}</label>
                <input
                  id="ai-base-url"
                  type="text"
                  value={ai.baseUrl}
                  placeholder={DEEPSEEK_DEFAULT_BASE_URL}
                  onChange={(e) => patchAi({ baseUrl: e.target.value })}
                />
              </div>

              <div className="ai-setting-field">
                <label htmlFor="ai-api-key">{t("settings.ai.apiKey")}</label>
                <div className="ai-key-row">
                  <input
                    id="ai-api-key"
                    type={showKey ? "text" : "password"}
                    value={ai.apiKey}
                    placeholder="sk-..."
                    autoComplete="off"
                    onChange={(e) => patchAi({ apiKey: e.target.value })}
                  />
                  <button
                    type="button"
                    className="ai-key-toggle"
                    onClick={() => setShowKey((v) => !v)}
                  >
                    {showKey ? t("common.hide") : t("common.show")}
                  </button>
                </div>
              </div>

              <div className="ai-setting-field">
                <label htmlFor={customModelMode ? "ai-model" : "ai-model-preset"}>
                  {t("settings.ai.model")}
                </label>
                <select
                  id="ai-model-preset"
                  value={
                    !customModelMode && DEEPSEEK_MODELS.some((m) => m.value === ai.model)
                      ? ai.model
                      : "__custom__"
                  }
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setCustomModelMode(true);
                    } else {
                      setCustomModelMode(false);
                      patchAi({ model: e.target.value });
                    }
                  }}
                >
                  {DEEPSEEK_MODELS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label} ({t(m.hintKey)})
                    </option>
                  ))}
                  <option value="__custom__">{t("settings.ai.model.custom")}</option>
                </select>
                {customModelMode && (
                  <input
                    id="ai-model"
                    type="text"
                    value={ai.model}
                    placeholder={t("settings.ai.model.customPlaceholder")}
                    onChange={(e) => patchAi({ model: e.target.value })}
                  />
                )}
              </div>

              <div className="ai-inline-row">
                <label className="save-password">
                  <input
                    type="checkbox"
                    checked={ai.allowSendRows}
                    onChange={(e) => patchAi({ allowSendRows: e.target.checked })}
                  />
                  {t("settings.ai.allowSampleRows")}
                </label>
                <div className="ai-setting-field" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <label htmlFor="ai-sample-rows" style={{ whiteSpace: "nowrap" }}>
                    {t("settings.ai.sampleRows")}
                  </label>
                  <input
                    id="ai-sample-rows"
                    type="number"
                    min={0}
                    max={100}
                    disabled={!ai.allowSendRows}
                    value={ai.maxSampleRows}
                    onChange={(e) =>
                      patchAi({
                        maxSampleRows: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                      })
                    }
                  />
                </div>
              </div>

              <div className="ai-privacy-note">
                {t("settings.ai.privacyNote", { count: ai.maxSampleRows })}
              </div>

              <div className="ai-test-row">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={testing || !ai.apiKey.trim()}
                  onClick={() => void handleTestAi()}
                >
                  {testing ? t("settings.ai.testing") : t("settings.ai.testConnection")}
                </button>
                {testResult && (
                  <span className={`ai-test-result ${testResult.ok ? "ok" : "err"}`}>
                    {testResult.text}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              if (tab === "ai") {
                setCustomModelMode(false);
                patchAi({ ...DEFAULT_AI_SETTINGS, apiKey: ai.apiKey });
              } else {
                onChange({ ...DEFAULT_SETTINGS, ai: settings.ai });
              }
            }}
          >
            {t("common.resetDefaults")}
          </button>
          <div className="footer-right">
            <button type="button" className="primary" onClick={onClose}>
              {t("common.done")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
