import { useEffect, useState, type MouseEvent } from "react";
import type { ConnectionProfile, DbError, SessionInfo, TableInfo } from "../types";

export interface TablesState {
  status: "loading" | "done" | "error";
  data: TableInfo[];
  message?: string;
}

export interface ConnectionTreeState {
  session: SessionInfo | null;
  expanded: boolean;
  connecting: boolean;
  error: DbError | null;
  expandedDatabases: Record<string, boolean>;
  tablesByDatabase: Record<string, TablesState>;
}

export function emptyTreeState(): ConnectionTreeState {
  return {
    session: null,
    expanded: false,
    connecting: false,
    error: null,
    expandedDatabases: {},
    tablesByDatabase: {},
  };
}

interface Props {
  profiles: ConnectionProfile[];
  trees: Record<string, ConnectionTreeState>;
  activeConnectionId: string | null;
  selectedDatabases: Record<string, string>;
  activeTable: { connectionId: string; database: string; table: string } | null;
  onNewConnection: () => void;
  onSelectConnection: (profileId: string) => void;
  onOpenConnection: (profile: ConnectionProfile) => void;
  onToggleConnection: (profile: ConnectionProfile) => void;
  onDisconnect: (profileId: string) => void;
  onEdit: (profile: ConnectionProfile) => void;
  onDelete: (profileId: string) => void;
  onToggleDatabase: (profile: ConnectionProfile, database: string) => void;
  onRefreshTables: (profile: ConnectionProfile, database: string) => void;
  onOpenTable: (profileId: string, database: string, table: string) => void;
}

function Arrow({ expanded }: { expanded: boolean }) {
  return <span className={`tree-arrow${expanded ? " expanded" : ""}`}>▸</span>;
}

