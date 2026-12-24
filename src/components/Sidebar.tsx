import { useEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import type { ConnectionProfile, DbError, SessionInfo, TableInfo } from "../types";

const SYSTEM_DBS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);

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
  width?: number;
  profiles: ConnectionProfile[];
  trees: Record<string, ConnectionTreeState>;
  activeTable: { connectionId: string; database: string; table: string } | null;
  activeDatabase: { connectionId: string; database: string } | null;
  onNewConnection: () => void;
  onSelectConnection: (profileId: string) => void;
  onOpenConnection: (profile: ConnectionProfile) => void;
  onToggleConnection: (profile: ConnectionProfile) => void;
  onDisconnect: (profileId: string) => void;
  onEdit: (profile: ConnectionProfile) => void;
  onDelete: (profileId: string) => void;
  onSelectDatabase: (profile: ConnectionProfile, database: string) => void;
  onOpenDatabase: (profile: ConnectionProfile, database: string) => void;
  onToggleDatabase: (profile: ConnectionProfile, database: string) => void;
  onRefreshTables: (profile: ConnectionProfile, database: string) => void;
  onOpenTable: (profileId: string, database: string, table: string, tab?: "data" | "structure") => void;
  onQueryTable: (profileId: string, database: string, table: string) => void;
  onNewDatabaseQuery: (profileId: string, database: string) => void;
  onRunSqlFile: (profileId: string, database: string) => void;
  onDumpSql: (profileId: string, database: string, table?: string) => void;
  onCreateDatabase: (profileId: string) => void;
  onEditDatabase: (profileId: string, database: string) => void;
  onDropDatabase: (profileId: string, database: string) => void;
  onRenameTable: (profileId: string, database: string, table: string, isView: boolean) => void;
  onDuplicateTable: (profileId: string, database: string, table: string) => void;
  onEmptyTable: (profileId: string, database: string, table: string) => void;
  onTruncateTable: (profileId: string, database: string, table: string) => void;
  onDropTable: (profileId: string, database: string, table: string, isView: boolean) => void;
}

type MenuState =
  | { kind: "connection"; x: number; y: number; profile: ConnectionProfile }
  | { kind: "database"; x: number; y: number; profile: ConnectionProfile; database: string }
  | {
      kind: "table";
      x: number;
      y: number;
      profile: ConnectionProfile;
      database: string;
      table: string;
      isView: boolean;
    };

function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function Arrow({ expanded, onClick }: { expanded: boolean; onClick?: (event: MouseEvent) => void }) {
  return (
    <span className={`tree-arrow${expanded ? " expanded" : ""}`} onClick={onClick}>
      ▸
    </span>
  );
}

