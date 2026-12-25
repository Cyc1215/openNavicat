import { useEffect, useState } from "react";
import { api, toDbError } from "../api";
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_MODELS,
  DEFAULT_AI_SETTINGS,
  DEFAULT_SETTINGS,
  FONT_SIZE_OPTIONS,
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
          <span>设置</span>
          <button type="button" className="modal-x" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={tab === "general" ? "active" : ""}
            onClick={() => setTab("general")}
          >
            常规
          </button>
          <button
            type="button"
            className={tab === "ai" ? "active" : ""}
            onClick={() => setTab("ai")}
          >
            AI（DeepSeek）
            <span className="ai-exp-badge">实验性</span>
          </button>
        </div>

        <div className="modal-body settings-body">
          {tab === "general" ? (
            <>
              <div className="setting-row">
                <div className="setting-label">
                  <strong>外观主题</strong>
                  <span className="muted">切换深色或亮色界面配色</span>
                </div>
                <div className="segmented">
                  {(
                    [
                      { value: "dark", label: "深色" },
                      { value: "light", label: "亮色" },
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
                  <strong>字体大小</strong>
                  <span className="muted">调整全局界面与表格字号</span>
                </div>
                <div className="segmented">
                  {FONT_SIZE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={settings.fontSize === opt.value ? "active" : ""}
                      onClick={() => onChange({ ...settings, fontSize: opt.value as FontSizePreset })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="font-preview">
                <span className="muted">
                  预览（
                  {FONT_SIZE_OPTIONS.find((opt) => opt.value === settings.fontSize)?.hint}）：
                </span>
                <span className="font-preview-sample">
                  查询 SELECT * FROM zh_mall LIMIT 100; 123456
                </span>
              </div>

              <div className="setting-row">
                <div className="setting-label">
                  <strong>启动时自动检查更新</strong>
                  <span className="muted">
                    {settings.autoCheckUpdate
                      ? "启动后在后台静默检查，仅在发现新版本时提示"
                      : "已关闭，需通过“帮助 → 检查更新...”手动检查"}
                  </span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={settings.autoCheckUpdate ? "active" : ""}
                    onClick={() => onChange({ ...settings, autoCheckUpdate: true })}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    className={!settings.autoCheckUpdate ? "active" : ""}
                    onClick={() => onChange({ ...settings, autoCheckUpdate: false })}
                  >
                    关闭
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="ai-settings-form">
              <div className="setting-row ai-enable-row">
                <div className="setting-label">
                  <strong className="ai-setting-heading">
                    AI 功能
                    <span className="ai-exp-badge">实验性</span>
                  </strong>
                  <span className="muted">
                    {ai.enabled ? "已开启，工作区显示 AI 分析入口" : "已关闭，隐藏所有 AI 相关按钮"}
                  </span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={ai.enabled ? "active" : ""}
                    onClick={() => patchAi({ enabled: true })}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    className={!ai.enabled ? "active" : ""}
                    onClick={() => patchAi({ enabled: false })}
                  >
                    关闭
                  </button>
                </div>
              </div>

              <div className="ai-setting-field">
                <label htmlFor="ai-base-url">接口地址（OpenAI 兼容，默认 DeepSeek）</label>
                <input
                  id="ai-base-url"
                  type="text"
                  value={ai.baseUrl}
                  placeholder={DEEPSEEK_DEFAULT_BASE_URL}
                  onChange={(e) => patchAi({ baseUrl: e.target.value })}
                />
              </div>

              <div className="ai-setting-field">
                <label htmlFor="ai-api-key">API Key</label>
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
                    {showKey ? "隐藏" : "显示"}
                  </button>
                </div>
              </div>

              <div className="ai-setting-field">
                <label htmlFor={customModelMode ? "ai-model" : "ai-model-preset"}>模型</label>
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
                      {m.label}（{m.hint}）
                    </option>
                  ))}
                  <option value="__custom__">自定义模型名称…</option>
                </select>
                {customModelMode && (
                  <input
                    id="ai-model"
                    type="text"
                    value={ai.model}
                    placeholder="输入模型名称，如 deepseek-flash"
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
                  允许发送查询结果的采样行数据
                </label>
                <div className="ai-setting-field" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <label htmlFor="ai-sample-rows" style={{ whiteSpace: "nowrap" }}>
                    采样行数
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
                说明：点击「AI 分析」时，会将 SQL、执行摘要、列统计信息和（可选）前 {ai.maxSampleRows}{" "}
                行采样数据发送至上方接口地址。API Key 目前保存在本地配置中，请勿在公共设备上保存。
              </div>

              <div className="ai-test-row">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={testing || !ai.apiKey.trim()}
                  onClick={() => void handleTestAi()}
                >
                  {testing ? "测试中…" : "测试连接"}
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
            恢复默认
          </button>
          <div className="footer-right">
            <button type="button" className="primary" onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
