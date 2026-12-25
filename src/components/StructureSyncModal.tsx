import { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { MariaSQL, MySQL, sql } from "@codemirror/lang-sql";
import { api, toDbError } from "../api";
import { toConnectParams } from "../connections";
import { useI18n, type MessageKey } from "../i18n";
import type { ConnectionProfile, SchemaDiffKind, TableDiff } from "../types";

const SYSTEM_DBS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);

function defaultDatabase(profile: ConnectionProfile, databases: string[], preferred?: string | null): string {
  for (const candidate of [preferred, profile.database]) {
    if (candidate && databases.includes(candidate)) return candidate;
  }
  return databases.find((db) => !SYSTEM_DBS.has(db)) ?? databases[0] ?? "";
}

const KIND_LABEL_KEY: Record<SchemaDiffKind, MessageKey> = {
  create: "sync.kind.create",
  alter: "sync.kind.alter",
  drop: "sync.kind.drop",
  same: "sync.kind.same",
};

type RowStatus = { state: "running" | "ok" | "error"; message?: string };

interface Props {
  profiles: ConnectionProfile[];
  initialSourceProfileId: string | null;
  initialSourceDatabase: string | null;
  onClose: () => void;
}

export default function StructureSyncModal({
  profiles,
  initialSourceProfileId,
  initialSourceDatabase,
  onClose,
}: Props) {
  const { t } = useI18n();
  const initialSource = profiles.find((p) => p.id === initialSourceProfileId) ?? profiles[0];
  const initialTarget =
    profiles.find((p) => p.id !== initialSource?.id) ?? initialSource;

  const [sourceProfileId, setSourceProfileId] = useState(initialSource?.id ?? "");
  const [targetProfileId, setTargetProfileId] = useState(initialTarget?.id ?? "");
  const [sourceDb, setSourceDb] = useState(initialSourceDatabase ?? "");
  const [targetDb, setTargetDb] = useState("");
  const [isLight, setIsLight] = useState(
    () => document.documentElement.dataset.theme === "light",
  );
  const sourceProfile = profiles.find((p) => p.id === sourceProfileId);
  const targetProfile = profiles.find((p) => p.id === targetProfileId);
  const previewExtensions = useMemo(
    () => [sql({ dialect: sourceProfile?.dbType === "mariadb" ? MariaSQL : MySQL })],
    [sourceProfile?.dbType],
  );

  useEffect(() => {
    const observer = new MutationObserver(() =>
      setIsLight(document.documentElement.dataset.theme === "light"),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  const [sourceDbs, setSourceDbs] = useState<string[]>([]);
  const [targetDbs, setTargetDbs] = useState<string[]>([]);
  const [endpointError, setEndpointError] = useState<string | null>(null);

  const [diffs, setDiffs] = useState<TableDiff[] | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [statusMap, setStatusMap] = useState<Record<string, RowStatus>>({});

  const [comparing, setComparing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  const busy = comparing || applying;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  useEffect(() => {
    if (!sourceProfile) return;
    let cancelled = false;
    api
      .listDatabasesForParams(toConnectParams(sourceProfile))
      .then((databases) => {
        if (cancelled) return;
        setSourceDbs(databases);
        setSourceDb((prev) =>
          prev && databases.includes(prev)
            ? prev
            : defaultDatabase(sourceProfile, databases, initialSourceDatabase),
        );
      })
      .catch((reason) => {
        if (!cancelled) setEndpointError(t("sync.sourceConnFailed", { message: toDbError(reason).message }));
      });
    return () => {
      cancelled = true;
    };
  }, [sourceProfileId]);

  useEffect(() => {
    if (!targetProfile) return;
    let cancelled = false;
    api
      .listDatabasesForParams(toConnectParams(targetProfile))
      .then((databases) => {
        if (cancelled) return;
        setTargetDbs(databases);
        setTargetDb((prev) =>
          prev && databases.includes(prev)
            ? prev
            : defaultDatabase(targetProfile, databases),
        );
      })
      .catch((reason) => {
        if (!cancelled) setEndpointError(t("sync.targetConnFailed", { message: toDbError(reason).message }));
      });
    return () => {
      cancelled = true;
    };
  }, [targetProfileId]);

  function swapEndpoints() {
    setSourceProfileId(targetProfileId);
    setTargetProfileId(sourceProfileId);
    setSourceDb(targetDb);
    setTargetDb(sourceDb);
    setDiffs(null);
    setSelectedTable(null);
    setStatusMap({});
    setSummary(null);
  }

  function invalidateResults() {
    setDiffs(null);
    setSelectedTable(null);
    setStatusMap({});
    setSummary(null);
    setError(null);
  }

  async function handleCompare() {
    if (!sourceProfile || !targetProfile) {
      setError(t("sync.errorSelectConnections"));
      return;
    }
    if (!sourceDb || !targetDb) {
      setError(t("sync.errorSelectDatabases"));
      return;
    }
    setComparing(true);
    setError(null);
    setEndpointError(null);
    setSummary(null);
    setStatusMap({});
    try {
      const list = await api.compareSchema(
        toConnectParams(sourceProfile),
        sourceDb,
        toConnectParams(targetProfile),
        targetDb,
      );
      setDiffs(list);
      const nextChecked: Record<string, boolean> = {};
      for (const item of list) {
        nextChecked[item.name] = item.kind === "create" || item.kind === "alter";
      }
      setChecked(nextChecked);
      const firstDiff = list.find((item) => item.kind !== "same") ?? list[0] ?? null;
      setSelectedTable(firstDiff?.name ?? null);
      if (list.every((item) => item.kind === "same")) {
        setSummary(t("sync.summarySame"));
      }
    } catch (reason) {
      setDiffs(null);
      setError(toDbError(reason).message);
    } finally {
      setComparing(false);
    }
  }

  async function handleApply() {
    if (!targetProfile || !diffs || applying) return;
    const targets = diffs.filter((item) => checked[item.name] && item.statements.length > 0);
    if (targets.length === 0) return;
    if (targets.some((item) => item.kind === "drop")) {
      if (!window.confirm(t("sync.confirmDrop"))) {
        return;
      }
    }

    setApplying(true);
    setError(null);
    setSummary(null);
    setStatusMap((prev) => {
      const next = { ...prev };
      for (const item of targets) next[item.name] = { state: "running" };
      return next;
    });

    try {
      const statements = targets.flatMap((item) => item.statements);
      const outcomes = await api.executeSchemaSync(
        toConnectParams(targetProfile),
        targetDb,
        statements,
      );

      const nextStatus: Record<string, RowStatus> = {};
      let cursor = 0;
      for (const item of targets) {
        let failure: string | undefined;
        for (let i = 0; i < item.statements.length; i += 1) {
          const outcome = outcomes[cursor++];
          if (!outcome.ok && !failure) {
            failure = outcome.error ?? t("sync.execFailed");
          }
        }
        nextStatus[item.name] = failure
          ? { state: "error", message: failure }
          : { state: "ok" };
      }
      setStatusMap((prev) => ({ ...prev, ...nextStatus }));
      const okCount = Object.values(nextStatus).filter((s) => s.state === "ok").length;
      const failCount = targets.length - okCount;
      setSummary(
        failCount === 0
          ? t("sync.summaryDone", { ok: okCount })
          : t("sync.summaryPartial", { ok: okCount, fail: failCount }),
      );
    } catch (reason) {
      const message = toDbError(reason).message;
      setStatusMap((prev) => {
        const next = { ...prev };
        for (const item of targets) {
          if (next[item.name]?.state === "running") {
            next[item.name] = { state: "error", message };
          }
        }
        return next;
      });
      setError(message);
    } finally {
      setApplying(false);
    }
  }

  const visibleDiffs = (diffs ?? []).filter((item) => !onlyDiff || item.kind !== "same");
  const syncableVisible = visibleDiffs.filter((item) => item.statements.length > 0);
  const allVisibleChecked =
    syncableVisible.length > 0 && syncableVisible.every((item) => checked[item.name]);
  const selectedCount = (diffs ?? []).filter(
    (item) => checked[item.name] && item.statements.length > 0,
  ).length;
  const selectedDiff = diffs?.find((item) => item.name === selectedTable) ?? null;
  const selectedStatus = selectedDiff ? statusMap[selectedDiff.name] : undefined;

  function toggleAllVisible() {
    const nextValue = !allVisibleChecked;
    setChecked((prev) => {
      const next = { ...prev };
      for (const item of syncableVisible) next[item.name] = nextValue;
      return next;
    });
  }

  function previewSql(diff: TableDiff | null): string {
    if (!diff || diff.kind === "same") return "";
    return diff.statements.map((stmt) => (stmt.endsWith(";") ? stmt : `${stmt};`)).join("\n\n");
  }

  const previewPlaceholder = !selectedDiff
    ? t("sync.previewEmpty")
    : selectedDiff.kind === "same"
      ? t("sync.previewSame")
      : "";
  const activePreviewSql = previewSql(selectedDiff);

  if (profiles.length === 0) {
    return (
      <div className="modal-backdrop">
        <div className="conn-modal sync-modal sync-modal-empty" role="dialog" aria-label={t("sync.title")}>
          <div className="modal-title">
            <span>{t("sync.title")}</span>
            <button type="button" className="modal-x" onClick={onClose} aria-label={t("common.close")}>
              ×
            </button>
          </div>
          <div className="sync-body">{t("sync.noProfiles")}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="conn-modal sync-modal" role="dialog" aria-label={t("sync.title")}>
        <div className="modal-title">
          <span>{t("sync.title")}</span>
          <button type="button" className="modal-x" onClick={onClose} disabled={applying} aria-label={t("common.close")}>
            ×
          </button>
        </div>

        <div className="sync-body">
          <div className="sync-endpoints">
            <div className="sync-endpoint-box">
              <div className="sync-endpoint-title">{t("sync.source")}</div>
              <label>
                <span>{t("sync.connection")}</span>
                <select
                  value={sourceProfileId}
                  disabled={busy}
                  onChange={(e) => {
                    setSourceProfileId(e.target.value);
                    setSourceDb("");
                    setEndpointError(null);
                    invalidateResults();
                  }}
                >
                  {profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name} ({profile.host})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{t("sync.database")}</span>
                <select
                  value={sourceDb}
                  disabled={busy || sourceDbs.length === 0}
                  onChange={(e) => {
                    setSourceDb(e.target.value);
                    invalidateResults();
                  }}
                >
                  {sourceDbs.length === 0 && <option value="">{t("common.loading")}</option>}
                  {sourceDbs.map((db) => (
                    <option key={db} value={db}>
                      {db}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <button
              type="button"
              className="sync-swap"
              title={t("sync.swapTitle")}
              disabled={busy}
              onClick={swapEndpoints}
            >
              ⇄
            </button>

            <div className="sync-endpoint-box">
              <div className="sync-endpoint-title">{t("sync.target")}</div>
              <label>
                <span>{t("sync.connection")}</span>
                <select
                  value={targetProfileId}
                  disabled={busy}
                  onChange={(e) => {
                    setTargetProfileId(e.target.value);
                    setTargetDb("");
                    setEndpointError(null);
                    invalidateResults();
                  }}
                >
                  {profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name} ({profile.host})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{t("sync.database")}</span>
                <select
                  value={targetDb}
                  disabled={busy || targetDbs.length === 0}
                  onChange={(e) => {
                    setTargetDb(e.target.value);
                    invalidateResults();
                  }}
                >
                  {targetDbs.length === 0 && <option value="">{t("common.loading")}</option>}
                  {targetDbs.map((db) => (
                    <option key={db} value={db}>
                      {db}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {endpointError && <div className="error-box">{endpointError}</div>}

          <div className="sync-toolbar">
            <span className="sync-stats">
              {diffs
                ? t("sync.stats", { total: diffs.length, selected: selectedCount })
                : t("sync.statsIdle")}
            </span>
            <label className="sync-only-diff">
              <input
                type="checkbox"
                checked={onlyDiff}
                onChange={(e) => setOnlyDiff(e.target.checked)}
              />
              {t("sync.onlyDiff")}
            </label>
          </div>

          <div className="sync-table-wrap">
            <table className="sync-table">
              <thead>
                <tr>
                  <th className="sync-col-check">
                    <input
                      type="checkbox"
                      checked={allVisibleChecked}
                      disabled={syncableVisible.length === 0 || applying}
                      onChange={toggleAllVisible}
                      title={t("sync.checkAllTitle")}
                    />
                  </th>
                  <th>{t("sync.colTable")}</th>
                  <th className="sync-col-kind">{t("sync.colDiff")}</th>
                  <th className="sync-col-status">{t("sync.colStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleDiffs.map((item) => {
                  const status = statusMap[item.name];
                  return (
                    <tr
                      key={item.name}
                      className={item.name === selectedTable ? "selected" : ""}
                      onClick={() => setSelectedTable(item.name)}
                    >
                      <td className="sync-col-check" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={Boolean(checked[item.name]) && item.statements.length > 0}
                          disabled={item.statements.length === 0 || applying}
                          onChange={(e) =>
                            setChecked((prev) => ({ ...prev, [item.name]: e.target.checked }))
                          }
                        />
                      </td>
                      <td className="mono sync-table-name">{item.name}</td>
                      <td>
                        <span className={`diff-badge ${item.kind}`}>{t(KIND_LABEL_KEY[item.kind])}</span>
                      </td>
                      <td className={`sync-status ${status?.state ?? ""}`} title={status?.message}>
                        {status
                          ? status.state === "running"
                            ? t("common.executing")
                            : status.state === "ok"
                              ? t("common.success")
                              : t("common.failed")
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
                {visibleDiffs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="sync-empty">
                      {comparing ? t("sync.comparing") : diffs ? t("sync.noDiff") : t("sync.notCompared")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="sync-preview">
            {selectedStatus?.state === "error" && (
              <div className="sync-preview-error">{selectedStatus.message}</div>
            )}
            {activePreviewSql ? (
              <CodeMirror
                className="sync-sql-codemirror"
                value={activePreviewSql}
                extensions={previewExtensions}
                theme={isLight ? "light" : "dark"}
                height="100%"
                editable={false}
                readOnly
                basicSetup={{
                  lineNumbers: true,
                  highlightActiveLine: false,
                  highlightActiveLineGutter: false,
                  foldGutter: false,
                  autocompletion: false,
                }}
              />
            ) : (
              <div className="sync-preview-empty">{previewPlaceholder}</div>
            )}
          </div>

          {error && (
            <div className="error-box">
              {error}
            </div>
          )}
          {summary && <div className="sync-summary">{summary}</div>}
        </div>

        <div className="modal-footer">
          <button type="button" className="secondary-button" onClick={onClose} disabled={applying}>
            {t("common.close")}
          </button>
          <div className="footer-right">
            <button
              type="button"
              className="secondary-button"
              disabled={busy || !sourceDb || !targetDb}
              onClick={handleCompare}
            >
              {comparing ? t("sync.comparingBtn") : t("sync.compare")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || selectedCount === 0}
              onClick={handleApply}
            >
              {applying ? t("sync.syncingBtn") : t("sync.syncSelected", { count: selectedCount })}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
