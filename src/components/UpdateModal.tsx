import { useCallback, useEffect, useRef, useState } from "react";
import { api, toDbError } from "../api";
import type { UpdateCheckOutcome } from "../types";

type Source = "auto" | "gitee" | "github";

function sourceLabel(source: string): string {
  if (source === "gitee") return "Gitee";
  if (source === "github") return "GitHub";
  return source;
}

function formatMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function UpdateModal({
  initialResult = null,
  onClose,
}: {
  initialResult?: UpdateCheckOutcome | null;
  onClose: () => void;
}) {
  const [source, setSource] = useState<Source>(
    initialResult?.source === "gitee" || initialResult?.source === "github"
      ? initialResult.source
      : "auto",
  );
  const [checking, setChecking] = useState(!initialResult);
  const [result, setResult] = useState<UpdateCheckOutcome | null>(initialResult);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<{ downloaded: number; total: number | null } | null>(null);
  const requestRef = useRef(0);

  const runCheck = useCallback(async (src: Source) => {
    if (downloading) return;
    const request = ++requestRef.current;
    setChecking(true);
    setError(null);
    setResult(null);
    setProgress(null);
    try {
      const outcome = await api.checkUpdate(src);
      if (request !== requestRef.current) return;
      setResult(outcome);
    } catch (e) {
      if (request !== requestRef.current) return;
      setError(toDbError(e).message);
    } finally {
      if (request === requestRef.current) setChecking(false);
    }
  }, [downloading]);

  useEffect(() => {
    if (!initialResult) {
      void runCheck("auto");
    }
    return () => {
      requestRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleSourceChange(next: Source) {
    setSource(next);
    void runCheck(next);
  }

  function handleInstall() {
    setDownloading(true);
    setError(null);
    api.installUpdate((p) => setProgress(p)).catch((e) => {
      setDownloading(false);
      setError(toDbError(e).message);
    });
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !downloading) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [downloading, onClose]);

  const percent =
    progress?.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !downloading) onClose();
      }}
    >
      <div className="conn-modal update-modal">
        <div className="modal-title">
          <span>检查更新</span>
          <button type="button" className="modal-x" disabled={downloading} onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="modal-body update-body">
          <div className="update-source-row">
            <span>更新源</span>
            <select
              className="editor-select"
              value={source}
              disabled={downloading}
              onChange={(e) => handleSourceChange(e.target.value as Source)}
            >
              <option value="auto">自动（选择最快源）</option>
              <option value="gitee">Gitee（国内）</option>
              <option value="github">GitHub</option>
            </select>
          </div>

          <div className="update-content">
            {checking && <div className="status-line">正在检查更新…</div>}

            {!checking && error && (
              <div className="error-box">
                {error}
              </div>
            )}

            {!checking && !error && result && !result.available && (
              <div className="update-uptodate">
                当前已是最新版本（v{result.currentVersion}）
                <span className="muted">检查源：{sourceLabel(result.source)}</span>
              </div>
            )}

            {!checking && result?.available && !downloading && (
              <div>
                <div className="update-new-title">
                  发现新版本 v{result.version}
                  <span className="muted">（当前 v{result.currentVersion} · 来源 {sourceLabel(result.source)}）</span>
                </div>
                {result.notes && <pre className="update-notes">{result.notes}</pre>}
              </div>
            )}

            {downloading && (
              <div className="update-progress">
                <div className="update-progress-track">
                  <div
                    className="update-progress-bar"
                    style={{ width: `${percent ?? 100}%`, opacity: percent === null ? 0.4 : 1 }}
                  />
                </div>
                <div className="muted">
                  {percent !== null
                    ? `正在下载更新包… ${percent}%`
                    : `正在下载更新包… ${formatMb(progress?.downloaded ?? 0)}`}
                </div>
                <div className="muted update-restart-hint">下载完成后将自动安装并重启软件，请勿关闭电脑</div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <div />
          <div className="footer-right">
            <button type="button" className="ghost" disabled={downloading} onClick={onClose}>
              关闭
            </button>
            {!downloading && !checking && (error || !result?.available) && (
              <button type="button" className="ghost" onClick={() => void runCheck(source)}>
                重新检查
              </button>
            )}
            {!downloading && !checking && result?.available && (
              <button type="button" className="primary" onClick={handleInstall}>
                立即更新
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
