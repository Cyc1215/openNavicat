import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, toDbError } from "../api";
import type { DbError } from "../types";

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

export type ObjectAction =
  | { kind: "dropDatabase"; database: string }
  | { kind: "renameTable"; database: string; table: string; isView: boolean }
  | { kind: "duplicateTable"; database: string; table: string }
  | { kind: "emptyTable"; database: string; table: string }
  | { kind: "truncateTable"; database: string; table: string }
  | { kind: "dropTable"; database: string; table: string; isView: boolean };

interface Props {
  sessionId: string;
  action: ObjectAction;
  onClose: () => void;
  onDone: (result: { action: ObjectAction; newName?: string }) => void;
}

export default function ObjectActionModal({ sessionId, action, onClose, onDone }: Props) {
  const [newName, setNewName] = useState(() => {
    if (action.kind === "renameTable") return action.table;
    if (action.kind === "duplicateTable") return `${action.table}_copy`;
    return "";
  });
  const [includeData, setIncludeData] = useState(true);
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DbError | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submitting, onClose]);

  const title = useMemo(() => {
    switch (action.kind) {
      case "dropDatabase":
        return `删除数据库 - ${action.database}`;
      case "renameTable":
        return action.isView ? `重命名视图 - ${action.table}` : `重命名表 - ${action.table}`;
      case "duplicateTable":
        return `复制表 - ${action.table}`;
      case "emptyTable":
        return `清空表 - ${action.table}`;
      case "truncateTable":
        return `截断表 - ${action.table}`;
      case "dropTable":
        return action.isView ? `删除视图 - ${action.table}` : `删除表 - ${action.table}`;
    }
  }, [action]);

  const sqlPreview = useMemo(() => {
    const targetName = newName.trim() || "<新表名>";
    switch (action.kind) {
      case "dropDatabase":
        return `DROP DATABASE ${quoteIdent(action.database)};`;
      case "renameTable":
        return `RENAME TABLE ${quoteIdent(action.database)}.${quoteIdent(action.table)} TO ${quoteIdent(action.database)}.${quoteIdent(targetName)};`;
      case "duplicateTable": {
        const db = quoteIdent(action.database);
        const src = quoteIdent(action.table);
        const dst = quoteIdent(targetName);
        const createLine = `CREATE TABLE ${db}.${dst} LIKE ${db}.${src};`;
        return includeData
          ? `${createLine}\nINSERT INTO ${db}.${dst} SELECT * FROM ${db}.${src};`
          : createLine;
      }
      case "emptyTable":
        return `DELETE FROM ${quoteIdent(action.database)}.${quoteIdent(action.table)};`;
      case "truncateTable":
        return `TRUNCATE TABLE ${quoteIdent(action.database)}.${quoteIdent(action.table)};`;
      case "dropTable":
        return `DROP ${action.isView ? "VIEW" : "TABLE"} ${quoteIdent(action.database)}.${quoteIdent(action.table)};`;
    }
  }, [action, newName, includeData]);

  const isDanger =
    action.kind === "dropDatabase" ||
    action.kind === "emptyTable" ||
    action.kind === "truncateTable" ||
    action.kind === "dropTable";

  const canSubmit = useMemo(() => {
    if (submitting) return false;
    switch (action.kind) {
      case "dropDatabase":
        return confirmText.trim() === action.database;
      case "renameTable":
      case "duplicateTable": {
        const trimmed = newName.trim();
        return trimmed.length > 0 && trimmed !== action.table;
      }
      case "emptyTable":
      case "truncateTable":
      case "dropTable":
        return true;
    }
  }, [action, confirmText, newName, submitting]);

  const submitLabel = useMemo(() => {
    if (submitting) return "执行中…";
    switch (action.kind) {
      case "dropDatabase":
        return "确认删除数据库";
      case "renameTable":
        return "重命名";
      case "duplicateTable":
        return "复制";
      case "emptyTable":
        return "确认清空";
      case "truncateTable":
        return "确认截断";
      case "dropTable":
        return action.isView ? "确认删除视图" : "确认删除表";
    }
  }, [action, submitting]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      switch (action.kind) {
        case "dropDatabase":
          await api.dropDatabase(sessionId, action.database);
          onDone({ action });
          break;
        case "renameTable": {
          const trimmed = newName.trim();
          await api.renameTable(sessionId, action.database, action.table, trimmed);
          onDone({ action, newName: trimmed });
          break;
        }
        case "duplicateTable": {
          const trimmed = newName.trim();
          await api.duplicateTable(
            sessionId,
            action.database,
            action.table,
            trimmed,
            includeData,
          );
          onDone({ action, newName: trimmed });
          break;
        }
        case "emptyTable":
          await api.emptyTable(sessionId, action.database, action.table);
          onDone({ action });
          break;
        case "truncateTable":
          await api.truncateTable(sessionId, action.database, action.table);
          onDone({ action });
          break;
        case "dropTable":
          await api.dropTable(sessionId, action.database, action.table, action.isView);
          onDone({ action });
          break;
      }
      onClose();
    } catch (reason) {
      setError(toDbError(reason));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <form className="conn-modal ops-modal" onSubmit={handleSubmit}>
        <div className="modal-title">
          <span>{title}</span>
          <button
            type="button"
            className="modal-x"
            onClick={onClose}
            disabled={submitting}
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="modal-body ops-body">
          {action.kind === "dropDatabase" && (
            <>
              <div className="ops-danger-banner">
                此操作将永久删除数据库 <strong>{action.database}</strong> 及其中的全部表和数据，无法撤销。
              </div>
              <div className="form-grid ops-form-grid">
                <label htmlFor="confirm-db-name">确认库名</label>
                <input
                  id="confirm-db-name"
                  value={confirmText}
                  onChange={(event) => setConfirmText(event.target.value)}
                  placeholder={`请输入 ${action.database}`}
                  autoFocus
                  disabled={submitting}
                />
              </div>
            </>
          )}

          {action.kind === "emptyTable" && (
            <div className="ops-danger-banner">
              将清空表 <strong>{action.database}.{action.table}</strong> 中的全部数据（执行{" "}
              <code>DELETE FROM</code>），保留自增计数且不会删除表结构，操作不可撤销。
            </div>
          )}

          {action.kind === "truncateTable" && (
            <div className="ops-danger-banner">
              将截断表 <strong>{action.database}.{action.table}</strong>（执行{" "}
              <code>TRUNCATE TABLE</code>），删除全部数据并重置自增计数，无法通过事务回滚。
            </div>
          )}

          {action.kind === "dropTable" && (
            <div className="ops-danger-banner">
              将永久删除{action.isView ? "视图" : "表"}{" "}
              <strong>
                {action.database}.{action.table}
              </strong>
              {action.isView ? "。" : "及其中的全部数据，无法撤销。"}
            </div>
          )}

          {(action.kind === "renameTable" || action.kind === "duplicateTable") && (
            <div className="form-grid ops-form-grid">
              <label htmlFor="target-table-name">
                {action.kind === "renameTable" ? "新名称" : "新表名"}
              </label>
              <input
                id="target-table-name"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                autoFocus
                disabled={submitting}
                placeholder="输入新表名"
              />
              {action.kind === "duplicateTable" && (
                <>
                  <label>复制内容</label>
                  <div className="ops-radio-group">
                    <label>
                      <input
                        type="radio"
                        checked={includeData}
                        onChange={() => setIncludeData(true)}
                        disabled={submitting}
                      />
                      结构与数据
                    </label>
                    <label>
                      <input
                        type="radio"
                        checked={!includeData}
                        onChange={() => setIncludeData(false)}
                        disabled={submitting}
                      />
                      仅结构
                    </label>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="ops-sql-block">
            <div className="ops-sql-label">SQL 预览</div>
            <pre className="ops-sql-preview">{sqlPreview}</pre>
          </div>

          {error && (
            <div className="error-box modal-error">
              {error.code && <span className="error-code">[{error.code}]</span>}
              {error.message}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <div className="muted ops-hint">
            {isDanger ? "高风险操作，请确认 SQL 后执行" : "DDL 执行后立即生效"}
          </div>
          <div className="footer-right">
            <button type="button" className="secondary-button" onClick={onClose} disabled={submitting}>
              取消
            </button>
            <button
              type="submit"
              className={isDanger ? "danger-button" : "primary"}
              disabled={!canSubmit}
            >
              {submitLabel}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
