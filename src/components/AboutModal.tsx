import { useEffect, useRef, useState } from "react";
import { api, toDbError } from "../api";
import { useI18n } from "../i18n";
import type { AppInfo } from "../types";

const REPO_URL = "https://github.com/Cyc1215/openNavicat";
const ISSUES_URL = "https://github.com/Cyc1215/openNavicat/issues";

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  return ok;
}

export default function AboutModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getAppInfo()
      .then((result) => {
        if (!cancelled) setInfo(result);
      })
      .catch((reason) => {
        if (!cancelled) setActionError(toDbError(reason).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, [onClose]);

  const titleText = info ? `${info.name} ${info.version}` : "openNavicat 0.2.0";
  const buildText = info
    ? t("about.build", { commit: info.buildCommit, profile: info.buildProfile })
    : "";

  async function handleCopy() {
    const lines = [titleText];
    if (buildText) lines.push(buildText);
    lines.push(t("about.desc"));
    if (info) {
      lines.push(t("about.platform", { platform: info.platform }));
      lines.push(t("about.runtime", { version: info.tauriVersion }));
      lines.push(t("about.dataDir", { path: info.dataDir }));
    }
    const ok = await copyText(lines.join("\n"));
    if (!ok) {
      setActionError(t("about.copyFailed"));
      return;
    }
    setActionError(null);
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
  }

  function handleOpenDataDir() {
    setActionError(null);
    void api.openDataDir().catch((reason) => setActionError(toDbError(reason).message));
  }

  function handleOpenUrl(url: string) {
    setActionError(null);
    void api.openExternalUrl(url).catch((reason) => setActionError(toDbError(reason).message));
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="conn-modal about-modal" role="dialog" aria-modal="true" aria-label={t("about.title")}>
        <div className="modal-body about-body">
          <div className="about-layout">
            <img className="about-logo" src="/logo.png" alt="openNavicat" />
            <div className="about-info">
              <div className="about-name">{titleText}</div>
              {buildText && <div className="about-build">{buildText}</div>}
              <div className="about-desc">{t("about.desc")}</div>

              {info && (
                <div className="about-meta">
                  <div className="about-meta-row">{t("about.platform", { platform: info.platform })}</div>
                  <div className="about-meta-row">{t("about.runtime", { version: info.tauriVersion })}</div>
                  <div className="about-meta-row about-path" title={info.dataDir}>
                    {t("about.dataDir", { path: info.dataDir })}
                  </div>
                </div>
              )}

              <div className="about-links">
                <button type="button" className="about-link" onClick={handleOpenDataDir}>
                  {t("about.openDataDir")}
                </button>
                <button type="button" className="about-link" onClick={() => handleOpenUrl(REPO_URL)}>
                  {t("about.repository")}
                </button>
                <button type="button" className="about-link" onClick={() => handleOpenUrl(ISSUES_URL)}>
                  {t("about.reportIssue")}
                </button>
              </div>

              <div className="about-legal">
                <div>{t("about.copyright")}</div>
                <div>{t("about.license")}</div>
                <div>{t("about.stack")}</div>
              </div>

              {actionError && <div className="about-error">{actionError}</div>}
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className={`about-copy-btn${copied ? " copied" : ""}`}
            onClick={() => void handleCopy()}
            title={copied ? t("about.copied") : t("about.copyInfo")}
            aria-label={copied ? t("about.copied") : t("about.copyInfo")}
          >
            {copied ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
          <div className="footer-right">
            <button type="button" className="primary" onClick={onClose}>
              {t("common.close")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
