import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useI18n } from "../i18n";
import { formatSqlValue, quoteIdent } from "../sqlText";
import type { Cell, DbError, MutationResult, ResultColumn } from "../types";

interface Props {
  /** Unquoted `database.table`, for the warning text. */
  tableName: string;
  /** Quoted `database`.`table` for the SQL preview. */
  targetTable: string;
  columns: ResultColumn[];
  keyColumns: string[];
  /** The rows to delete, as shown in the grid. */
  rows: Cell[][];
  onConfirm: () => Promise<MutationResult>;
  onClose: () => void;
}

export default function DeleteRowsModal({
  tableName,
  targetTable,
  columns,
  keyColumns,
  rows,
  onConfirm,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DbError | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submitting, onClose]);

  const sqlPreview = useMemo(() => {
    const locate = (row: Cell[]) =>
      keyColumns
        .map((name) => {
          const index = columns.findIndex((column) => column.name === name);
          const value = index >= 0 ? row[index] : null;
          return value === null || value === undefined
            ? `${quoteIdent(name)} IS NULL`
            : `${quoteIdent(name)} = ${formatSqlValue(value, columns[index])}`;
        })
        .join(" AND ");
    return `DELETE FROM ${targetTable}\nWHERE ${rows.map((row) => `(${locate(row)})`).join(" OR ")};`;
  }, [targetTable, columns, keyColumns, rows]);

  const submitLabel = submitting
    ? t("common.executing")
    : rows.length > 1
      ? t("grid.edit.deleteRows", { count: rows.length })
      : t("grid.edit.deleteRow");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await onConfirm();
    setSubmitting(false);
    // On failure the dialog stays open with the reason, so the choice can be reconsidered.
    if (result.ok) onClose();
    else setError(result.error);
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
          <span>{t("grid.edit.deleteTitle")}</span>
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
          <div className="ops-danger-banner">
            {t("grid.edit.deleteDangerPrefix")}
            <strong>{tableName}</strong>
            {t("grid.edit.deleteDangerSuffix", { count: rows.length })}
          </div>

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
          <div className="muted ops-hint">{t("objAction.hintDanger")}</div>
          <div className="footer-right">
            <button type="button" className="secondary-button" onClick={onClose} disabled={submitting}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="danger-button" disabled={submitting}>
              {submitLabel}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
