import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, toDbError } from "../api";
import { useI18n } from "../i18n";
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
  const { t } = useI18n();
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
        return t("objAction.title.dropDatabase", { database: action.database });
      case "renameTable":
        return action.isView
          ? t("objAction.title.renameView", { table: action.table })
          : t("objAction.title.renameTable", { table: action.table });
      case "duplicateTable":
        return t("objAction.title.duplicateTable", { table: action.table });
      case "emptyTable":
        return t("objAction.title.emptyTable", { table: action.table });
      case "truncateTable":
        return t("objAction.title.truncateTable", { table: action.table });
      case "dropTable":
        return action.isView
          ? t("objAction.title.dropView", { table: action.table })
          : t("objAction.title.dropTable", { table: action.table });
    }
  }, [action, t]);

  const sqlPreview = useMemo(() => {
    const targetName = newName.trim() || t("objAction.placeholderNewName");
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
  }, [action, newName, includeData, t]);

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
    if (submitting) return t("common.executing");
    switch (action.kind) {
      case "dropDatabase":
        return t("objAction.submit.dropDatabase");
      case "renameTable":
        return t("objAction.submit.renameTable");
      case "duplicateTable":
        return t("objAction.submit.duplicateTable");
      case "emptyTable":
        return t("objAction.submit.emptyTable");
      case "truncateTable":
        return t("objAction.submit.truncateTable");
      case "dropTable":
        return action.isView ? t("objAction.submit.dropView") : t("objAction.submit.dropTable");
    }
  }, [action, submitting, t]);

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
            aria-label={t("common.close")}
          >
            ×
          </button>
        </div>

        <div className="modal-body ops-body">
          {action.kind === "dropDatabase" && (
            <>
              <div className="ops-danger-banner">
                {t("objAction.danger.dropDatabasePrefix")}
                <strong>{action.database}</strong>
                {t("objAction.danger.dropDatabaseSuffix")}
              </div>
              <div className="form-grid ops-form-grid">
                <label htmlFor="confirm-db-name">{t("objAction.confirmDbLabel")}</label>
                <input
                  id="confirm-db-name"
                  value={confirmText}
                  onChange={(event) => setConfirmText(event.target.value)}
                  placeholder={t("objAction.confirmDbPlaceholder", { database: action.database })}
                  autoFocus
                  disabled={submitting}
                />
              </div>
            </>
          )}

          {action.kind === "emptyTable" && (
            <div className="ops-danger-banner">
              {t("objAction.danger.emptyPrefix")}
              <strong>
                {action.database}.{action.table}
              </strong>
              {t("objAction.danger.emptyMiddle")}
              <code>DELETE FROM</code>
              {t("objAction.danger.emptySuffix")}
            </div>
          )}

          {action.kind === "truncateTable" && (
            <div className="ops-danger-banner">
              {t("objAction.danger.truncatePrefix")}
              <strong>
                {action.database}.{action.table}
              </strong>
              {t("objAction.danger.truncateMiddle")}
              <code>TRUNCATE TABLE</code>
              {t("objAction.danger.truncateSuffix")}
            </div>
          )}

          {action.kind === "dropTable" && (
            <div className="ops-danger-banner">
              {action.isView ? t("objAction.danger.dropViewPrefix") : t("objAction.danger.dropTablePrefix")}
              <strong>
                {action.database}.{action.table}
              </strong>
              {action.isView ? t("objAction.danger.dropViewSuffix") : t("objAction.danger.dropTableSuffix")}
            </div>
          )}

          {(action.kind === "renameTable" || action.kind === "duplicateTable") && (
            <div className="form-grid ops-form-grid">
              <label htmlFor="target-table-name">
                {action.kind === "renameTable" ? t("objAction.newName") : t("objAction.newTableName")}
              </label>
              <input
                id="target-table-name"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                autoFocus
                disabled={submitting}
                placeholder={t("objAction.newNamePlaceholder")}
              />
              {action.kind === "duplicateTable" && (
                <>
                  <label>{t("objAction.copyContent")}</label>
                  <div className="ops-radio-group">
                    <label>
                      <input
                        type="radio"
                        checked={includeData}
                        onChange={() => setIncludeData(true)}
                        disabled={submitting}
                      />
                      {t("objAction.structureAndData")}
                    </label>
                    <label>
                      <input
                        type="radio"
                        checked={!includeData}
                        onChange={() => setIncludeData(false)}
                        disabled={submitting}
                      />
                      {t("objAction.structureOnly")}
                    </label>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="ops-sql-block">
            <div className="ops-sql-label">{t("common.sqlPreview")}</div>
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
            {isDanger ? t("objAction.hintDanger") : t("objAction.hintSafe")}
          </div>
          <div className="footer-right">
            <button type="button" className="secondary-button" onClick={onClose} disabled={submitting}>
              {t("common.cancel")}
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