function DbIcon({ connected = false }: { connected?: boolean }) {
  return (
    <svg className={`tree-icon db-icon${connected ? " connected" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
      <ellipse cx="8" cy="4" rx="5" ry="2" />
      <path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4" />
      <path d="M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" />
    </svg>
  );
}

function TableIcon({ view }: { view: boolean }) {
  return (
    <svg className={`tree-icon table-icon${view ? " view" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
      <path d="M2.5 6h11M6 6v7.5" />
    </svg>
  );
}

export default function Sidebar({
  profiles,
  trees,
  activeConnectionId,
  selectedDatabases,
  activeTable,
  onNewConnection,
  onSelectConnection,
  onOpenConnection,
  onToggleConnection,
  onDisconnect,
  onEdit,
  onDelete,
  onToggleDatabase,
  onRefreshTables,
  onOpenTable,
}: Props) {
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; profile: ConnectionProfile } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  function openContextMenu(event: MouseEvent, profile: ConnectionProfile) {
    event.preventDefault();
    setSelectedId(profile.id);
    setMenu({ x: event.clientX, y: event.clientY, profile });
  }

  const keyword = filter.trim().toLowerCase();
  const visibleProfiles = profiles.filter((profile) => {
    if (!keyword) return true;
    const tree = trees[profile.id] ?? emptyTreeState();
    if (`${profile.name} ${profile.host}`.toLowerCase().includes(keyword)) return true;
    return tree.session?.databases.some((database) => database.toLowerCase().includes(keyword));
  });

  const connectedCount = Object.values(trees).filter((tree) => tree.session).length;
  const menuTree = menu ? trees[menu.profile.id] ?? emptyTreeState() : null;

  return (
    <aside className="sidebar">
      <div className="sidebar-toolbar">
        <span>连接</span>
        <button className="small-action" onClick={onNewConnection} title="新建 MySQL 连接">
          + 新建
        </button>
      </div>

      <div className="connection-tree">
        {visibleProfiles.map((profile) => {
          const tree = trees[profile.id] ?? emptyTreeState();
          const session = tree.session;
          const isActive = profile.id === activeConnectionId;
          const highlighted = selectedId === profile.id || isActive;
          const selfMatches =
            keyword.length > 0 && `${profile.name} ${profile.host}`.toLowerCase().includes(keyword);
          const databases = (session?.databases ?? []).filter(
            (database) => !keyword || selfMatches || database.toLowerCase().includes(keyword),
          );

          return (
            <div className="conn-node" key={profile.id}>
              <div
                className={`tree-row conn-row${highlighted ? " selected" : ""}`}
                title={`${profile.name} (${profile.user}@${profile.host}:${profile.port})`}
                onClick={() => {
                  setSelectedId(profile.id);
                  onSelectConnection(profile.id);
                }}
                onDoubleClick={() => onOpenConnection(profile)}
                onContextMenu={(e) => openContextMenu(e, profile)}
              >
                <button
                  className="arrow-button"
                  aria-label={tree.expanded ? "收起连接" : "展开连接"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleConnection(profile);
                  }}
                >
                  <Arrow expanded={tree.expanded} />
                </button>
                <DbIcon connected={Boolean(session)} />
                <span className={`conn-label${session ? " online" : ""}`}>{profile.name}</span>
                {tree.connecting ? (
                  <span className="tree-hint">连接中…</span>
                ) : (
                  session && <span className="online-dot" title="已连接" />
                )}
              </div>

              {tree.expanded && (
                <div className="conn-children">
                  {!session && !tree.connecting && (
                    <div className="tree-message">
                      未连接（双击连接）
                      <button className="inline-link" onClick={() => onOpenConnection(profile)}>
                        立即连接
                      </button>
                    </div>
                  )}
                  {tree.error && <div className="tree-error">{tree.error.message}</div>}
                  {session &&
                    databases.map((database) => {
                      const dbExpanded = Boolean(tree.expandedDatabases[database]);
                      const tables = tree.tablesByDatabase[database];
                      const dbSelected = isActive && selectedDatabases[profile.id] === database;
                      return (
                        <div key={database}>
                          <div
                            className={`tree-row db-row${dbSelected ? " selected" : ""}`}
                            onClick={() => onToggleDatabase(profile, database)}
                          >
                            <Arrow expanded={dbExpanded} />
                            <DbIcon />
                            <span className="node-text">{database}</span>
                            {dbExpanded && (
                              <button
                                className="row-refresh"
                                title={`刷新 ${database} 的表`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRefreshTables(profile, database);
                                }}
                              >
                                ⟳
                              </button>
                            )}
                          </div>
                          {dbExpanded && (
                            <div className="db-tables">
                              {(!tables || tables.status === "loading") && (
                                <div className="tree-message">加载表中…</div>
                              )}
                              {tables?.status === "error" && (
                                <div className="tree-error">
                                  {tables.message}
                                  <button
                                    className="inline-link"
                                    onClick={() => onRefreshTables(profile, database)}
                                  >
                                    重试
                                  </button>
                                </div>
                              )}
                              {tables?.status === "done" &&
                                tables.data
                                  .filter(
                                    (table) =>
                                      !keyword || selfMatches || table.name.toLowerCase().includes(keyword),
                                  )
                                  .map((table) => {
                                    const tableActive =
                                      activeTable?.connectionId === profile.id &&
                                      activeTable.database === database &&
                                      activeTable.table === table.name;
                                    return (
                                      <button
                                        key={table.name}
                                        className={`tree-row table-row${tableActive ? " selected" : ""}`}
                                        title={table.comment || table.name}
                                        onClick={() => onOpenTable(profile.id, database, table.name)}
                                      >
                                        <TableIcon view={table.kind === "VIEW"} />
                                        <span className="node-text">{table.name}</span>
                                      </button>
                                    );
                                  })}
                              {tables?.status === "done" && tables.data.length === 0 && (
                                <div className="tree-message">（空数据库）</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          );
        })}

        {profiles.length === 0 && (
          <div className="sidebar-empty">
            <p>还没有保存的连接</p>
            <button className="primary" onClick={onNewConnection}>
              新建 MySQL 连接
            </button>
          </div>
        )}
        {profiles.length > 0 && visibleProfiles.length === 0 && (
          <div className="tree-message">没有匹配的连接</div>
        )}
      </div>

      <div className="sidebar-search">
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="过滤连接 / 库 / 表…" />
        <span className="sidebar-summary">{connectedCount} 已连接</span>
      </div>
      <div className="sidebar-tip">双击连接打开 · 右键更多操作</div>

      {menu && menuTree && (
        <div
          className="context-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              if (menuTree.session) onDisconnect(menu.profile.id);
              else onOpenConnection(menu.profile);
              setMenu(null);
            }}
          >
            {menuTree.session ? "断开连接" : "打开连接"}
          </button>
          {menuTree.session && (
            <button
              onClick={() => {
                onToggleConnection(menu.profile);
                setMenu(null);
              }}
            >
              {menuTree.expanded ? "收起连接" : "展开连接"}
            </button>
          )}
          <button
            onClick={() => {
              onEdit(menu.profile);
              setMenu(null);
            }}
          >
            编辑连接
          </button>
          <div className="menu-divider" />
          <button
            className="danger"
            onClick={() => {
              onDelete(menu.profile.id);
              setMenu(null);
            }}
          >
            删除连接
          </button>
        </div>
      )}
    </aside>
  );
}
