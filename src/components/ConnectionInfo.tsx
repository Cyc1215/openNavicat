import { useEffect, useState } from "react";
import { api, toDbError } from "../api";
import { useI18n } from "../i18n";
import type { Cell, ConnectionProfile, DbError } from "../types";
import type { ConnectionTreeState } from "./Sidebar";

const SERVER_INFO_SQL = `SELECT
  VERSION() AS ver,
  @@version_comment AS ver_comment,
  @@hostname AS host_name,
  @@port AS srv_port,
  CURRENT_USER() AS cur_user,
  @@character_set_server AS char_set,
  @@collation_server AS coll_name`;

type ServerInfoState =
  | { status: "idle" | "loading" }
  | { status: "done"; values: Record<string, Cell> }
  | { status: "error"; error: DbError };

interface Props {
  profile: ConnectionProfile;
  tree: ConnectionTreeState;
  selectedDatabase: string;
  onConnect: () => void;
  onOpenWorkspace: () => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onNewConnection: () => void;
}

function text(value: Cell | undefined): string {
  if (value === null || value === undefined) return "-";
  return String(value);
}

export default function ConnectionInfo({
  profile,
  tree,
  selectedDatabase,
  onConnect,
  onOpenWorkspace,
  onDisconnect,
  onEdit,
  onNewConnection,
}: Props) {
  const { t } = useI18n();
  const session = tree.session;
  const sessionId = session?.sessionId ?? null;
  const [serverInfo, setServerInfo] = useState<ServerInfoState>({ status: "idle" });

  useEffect(() => {
    if (!sessionId) {
      setServerInfo({ status: "idle" });
      return;
    }
    let cancelled = false;
    setServerInfo({ status: "loading" });
    api
      .runSql(sessionId, SERVER_INFO_SQL)
      .then((result) => {
        if (cancelled) return;
        const row = result.rows[0] ?? [];
        const values: Record<string, Cell> = {};
        result.columns.forEach((column, index) => {
          values[column.name] = row[index] ?? null;
        });
        setServerInfo({ status: "done", values });
      })
      .catch((reason) => {
        if (!cancelled) setServerInfo({ status: "error", error: toDbError(reason) });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const values = serverInfo.status === "done" ? serverInfo.values : null;
  const statusLabel = session
    ? t("connInfo.connected")
    : tree.connecting
      ? t("connInfo.connecting")
      : tree.error
        ? t("connInfo.failed")
        : t("connInfo.offline");
  const dotClass = session
    ? ""
    : tree.error
      ? " error"
      : tree.connecting
        ? " connecting"
        : " offline";

  return (
    <main className="welcome-pane">
      <div className="welcome-card connection-info-card">
        <div className="conn-info-header">
          <svg className={`conn-info-icon${session ? " connected" : ""}`} viewBox="0 0 24 24" aria-hidden="true">
            <ellipse cx="12" cy="5.5" rx="7" ry="3" />
            <path d="M5 5.5v13c0 1.7 3.1 3 7 3s7-1.3 7-3v-13" />
            <path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
          </svg>
          <div>
            <h2>{profile.name}</h2>
            <span className="conn-info-subtitle">
              {session
                ? t("connInfo.dbVersionSubtitle", {
                    version:
                      session.serverKind === "mariadb"
                        ? session.serverVersion
                        : `MySQL ${session.serverVersion}`,
                  })
                : profile.dbType === "mariadb"
                  ? t("connInfo.mariadbSubtitle")
                  : t("connInfo.mysqlSubtitle")}
            </span>
          </div>
        </div>

        <div className="conn-status-row">
          <span className={`status-dot${dotClass}`} />
          <span>{statusLabel}</span>
          {session && (
            <span className="muted conn-status-extra">
              {t("connInfo.databaseCount", { count: session.databases.length })}
            </span>
          )}
        </div>

        {session && (
          <>
            <h3 className="conn-section-title">{t("connInfo.serverSection")}</h3>
            <dl className="conn-info-grid">
              <dt>{t("connInfo.version")}</dt>
              <dd className="mono version-value">{text(values?.ver ?? session.serverVersion)}</dd>
              {values?.ver_comment != null && (
                <>
                  <dt>{t("connInfo.versionComment")}</dt>
                  <dd>{text(values.ver_comment)}</dd>
                </>
              )}
              <dt>{t("connInfo.serverHost")}</dt>
              <dd className="mono">
                {values ? `${text(values.host_name)}:${text(values.srv_port)}` : `${profile.host}:${profile.port}`}
              </dd>
              <dt>{t("connInfo.currentUser")}</dt>
              <dd className="mono">{values ? text(values.cur_user) : `${profile.user}@${profile.host}`}</dd>
              {values && (
                <>
                  <dt>{t("connInfo.charsetCollation")}</dt>
                  <dd className="mono">
                    {text(values.char_set)} / {text(values.coll_name)}
                  </dd>
                </>
              )}
              <dt>{t("connInfo.currentDb")}</dt>
              <dd className="mono">{selectedDatabase || session.currentDatabase || t("common.unselected")}</dd>
            </dl>
            {serverInfo.status === "loading" && <div className="status-line">{t("connInfo.readingServerInfo")}</div>}
            {serverInfo.status === "error" && (
              <div className="error-box conn-info-error">{serverInfo.error.message}</div>
            )}
          </>
        )}

        <h3 className="conn-section-title">{t("connInfo.configSection")}</h3>
        <dl className="conn-info-grid">
          <dt>{t("connInfo.dbType")}</dt>
          <dd>{profile.dbType === "mariadb" ? "MariaDB" : "MySQL"}</dd>
          <dt>{t("connInfo.name")}</dt>
          <dd>{profile.name}</dd>
          <dt>{t("connInfo.host")}</dt>
          <dd className="mono">{profile.host}</dd>
          <dt>{t("connInfo.port")}</dt>
          <dd className="mono">{profile.port}</dd>
          <dt>{t("connInfo.user")}</dt>
          <dd className="mono">{profile.user}</dd>
          <dt>{t("connInfo.defaultDb")}</dt>
          <dd className="mono">{profile.database || t("common.unspecified")}</dd>
          <dt>{t("connInfo.sslMode")}</dt>
          <dd>
            {profile.sslMode === "disabled"
              ? t("connInfo.sslDisabled")
              : profile.sslMode === "required"
                ? t("connInfo.sslRequired")
                : t("connInfo.sslPreferred")}
          </dd>
          <dt>{t("connInfo.password")}</dt>
          <dd>{profile.password ? "••••••••" : t("connInfo.passwordNotSaved")}</dd>
        </dl>

        {!session && tree.error && (
          <div className="error-box conn-info-error">
            {tree.error.code && <span className="error-code">[{tree.error.code}]</span>}
            {tree.error.message}
          </div>
        )}

        <div className="welcome-actions">
          {session ? (
            <>
              <button className="primary" onClick={onOpenWorkspace}>
                {t("connInfo.newQuery")}
              </button>
              <button className="secondary-button" onClick={onDisconnect}>
                {t("common.disconnectFull")}
              </button>
            </>
          ) : (
            <button className="primary" disabled={tree.connecting} onClick={onConnect}>
              {tree.connecting ? t("common.connecting") : t("common.connect")}
            </button>
          )}
          <button className="secondary-button" onClick={onEdit}>
            {t("connInfo.editConnection")}
          </button>
          <button className="secondary-button" onClick={onNewConnection}>
            {t("connInfo.newConnection")}
          </button>
        </div>
        <p className="conn-info-tip">
          {session ? t("connInfo.tipConnected") : t("connInfo.tipOffline")}
        </p>
      </div>
    </main>
  );
}
