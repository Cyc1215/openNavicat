import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, toDbError } from "../api";
import { useI18n } from "../i18n";
import type { CharsetInfo, DbError } from "../types";

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

interface Props {
  mode: "create" | "edit";
  sessionId: string;
  initialDatabase?: string;
  onClose: () => void;
  onSuccess: (database: string) => void;
}

export default function DatabaseModal({
  mode,
  sessionId,
  initialDatabase = "",
  onClose,
  onSuccess,
}: Props) {
  const { t } = useI18n();
  const [name, setName] = useState(initialDatabase);
  const [charsets, setCharsets] = useState<CharsetInfo[]>([]);
  const [charset, setCharset] = useState(mode === "create" ? "utf8mb4" : "");
  const [collation, setCollation] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DbError | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const loadCharsets = api.listCharsets(sessionId);
    const loadInfo =
      mode === "edit" && initialDatabase
        ? api.getDatabaseInfo(sessionId, initialDatabase)
        : Promise.resolve(null);

    Promise.all([loadCharsets, loadInfo])
      .then(([charsetList, info]) => {
        if (cancelled) return;
        setCharsets(charsetList);
        if (info) {
          setCharset(info.charset ?? "");
          setCollation(info.collation ?? "");
        } else {
          const preferred =
            charsetList.find((item) => item.name === "utf8mb4") ?? charsetList[0] ?? null;
          if (preferred) {
            setCharset(preferred.name);
            const preferredCollation =
              preferred.collations.find((c) => c === "utf8mb4_unicode_ci") ??
              preferred.collations.find((c) => c === "utf8mb4_0900_ai_ci") ??
              preferred.defaultCollation;
            setCollation(preferredCollation);
          }
        }
      })
      .catch((reason) => {
        if (!cancelled) setError(toDbError(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sessionId, mode, initialDatabase]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submitting, onClose]);

  const currentCharset = useMemo(
    () => charsets.find((item) => item.name === charset) ?? null,
    [charsets, charset],
  );

  const sqlPreview = useMemo(() => {
    const trimmedName = name.trim();
    const target = trimmedName ? quoteIdent(trimmedName) : t("dbModal.placeholderName");
    const parts = [mode === "create" ? `CREATE DATABASE ${target}` : `ALTER DATABASE ${target}`];
    if (charset) parts.push(`CHARACTER SET ${charset}`);
    if (collation) parts.push(`COLLATE ${collation}`);
    return `${parts.join(" ")};`;
  }, [mode, name, charset, collation, t]);

  function handleCharsetChange(nextCharset: string) {
    setCharset(nextCharset);
    const info = charsets.find((item) => item.name === nextCharset);
    setCollation(info?.defaultCollation ?? "");
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError({ message: t("dbModal.errorNameRequired"), code: null });
      return;
    }
    if (mode === "edit" && !charset && !collation) {
      setError({ message: t("dbModal.errorCharsetOrCollation"), code: null });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (mode === "create") {
        await api.createDatabase(sessionId, trimmedName, charset || null, collation || null);
      } else {
        await api.alterDatabase(sessionId, trimmedName, charset || null, collation || null);
      }
      onSuccess(trimmedName);
      onClose();
    } catch (reason) {
      setError(toDbError(reason));
    } finally {
      setSubmitting(false);
    }
  }

  const canSubmit =
    !loading &&
    !submitting &&
    name.trim().length > 0 &&
    (mode === "create" || Boolean(charset || collation));

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <form className="conn-modal ops-modal" onSubmit={handleSubmit}>
        <div className="modal-title">
          <span>
            {mode === "create"
              ? t("dbModal.titleCreate")
              : t("dbModal.titleEdit", { database: initialDatabase })}
          </span>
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
          <div className="form-grid ops-form-grid">
            <label htmlFor="db-name">{t("dbModal.name")}</label>
            <input
              id="db-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={mode === "edit" || submitting}
              autoFocus={mode === "create"}
              placeholder={t("dbModal.namePlaceholder")}
            />

            <label htmlFor="db-charset">{t("dbModal.charset")}</label>
            <select
              id="db-charset"
              value={charset}
              onChange={(event) => handleCharsetChange(event.target.value)}
              disabled={loading || submitting}
            >
              <option value="">{t("common.defaultOption")}</option>
              {charsets.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>

            <label htmlFor="db-collation">{t("dbModal.collation")}</label>
            <select
              id="db-collation"
              value={collation}
              onChange={(event) => setCollation(event.target.value)}
              disabled={loading || submitting || !currentCharset}
            >
              <option value="">{t("common.defaultOption")}</option>
              {(currentCharset?.collations ?? []).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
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
          <div className="muted ops-hint">
            {loading
              ? t("dbModal.hintLoading")
              : mode === "edit"
                ? t("dbModal.hintEdit")
                : t("dbModal.hintCreate")}
          </div>
          <div className="footer-right">
            <button type="button" className="secondary-button" onClick={onClose} disabled={submitting}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="primary" disabled={!canSubmit}>
              {submitting
                ? t("common.executing")
                : mode === "create"
                  ? t("common.create")
                  : t("common.save")}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
