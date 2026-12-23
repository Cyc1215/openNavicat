import { useEffect, useState } from "react";
import { api, toDbError } from "../api";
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
    ? "已连接"
    : tree.connecting
      ? "连接中…"
      : tree.error
        ? "连接失败（未连接）"
        : "未连接";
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
              {session ? `数据库版本：${session.serverVersion}` : "MySQL / MariaDB 连接"}
            </span>
          </div>
        </div>

        <div className="conn-status-row">
          <span className={`status-dot${dotClass}`} />
          <span>{statusLabel}</span>
          {session && <span className="muted conn-status-extra">{session.databases.length} 个数据库</span>}
        </div>

        {session && (
          <>
            <h3 className="conn-section-title">服务器信息</h3>
            <dl className="conn-info-grid">
              <dt>数据库版本</dt>
              <dd className="mono version-value">{text(values?.ver ?? session.serverVersion)}</dd>
              {values?.ver_comment != null && (
                <>
                  <dt>版本说明</dt>
                  <dd>{text(values.ver_comment)}</dd>
                </>
              )}
              <dt>服务端主机</dt>
              <dd className="mono">
                {values ? `${text(values.host_name)}:${text(values.srv_port)}` : `${profile.host}:${profile.port}`}
              </dd>
              <dt>当前账号</dt>
              <dd className="mono">{values ? text(values.cur_user) : `${profile.user}@${profile.host}`}</dd>
              {values && (
                <>
                  <dt>字符集 / 排序</dt>
                  <dd className="mono">
                    {text(values.char_set)} / {text(values.coll_name)}
                  </dd>
                </>
              )}
              <dt>当前数据库</dt>
              <dd className="mono">{selectedDatabase || session.currentDatabase || "（未选择）"}</dd>
            </dl>
            {serverInfo.status === "loading" && <div className="status-line">正在读取服务器信息…</div>}
            {serverInfo.status === "error" && (
              <div className="error-box conn-info-error">{serverInfo.error.message}</div>
            )}
          </>
        )}

        <h3 className="conn-section-title">连接配置</h3>
        <dl className="conn-info-grid">
          <dt>连接名</dt>
          <dd>{profile.name}</dd>
          <dt>主机</dt>
          <dd className="mono">{profile.host}</dd>
          <dt>端口</dt>
          <dd className="mono">{profile.port}</dd>
          <dt>用户名</dt>
          <dd className="mono">{profile.user}</dd>
          <dt>默认数据库</dt>
          <dd className="mono">{profile.database || "（未指定）"}</dd>
          <dt>SSL 模式</dt>
          <dd>
            {profile.sslMode === "disabled"
              ? "禁用（Disabled）"
              : profile.sslMode === "required"
                ? "必需（Required）"
                : "优先（Preferred）"}
          </dd>
          <dt>密码</dt>
          <dd>{profile.password ? "••••••••" : "未保存"}</dd>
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
                新建查询
              </button>
              <button className="secondary-button" onClick={onDisconnect}>
                断开连接
              </button>
            </>
          ) : (
            <button className="primary" disabled={tree.connecting} onClick={onConnect}>
              {tree.connecting ? "连接中…" : "连接"}
            </button>
          )}
          <button className="secondary-button" onClick={onEdit}>
            编辑连接
          </button>
          <button className="secondary-button" onClick={onNewConnection}>
            新建连接
          </button>
        </div>
        <p className="conn-info-tip">
          {session
            ? "提示：点击左侧数据库或表可直接浏览数据，双击连接名也可进入查询窗口。"
            : "提示：双击左侧连接可直接连接并打开查询窗口。"}
        </p>
      </div>
    </main>
  );
}
