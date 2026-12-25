import { useEffect } from "react";
import { useI18n } from "../i18n";

export default function AboutModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="conn-modal about-modal">
        <div className="modal-title">
          <span>{t("about.title")}</span>
          <button type="button" className="modal-x" onClick={onClose} aria-label={t("common.close")}>
            ×
          </button>
        </div>

        <div className="modal-body about-body">
          <img className="about-logo" src="/logo.png" alt="" />
          <div className="about-name">openNavicat</div>
          <div className="about-version">{t("about.version")}</div>
          <div className="muted about-desc">{t("about.desc")}</div>
        </div>

        <div className="modal-footer">
          <div className="footer-right" style={{ marginLeft: "auto" }}>
            <button type="button" className="primary" onClick={onClose}>
              {t("common.ok")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