function DbIcon({ connected = false, expanded = false }: { connected?: boolean; expanded?: boolean }) {
  return (
    <svg
      className={`tree-icon db-icon${connected ? " connected" : ""}${expanded ? " expanded" : ""}`}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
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
  width,
  profiles,
  trees,
  activeTable,
  activeDatabase,
  onNewConnection,
  onSelectConnection,
  onOpenConnection,
  onToggleConnection,
  onDisconnect,
  onEdit,
  onDelete,
  onSelectDatabase,
  onOpenDatabase,
  onToggleDatabase,
  onRefreshTables,
  onOpenTable,
  onQueryTable,
  onNewDatabaseQuery,
  onRunSqlFile,
  onDumpSql,
  onCreateDatabase,
  onEditDatabase,
  onDropDatabase,
  onRenameTable,
  onDuplicateTable,
  onEmptyTable,
  onTruncateTable,
  onDropTable,
}: Props) {
  const [filter, setFilter] = useState("");
  const [filterVisible, setFilterVisible] = useState(false);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const navActiveRef = useRef(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [selectedTableRow, setSelectedTableRow] = useState<string | null>(null);

  const treesRef = useRef(trees);
  treesRef.current = trees;
  const refreshTablesRef = useRef(onRefreshTables);
  refreshTablesRef.current = onRefreshTables;

  const keyword = filter.trim().toLowerCase();

  useEffect(() => {
    if (!keyword) return;
    for (const profile of profiles) {
      const tree = treesRef.current[profile.id];
      if (!tree?.session) continue;
      for (const database of tree.session.databases) {
        if (SYSTEM_DBS.has(database) && !database.toLowerCase().includes(keyword)) continue;
        if (!tree.tablesByDatabase[database]) {
          refreshTablesRef.current(profile, database);
        }
      }
    }
  }, [keyword, profiles]);

  useEffect(() => {
    const onMouseDown = (event: globalThis.MouseEvent) => {
      navActiveRef.current = sidebarRef.current?.contains(event.target as Node) ?? false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!navActiveRef.current) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (event.key.length !== 1) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      flushSync(() => setFilterVisible(true));
      const input = filterInputRef.current;
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  function clearOrHideFilter() {
    if (filter) {
      setFilter("");
      filterInputRef.current?.focus();
    } else {
      setFilterVisible(false);
    }
  }

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      } else if (
        ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(event.key)
      ) {
        event.preventDefault();
      }
    };
    const preventWheel = (event: WheelEvent) => event.preventDefault();
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", preventWheel, { passive: false });
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", preventWheel);
    };
  }, [menu]);

  function openContextMenu(event: MouseEvent, profile: ConnectionProfile) {
    event.preventDefault();
    setMenu({ kind: "connection", x: event.clientX, y: event.clientY, profile });
  }

  function openDbMenu(event: MouseEvent, profile: ConnectionProfile, database: string) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ kind: "database", x: event.clientX, y: event.clientY, profile, database });
  }

  function openTableMenu(
    event: MouseEvent,
    profile: ConnectionProfile,
    database: string,
    table: string,
    isView: boolean,
  ) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ kind: "table", x: event.clientX, y: event.clientY, profile, database, table, isView });
  }

  function dbMatchesOrPending(tree: ConnectionTreeState, database: string): boolean {
    const dbNameMatches = database.toLowerCase().includes(keyword);
    if (dbNameMatches) return true;
    if (SYSTEM_DBS.has(database)) return false;
    const tables = tree.tablesByDatabase[database];
    if (!tables || tables.status === "loading") return true;
    return tables.data.some((table) => table.name.toLowerCase().includes(keyword));
  }

  const visibleProfiles = profiles.filter((profile) => {
    if (!keyword) return true;
    const tree = trees[profile.id] ?? emptyTreeState();
    if (`${profile.name} ${profile.host}`.toLowerCase().includes(keyword)) return true;
    return tree.session?.databases.some((database) => dbMatchesOrPending(tree, database)) ?? false;
  });

  const menuTree = menu ? trees[menu.profile.id] ?? emptyTreeState() : null;

  return (
    <aside className="sidebar" ref={sidebarRef} style={width !== undefined ? { width } : undefined}>
      <div className="sidebar-toolbar">
        <span>连接</span>
        <div className="sidebar-toolbar-actions">
          <button
            type="button"
            className={`sidebar-icon-btn${filterVisible || filter ? " active" : ""}`}
            title="过滤连接 / 库 / 表（也可直接在左侧打字）"
            aria-label="过滤"
            onClick={() => {
              if (filterVisible && !filter) {
                setFilterVisible(false);
              } else {
                flushSync(() => setFilterVisible(true));
                filterInputRef.current?.focus();
              }
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5L14 14" strokeLinecap="round" />
            </svg>
          </button>
          <button className="small-action" onClick={onNewConnection} title="新建 MySQL 连接">
            + 新建
          </button>
        </div>
      </div>

      <div className="connection-tree">
        {visibleProfiles.map((profile) => {
          const tree = trees[profile.id] ?? emptyTreeState();
          const session = tree.session;
          const connMenuActive = menu?.kind === "connection" && menu.profile.id === profile.id;
          const selfMatches =
            keyword.length > 0 && `${profile.name} ${profile.host}`.toLowerCase().includes(keyword);
          const databases = (session?.databases ?? []).filter(
            (database) => !keyword || selfMatches || dbMatchesOrPending(tree, database),
          );

          return (
            <div className="conn-node" key={profile.id}>
              <div
                className={`tree-row conn-row${connMenuActive ? " context-active" : ""}`}
                title={`${profile.name} (${profile.user}@${profile.host}:${profile.port})`}
                onClick={() => onSelectConnection(profile.id)}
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
                      const dbExpanded = keyword ? true : Boolean(tree.expandedDatabases[database]);
                      const tables = tree.tablesByDatabase[database];
                      const filteredTables = (tables?.data ?? []).filter(
                        (table) => !keyword || selfMatches || table.name.toLowerCase().includes(keyword),
                      );
                      const dbMenuActive =
                        menu?.kind === "database" &&
                        menu.profile.id === profile.id &&
                        menu.database === database;
                      const dbSelected =
                        activeDatabase?.connectionId === profile.id &&
                        activeDatabase.database === database;
                      return (
                        <div key={database}>
                          <div
                            className={`tree-row db-row${dbSelected ? " selected" : ""}${dbMenuActive ? " context-active" : ""}`}
                            title={database}
                            onClick={() => onSelectDatabase(profile, database)}
                            onDoubleClick={() => onOpenDatabase(profile, database)}
                            onContextMenu={(e) => openDbMenu(e, profile, database)}
                          >
                            <Arrow
                              expanded={dbExpanded}
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleDatabase(profile, database);
                              }}
                            />
                            <DbIcon expanded={dbExpanded} />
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
                                filteredTables.map((table) => {
                                  const tableKey = `${profile.id}\u{1}${database}\u{1}${table.name}`;
                                  const tableActive = selectedTableRow
                                    ? selectedTableRow === tableKey
                                    : Boolean(
                                        activeTable?.connectionId === profile.id &&
                                          activeTable.database === database &&
                                          activeTable.table === table.name,
                                      );
                                  return (
                                    <button
                                      key={table.name}
                                      className={`tree-row table-row${tableActive ? " selected" : ""}${
                                        menu?.kind === "table" &&
                                        menu.profile.id === profile.id &&
                                        menu.database === database &&
                                        menu.table === table.name
                                          ? " context-active"
                                          : ""
                                      }`}
                                      title={table.comment || table.name}
                                      onClick={() => setSelectedTableRow(tableKey)}
                                      onDoubleClick={() => onOpenTable(profile.id, database, table.name)}
                                      onContextMenu={(e) => {
                                        setSelectedTableRow(tableKey);
                                        openTableMenu(
                                          e,
                                          profile,
                                          database,
                                          table.name,
                                          table.kind === "VIEW",
                                        );
                                      }}
                                    >
                                      <TableIcon view={table.kind === "VIEW"} />
                                      <span className="node-text">{table.name}</span>
                                    </button>
                                  );
                                })}
                              {tables?.status === "done" && filteredTables.length === 0 && (
                                <div className="tree-message">
                                  {keyword ? "（无匹配表）" : "（空数据库）"}
                                </div>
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

      {filterVisible && (
        <div className="sidebar-search">
          <div className="sidebar-search-box">
            <input
              ref={filterInputRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  clearOrHideFilter();
                }
              }}
              placeholder="过滤连接 / 库 / 表…"
            />
            <button
              type="button"
              className="sidebar-search-clear"
              title={filter ? "清空过滤" : "隐藏过滤框"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearOrHideFilter}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {menu && (
        <div
          className="context-menu-backdrop"
          onMouseDown={() => setMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(null);
          }}
        />
      )}

      {menu && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 220)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 360)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menu.kind === "connection" && menuTree && (
            <>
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
                <>
                  <button
                    onClick={() => {
                      onToggleConnection(menu.profile);
                      setMenu(null);
                    }}
                  >
                    {menuTree.expanded ? "收起连接" : "展开连接"}
                  </button>
                  <button
                    onClick={() => {
                      onCreateDatabase(menu.profile.id);
                      setMenu(null);
                    }}
                  >
                    新建数据库...
                  </button>
                </>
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
            </>
          )}

          {menu.kind === "database" && (
            <>
              {menuTree?.expandedDatabases[menu.database] ? (
                <button
                  onClick={() => {
                    onToggleDatabase(menu.profile, menu.database);
                    setMenu(null);
                  }}
                >
                  关闭数据库
                </button>
              ) : (
                <button
                  onClick={() => {
                    onOpenDatabase(menu.profile, menu.database);
                    setMenu(null);
                  }}
                >
                  打开数据库
                </button>
              )}
              <button
                onClick={() => {
                  onNewDatabaseQuery(menu.profile.id, menu.database);
                  setMenu(null);
                }}
              >
                新建查询（当前库）
              </button>
              <button
                onClick={() => {
                  if (!trees[menu.profile.id]?.expandedDatabases[menu.database]) {
                    onToggleDatabase(menu.profile, menu.database);
                  }
                  onRefreshTables(menu.profile, menu.database);
                  setMenu(null);
                }}
              >
                刷新表列表
              </button>
              <button
                onClick={() => {
                  onRunSqlFile(menu.profile.id, menu.database);
                  setMenu(null);
                }}
              >
                运行 SQL 文件...
              </button>
              <button
                onClick={() => {
                  onDumpSql(menu.profile.id, menu.database);
                  setMenu(null);
                }}
              >
                转储 SQL 文件...
              </button>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  copyText(menu.database);
                  setMenu(null);
                }}
              >
                复制库名
              </button>
              {!SYSTEM_DBS.has(menu.database) && (
                <>
                  <div className="menu-divider" />
                  <button
                    onClick={() => {
                      onEditDatabase(menu.profile.id, menu.database);
                      setMenu(null);
                    }}
                  >
                    编辑数据库...
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      onDropDatabase(menu.profile.id, menu.database);
                      setMenu(null);
                    }}
                  >
                    删除数据库...
                  </button>
                </>
              )}
            </>
          )}

          {menu.kind === "table" && (
            <>
              <button
                onClick={() => {
                  onQueryTable(menu.profile.id, menu.database, menu.table);
                  setMenu(null);
                }}
              >
                生成 SELECT 查询
              </button>
              <button
                onClick={() => {
                  onRefreshTables(menu.profile, menu.database);
                  setMenu(null);
                }}
              >
                刷新
              </button>
              <button
                onClick={() => {
                  onDumpSql(menu.profile.id, menu.database, menu.table);
                  setMenu(null);
                }}
              >
                转储 SQL 文件...
              </button>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  copyText(menu.table);
                  setMenu(null);
                }}
              >
                复制表名
              </button>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  onRenameTable(menu.profile.id, menu.database, menu.table, menu.isView);
                  setMenu(null);
                }}
              >
                重命名...
              </button>
              {!menu.isView && (
                <>
                  <button
                    onClick={() => {
                      onDuplicateTable(menu.profile.id, menu.database, menu.table);
                      setMenu(null);
                    }}
                  >
                    复制表...
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      onEmptyTable(menu.profile.id, menu.database, menu.table);
                      setMenu(null);
                    }}
                  >
                    清空表...
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      onTruncateTable(menu.profile.id, menu.database, menu.table);
                      setMenu(null);
                    }}
                  >
                    截断表...
                  </button>
                </>
              )}
              <button
                className="danger"
                onClick={() => {
                  onDropTable(menu.profile.id, menu.database, menu.table, menu.isView);
                  setMenu(null);
                }}
              >
                {menu.isView ? "删除视图..." : "删除表..."}
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
