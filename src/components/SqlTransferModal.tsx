import { useEffect, useState } from "react";
import { api, toDbError } from "../api";
import { useI18n } from "../i18n";
import type {
  ExportProgress,
  ExportSummary,
  ImportProgress,
  ImportSummary,
  PickedFile,
  SqlDumpContent,
} from "../types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatElapsed(ms: number, t: (key: "common.seconds", params: { value: string }) => string): string {
  return t("common.seconds", { value: (ms / 1000).toFixed(2) });
}

function newTaskId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

interface Props {
  mode: "export" | "import";
  sessionId: string;
  database: string;
  table: string | null;
  onClose: () => void;
  onImportFinished: () => void;
}

export default function SqlTransferModal({
  mode,
  sessionId,
  database,
  table,
  onClose,
  onImportFinished,
}: Props) {
  const { t } = useI18n();
  const [taskId] = useState(newTaskId);

  const [content, setContent] = useState<SqlDumpContent>("both");
  const [dropIfExists, setDropIfExists] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [importRunning, setImportRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportSummary, setExportSummary] = useState<ExportSummary | null>(null);

  const [file, setFile] = useState<PickedFile | null>(null);
  const [continueOnError, setContinueOnError] = useState(true);
  const [ignoreForeignKeys, setIgnoreForeignKeys] = useState(true);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);

  const [error, setError] = useState<string | null>(null);

  const isBusy = mode === "export" ? exporting : importRunning;

  async function handleExport() {
    if (exporting) return;
    const baseName = table ? `${database}_${table}` : database;
    let path: string | null;
    try {
      path = await api.pickSqlSavePath(`${baseName}.sql`);
    } catch (reason) {
      setError(toDbError(reason).message);
      return;
    }
    if (!path) return;

    setExporting(true);
    setError(null);
    setExportSummary(null);
    setExportProgress(null);
    setCancelling(false);
    try {
      const result = await api.exportSqlFile(
        {
          sessionId,
          database,
          table,
          content,
          dropIfExists,
          path,
          taskId,
        },
        (p) => setExportProgress(p),
      );
      setExportSummary(result);
    } catch (reason) {
      setError(toDbError(reason).message);
    } finally {
      setExporting(false);
      setCancelling(false);
    }
  }

  async function handlePickFile() {
    try {
      const picked = await api.pickSqlFile();
      if (picked) {
        setFile(picked);
        setImportSummary(null);
        setImportProgress(null);
        setError(null);
      }
    } catch (reason) {
      setError(toDbError(reason).message);
    }
  }

  async function handleRunImport() {
    if (!file || importRunning) return;
    setImportRunning(true);
    setError(null);
    setImportSummary(null);
    setImportProgress(null);
    setCancelling(false);
    try {
      const result = await api.runSqlFile(
        {
          sessionId,
          database,
          path: file.path,
          continueOnError,
          ignoreForeignKeys,
          taskId,
        },
        (p) => setImportProgress(p),
      );
      setImportSummary(result);
      onImportFinished();
    } catch (reason) {
      setError(toDbError(reason).message);
    } finally {
      setImportRunning(false);
      setCancelling(false);
    }
  }

  function handleStop() {
    setCancelling(true);
    void api.cancelSqlTransfer(taskId).catch(() => setCancelling(false));
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !isBusy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isBusy, onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div className="conn-modal transfer-modal" role="dialog" aria-label={t("transfer.ariaLabel")}>
        <div className="modal-title">
          <span>
            {mode === "export" ? t("transfer.titleExport") : t("transfer.titleImport")} — {database}
            {table ? ` · ${table}` : ""}
          </span>
          <button type="button" className="modal-x" onClick={onClose} disabled={isBusy} aria-label={t("common.close")}>
            ×
          </button>
        </div>

        <div className="modal-body transfer-body">
          {mode === "export" ? (
            <>
              <div className="transfer-row">
                <span className="transfer-label">{t("transfer.scope")}</span>
                <span>
                  {table
                    ? t("transfer.scopeTable", { table })
                    : t("transfer.scopeDb", { database })}
                </span>
              </div>
              <div className="transfer-row transfer-options">
                <span className="transfer-label">{t("transfer.content")}</span>
                <label>
                  <input
                    type="radio"
                    name="dump-content"
                    checked={content === "both"}
                    disabled={exporting}
                    onChange={() => setContent("both")}
                  />
                  {t("transfer.contentBoth")}
                </label>
                <label>
                  <input
                    type="radio"
                    name="dump-content"
                    checked={content === "structure"}
                    disabled={exporting}
                    onChange={() => setContent("structure")}
                  />
                  {t("transfer.contentStructure")}
                </label>
                <label>
                  <input
                    type="radio"
                    name="dump-content"
                    checked={content === "data"}
                    disabled={exporting}
                    onChange={() => setContent("data")}
                  />
                  {t("transfer.contentData")}
                </label>
              </div>
              {content !== "data" && (
                <div className="transfer-row transfer-options">
                  <span className="transfer-label" />
                  <label>
                    <input
                      type="checkbox"
                      checked={dropIfExists}
                      disabled={exporting}
                      onChange={(e) => setDropIfExists(e.target.checked)}
                    />
                    {t("transfer.dropIfExists")}
                  </label>
                </div>
              )}

              {exporting && exportProgress && (
                <div className="transfer-progress">
                  {t("transfer.exportProgress", {
                    done: exportProgress.tablesDone,
                    total: exportProgress.tablesTotal,
                    table: exportProgress.currentTable,
                    rows: exportProgress.rows,
                  })}
                </div>
              )}
              {exportSummary && (
                <div className="transfer-summary">
                  <div>
                    {t("transfer.exportSummary", {
                      status: exportSummary.cancelled
                        ? t("transfer.exportCancelled")
                        : t("transfer.exportDone"),
                      tables: exportSummary.tables,
                      rows: exportSummary.rows,
                      size: formatBytes(exportSummary.bytes),
                      elapsed: formatElapsed(exportSummary.elapsedMs, t),
                    })}
                  </div>
                  <div className="transfer-path mono" title={exportSummary.path}>
                    {exportSummary.path}
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="transfer-row transfer-file-row">
                <span className="transfer-label">{t("transfer.sqlFile")}</span>
                <div className="transfer-path mono" title={file?.path ?? ""}>
                  {file ? `${file.path} (${formatBytes(file.size)})` : t("transfer.noFile")}
                </div>
                <button
                  type="button"
                  className="secondary-button transfer-pick-btn"
                  onClick={handlePickFile}
                  disabled={isBusy}
                >
                  {t("transfer.pickFile")}
                </button>
              </div>
              <div className="transfer-row transfer-options">
                <span className="transfer-label" />
                <label>
                  <input
                    type="checkbox"
                    checked={continueOnError}
                    disabled={isBusy}
                    onChange={(e) => setContinueOnError(e.target.checked)}
                  />
                  {t("transfer.continueOnError")}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ignoreForeignKeys}
                    disabled={isBusy}
                    onChange={(e) => setIgnoreForeignKeys(e.target.checked)}
                  />
                  {t("transfer.ignoreForeignKeys")}
                </label>
              </div>

              {importRunning && (
                <div className="transfer-progress">
                  {importProgress
                    ? t("transfer.importProgress", {
                        executed: importProgress.executed,
                        failed: importProgress.failed,
                      })
                    : t("transfer.importPreparing")}
                  {importProgress && (
                    <div className="transfer-sql-preview mono">{importProgress.preview}</div>
                  )}
                </div>
              )}
              {importSummary && (
                <div className="transfer-summary">
                  <div>
                    {t("transfer.importSummary", {
                      status: importSummary.cancelled
                        ? t("transfer.importCancelled")
                        : t("transfer.importDone"),
                      executed: importSummary.executed,
                      succeeded: importSummary.succeeded,
                      failed: importSummary.failed,
                      elapsed: formatElapsed(importSummary.elapsedMs, t),
                    })}
                  </div>
                  {importSummary.errors.length > 0 && (
                    <div className="transfer-errors">
                      {importSummary.errors.map((err, idx) => (
                        <div key={idx} className="mono">
                          {err}
                        </div>
                      ))}
                      {importSummary.failed > importSummary.errors.length && (
                        <div>{t("transfer.moreErrors")}</div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {error && <div className="error-box">{error}</div>}
        </div>

        <div className="modal-footer">
          <button type="button" className="secondary-button" onClick={onClose} disabled={isBusy}>
            {t("common.close")}
          </button>
          <div className="footer-right">
            {isBusy ? (
              <button
                type="button"
                className="secondary-button"
                disabled={cancelling}
                onClick={handleStop}
              >
                {cancelling ? t("common.stopping") : t("common.stop")}
              </button>
            ) : mode === "export" ? (
              <button type="button" className="primary" onClick={handleExport}>
                {t("transfer.exportBtn")}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!file}
                onClick={handleRunImport}
              >
                {t("transfer.runBtn")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
