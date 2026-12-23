import { useEffect } from "react";
import {
  DEFAULT_SETTINGS,
  FONT_SIZE_OPTIONS,
  type AppSettings,
  type FontSizePreset,
  type Theme,
} from "../settings";

interface Props {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  onClose: () => void;
}

export default function SettingsModal({ settings, onChange, onClose }: Props) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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

        <div className="modal-body settings-body">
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
            <span className="font-preview-sample">查询 SELECT * FROM zh_mall LIMIT 100; 123456</span>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="ghost" onClick={() => onChange(DEFAULT_SETTINGS)}>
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
