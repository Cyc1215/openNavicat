import { useEffect, useState } from "react";
import { api, toDbError } from "../api";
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

function formatElapsed(ms: number): string {
  return `${(ms / 1000).toFixed(2)} 秒`;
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
      <div className="conn-modal transfer-modal" role="dialog" aria-label="SQL 导入导出">
        <div className="modal-title">
          <span>
            {mode === "export" ? "转储 SQL 文件" : "运行 SQL 文件"} — {database}
            {table ? ` · ${table}` : ""}
          </span>
          <button type="button" className="modal-x" onClick={onClose} disabled={isBusy} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="modal-body transfer-body">
          {mode === "export" ? (
            <>
              <div className="transfer-row">
                <span className="transfer-label">范围</span>
                <span>{table ? `数据表 ${table}` : `数据库 ${database} 下的全部表`}</span>
              </div>
              <div className="transfer-row transfer-options">
                <span className="transfer-label">内容</span>
                <label>
                  <input
                    type="radio"
                    name="dump-content"
                    checked={content === "both"}
                    disabled={exporting}
                    onChange={() => setContent("both")}
                  />
                  结构和数据
                </label>
                <label>
                  <input
                    type="radio"
                    name="dump-content"
                    checked={content === "structure"}
                    disabled={exporting}
                    onChange={() => setContent("structure")}
                  />
                  仅结构
                </label>
                <label>
                  <input
                    type="radio"
                    name="dump-content"
                    checked={content === "data"}
                    disabled={exporting}
                    onChange={() => setContent("data")}
                  />
                  仅数据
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
                    导出前先删除同名表（DROP TABLE IF EXISTS）
                  </label>
                </div>
              )}

              {exporting && exportProgress && (
                <div className="transfer-progress">
                  正在导出（{exportProgress.tablesDone}/{exportProgress.tablesTotal}）：{" "}
                  {exportProgress.currentTable} · 已写入 {exportProgress.rows} 行
                </div>
              )}
              {exportSummary && (
                <div className="transfer-summary">
                  <div>
                    {exportSummary.cancelled ? "已停止导出（部分文件）" : "导出完成"}：共{" "}
                    {exportSummary.tables} 张表、{exportSummary.rows} 行，大小{" "}
                    {formatBytes(exportSummary.bytes)}，耗时{" "}
                    {formatElapsed(exportSummary.elapsedMs)}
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
                <span className="transfer-label">SQL 文件</span>
                <div className="transfer-path mono" title={file?.path ?? ""}>
                  {file ? `${file.path}（${formatBytes(file.size)}）` : "未选择文件"}
                </div>
                <button
                  type="button"
                  className="secondary-button transfer-pick-btn"
                  onClick={handlePickFile}
                  disabled={isBusy}
                >
                  选择文件...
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
                  遇到错误继续执行
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ignoreForeignKeys}
                    disabled={isBusy}
                    onChange={(e) => setIgnoreForeignKeys(e.target.checked)}
                  />
                  忽略外键检查
                </label>
              </div>

              {importRunning && (
                <div className="transfer-progress">
                  {importProgress
                    ? `正在执行：已执行 ${importProgress.executed} 条，失败 ${importProgress.failed} 条`
                    : "正在准备连接并解析 SQL…"}
                  {importProgress && (
                    <div className="transfer-sql-preview mono">{importProgress.preview}</div>
                  )}
                </div>
              )}
              {importSummary && (
                <div className="transfer-summary">
                  <div>
                    {importSummary.cancelled ? "已手动停止" : "运行完成"}：执行{" "}
                    {importSummary.executed} 条，成功 {importSummary.succeeded}，失败{" "}
                    {importSummary.failed}，耗时{" "}
                    {formatElapsed(importSummary.elapsedMs)}
                  </div>
                  {importSummary.errors.length > 0 && (
                    <div className="transfer-errors">
                      {importSummary.errors.map((err, idx) => (
                        <div key={idx} className="mono">
                          {err}
                        </div>
                      ))}
                      {importSummary.failed > importSummary.errors.length && (
                        <div>（其余错误未全部列出）</div>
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
            关闭
          </button>
          <div className="footer-right">
            {isBusy ? (
              <button
                type="button"
                className="secondary-button"
                disabled={cancelling}
                onClick={handleStop}
              >
                {cancelling ? "正在停止…" : "停止"}
              </button>
            ) : mode === "export" ? (
              <button type="button" className="primary" onClick={handleExport}>
                导出 SQL 文件...
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!file}
                onClick={handleRunImport}
              >
                开始运行
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
