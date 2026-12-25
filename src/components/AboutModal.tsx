import { useEffect } from "react";

export default function AboutModal({ onClose }: { onClose: () => void }) {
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
          <span>关于 openNavicat</span>
          <button type="button" className="modal-x" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="modal-body about-body">
          <img className="about-logo" src="/logo.png" alt="" />
          <div className="about-name">openNavicat</div>
          <div className="about-version">版本 0.1.4</div>
          <div className="muted about-desc">MySQL / MariaDB 数据库管理工具</div>
        </div>

        <div className="modal-footer">
          <div className="footer-right" style={{ marginLeft: "auto" }}>
            <button type="button" className="primary" onClick={onClose}>
              确定
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
