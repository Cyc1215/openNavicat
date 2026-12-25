import { useEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { useI18n } from "../i18n";
import type { ConnectionProfile, DbError, DbType, SessionInfo, TableInfo } from "../types";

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
  onNewConnection: (dbType?: DbType) => void;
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

function DbIcon({
  connected = false,
  expanded = false,
  dbType,
}: {
  connected?: boolean;
  expanded?: boolean;
  dbType?: DbType;
}) {
  return (
    <svg
      className={`tree-icon db-icon${connected ? " connected" : ""}${expanded ? " expanded" : ""}${
        dbType === "mariadb" ? " mariadb" : ""
      }`}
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
  const { t } = useI18n();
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
        <span>{t("sidebar.title")}</span>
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
                title={`${profile.name} [${profile.dbType === "mariadb" ? "MariaDB" : "MySQL"}] (${profile.user}@${profile.host}:${profile.port})`}
                onClick={() => onSelectConnection(profile.id)}
                onDoubleClick={() => onOpenConnection(profile)}
                onContextMenu={(e) => openContextMenu(e, profile)}
              >
                <button
                  className="arrow-button"
                  aria-label={tree.expanded ? t("sidebar.collapseConn") : t("sidebar.expandConn")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleConnection(profile);
                  }}
                >
                  <Arrow expanded={tree.expanded} />
                </button>
                <DbIcon connected={Boolean(session)} dbType={session?.serverKind ?? profile.dbType} />
                <span className={`conn-label${session ? " online" : ""}`}>{profile.name}</span>
                {tree.connecting ? (
                  <span className="tree-hint">{t("common.connecting")}</span>
                ) : (
                  session && <span className="online-dot" title={t("sidebar.connected")} />
                )}
              </div>

              {tree.expanded && (
                <div className="conn-children">
                  {!session && !tree.connecting && (
                    <div className="tree-message">
                      {t("sidebar.offlineHint")}
                      <button className="inline-link" onClick={() => onOpenConnection(profile)}>
                        {t("sidebar.connectNow")}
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
                                title={t("sidebar.refreshTablesTitle", { database })}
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
                                <div className="tree-message">{t("sidebar.loadingTables")}</div>
                              )}
                              {tables?.status === "error" && (
                                <div className="tree-error">
                                  {tables.message}
                                  <button
                                    className="inline-link"
                                    onClick={() => onRefreshTables(profile, database)}
                                  >
                                    {t("common.retry")}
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
                                  {keyword ? t("sidebar.noMatchingTables") : t("sidebar.emptyDb")}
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
            <p>{t("sidebar.noSavedConnections")}</p>
            <div className="sidebar-empty-actions">
              <button className="primary" onClick={() => onNewConnection("mysql")}>
                {t("sidebar.newMysqlConn")}
              </button>
              <button className="secondary-button" onClick={() => onNewConnection("mariadb")}>
                {t("sidebar.newMariadbConn")}
              </button>
            </div>
          </div>
        )}
        {profiles.length > 0 && visibleProfiles.length === 0 && (
          <div className="tree-message">{t("sidebar.noMatchingConnections")}</div>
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
              placeholder={t("sidebar.filterPlaceholder")}
            />
            <button
              type="button"
              className="sidebar-search-clear"
              title={filter ? t("sidebar.clearFilter") : t("sidebar.hideFilter")}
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
                {menuTree.session ? t("sidebar.menu.disconnect") : t("sidebar.menu.openConn")}
              </button>
              {menuTree.session && (
                <>
                  <button
                    onClick={() => {
                      onToggleConnection(menu.profile);
                      setMenu(null);
                    }}
                  >
                    {menuTree.expanded ? t("sidebar.menu.collapse") : t("sidebar.menu.expand")}
                  </button>
                  <button
                    onClick={() => {
                      onCreateDatabase(menu.profile.id);
                      setMenu(null);
                    }}
                  >
                    {t("sidebar.menu.newDb")}
                  </button>
                </>
              )}
              <button
                onClick={() => {
                  onEdit(menu.profile);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.editConn")}
              </button>
              <div className="menu-divider" />
              <button
                className="danger"
                onClick={() => {
                  onDelete(menu.profile.id);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.deleteConn")}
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
                  {t("sidebar.menu.closeDb")}
                </button>
              ) : (
                <button
                  onClick={() => {
                    onOpenDatabase(menu.profile, menu.database);
                    setMenu(null);
                  }}
                >
                  {t("sidebar.menu.openDb")}
                </button>
              )}
              <button
                onClick={() => {
                  onNewDatabaseQuery(menu.profile.id, menu.database);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.newDbQuery")}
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
                {t("sidebar.menu.refreshTables")}
              </button>
              <button
                onClick={() => {
                  onRunSqlFile(menu.profile.id, menu.database);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.runSqlFile")}
              </button>
              <button
                onClick={() => {
                  onDumpSql(menu.profile.id, menu.database);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.dumpSql")}
              </button>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  copyText(menu.database);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.copyDbName")}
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
                    {t("sidebar.menu.editDb")}
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      onDropDatabase(menu.profile.id, menu.database);
                      setMenu(null);
                    }}
                  >
                    {t("sidebar.menu.dropDb")}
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
                {t("sidebar.menu.selectQuery")}
              </button>
              <button
                onClick={() => {
                  onRefreshTables(menu.profile, menu.database);
                  setMenu(null);
                }}
              >
                {t("common.refresh")}
              </button>
              <button
                onClick={() => {
                  onDumpSql(menu.profile.id, menu.database, menu.table);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.dumpSql")}
              </button>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  copyText(menu.table);
                  setMenu(null);
                }}
              >
                {t("sidebar.menu.copyTableName")}
              </button>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  onRenameTable(menu.profile.id, menu.database, menu.table, menu.isView);
                  setMenu(null);
                }}
              >
                {t("common.renameEllipsis")}
              </button>
              {!menu.isView && (
                <>
                  <button
                    onClick={() => {
                      onDuplicateTable(menu.profile.id, menu.database, menu.table);
                      setMenu(null);
                    }}
                  >
                    {t("common.duplicateEllipsis")}
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      onEmptyTable(menu.profile.id, menu.database, menu.table);
                      setMenu(null);
                    }}
                  >
                    {t("common.emptyEllipsis")}
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      onTruncateTable(menu.profile.id, menu.database, menu.table);
                      setMenu(null);
                    }}
                  >
                    {t("common.truncateEllipsis")}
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
                {menu.isView ? t("sidebar.menu.dropView") : t("sidebar.menu.dropTable")}
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
