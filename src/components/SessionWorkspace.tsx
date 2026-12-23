import { useEffect, useRef, useState } from "react";
import { api, toDbError } from "../api";
import type {
  ColumnInfo,
  DbError,
  IndexInfo,
  QueryResult,
  SessionInfo,
  TableInfo,
  TablePage,
} from "../types";
import ColumnsTable from "./ColumnsTable";
import IndexTable from "./IndexTable";
import ResultGrid from "./ResultGrid";
import SqlEditor from "./SqlEditor";

type TableTab = "data" | "structure" | "index";

type TabItem =
  | { id: number; kind: "sql"; title: string; initialSql: string }
  | {
      id: number;
      kind: "table";
      title: string;
      database: string;
      table: string;
      initialTableTab: TableTab;
      tableTabRequest: { tab: TableTab; nonce: number } | null;
    };

export type ViewRequest =
  | { kind: "sql"; nonce: number; sql?: string }
  | { kind: "objects"; database: string; nonce: number }
  | { kind: "table"; database: string; table: string; tab?: TableTab; nonce: number };

const OBJECTS_TAB_ID = "objects";

type Load<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; data: T }
  | { status: "error"; error: DbError };

const IDLE: Load<never> = { status: "idle" };
const PAGE_SIZE = 100;

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

export function templateSql(database: string, table: string): string {
  return `SELECT *\nFROM ${quoteIdent(database)}.${quoteIdent(table)}\nLIMIT 100;`;
}

function formatTotal(total: number | string): string {
  return typeof total === "string" ? total : total.toLocaleString("zh-CN");
}

function pageCount(total: number | string): number {
  return Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
}

function describeResult(result: QueryResult | TablePage): string {
  if ("totalRows" in result) {
    return `耗时 ${result.elapsedMs} ms · 共 ${formatTotal(result.totalRows)} 行`;
  }
  const parts = [`耗时 ${result.elapsedMs} ms`];
  if (result.rowsAffected !== null) {
    parts.push(`影响 ${result.rowsAffected.toLocaleString("zh-CN")} 行`);
    if (result.lastInsertId) parts.push(`自增 ID ${result.lastInsertId}`);
  } else {
    parts.push(`${result.rows.length.toLocaleString("zh-CN")} 行`);
    if (result.truncated) parts.push("结果已截断，只显示前 1000 行");
  }
  return parts.join(" · ");
}

function Status<T>({ load, describe }: { load: Load<T>; describe: (data: T) => string }) {
  switch (load.status) {
    case "idle":
      return <div className="status-line">就绪</div>;
    case "loading":
      return <div className="status-line">加载中…</div>;
    case "error":
      return (
        <div className="error-box">
          {load.error.code && <span className="error-code">[{load.error.code}]</span>}
          {load.error.message}
        </div>
      );
    case "done":
      return <div className="status-line">{describe(load.data)}</div>;
  }
}

interface Props {
  profileId: string;
  session: SessionInfo;
  selectedDatabase: string;
  databases: string[];
  viewRequest: ViewRequest | null;
  refreshToken: number;
  onSelectedDatabaseChange: (database: string) => void;
  onActiveTableChange: (profileId: string, table: { database: string; table: string } | null) => void;
  onRefreshTables: () => void;
}

export default function SessionWorkspace({
  profileId,
  session,
  selectedDatabase,
  databases,
  viewRequest,
  refreshToken,
  onSelectedDatabaseChange,
  onActiveTableChange,
  onRefreshTables,
}: Props) {
  const nextIdRef = useRef(2);
  const querySeqRef = useRef(viewRequest?.kind === "sql" ? 1 : 0);

  function makeSqlTab(sqlText: string): TabItem {
    nextIdRef.current += 1;
    querySeqRef.current += 1;
    return {
      id: nextIdRef.current,
      kind: "sql",
      title: `查询 ${querySeqRef.current}`,
      initialSql: sqlText,
    };
  }

  function makeTableTab(database: string, table: string, subTab?: TableTab): TabItem {
    nextIdRef.current += 1;
    return {
      id: nextIdRef.current,
      kind: "table",
      title: `${database}.${table}`,
      database,
      table,
      initialTableTab: subTab ?? "data",
      tableTabRequest: null,
    };
  }

  const [{ tabs, activeTabId }, setTabState] = useState<{
    tabs: TabItem[];
    activeTabId: number | typeof OBJECTS_TAB_ID | null;
  }>(() => {
    const first: TabItem =
      viewRequest?.kind === "table"
        ? {
            id: 1,
            kind: "table",
            title: `${viewRequest.database}.${viewRequest.table}`,
            database: viewRequest.database,
            table: viewRequest.table,
            initialTableTab: viewRequest.tab ?? "data",
            tableTabRequest: null,
          }
        : {
            id: 1,
            kind: "sql",
            title: "查询 1",
            initialSql: viewRequest?.kind === "sql" ? (viewRequest.sql ?? "") : "",
          };
    return {
      tabs: [first],
      activeTabId: viewRequest?.kind === "objects" ? OBJECTS_TAB_ID : first.id,
    };
  });

  const lastRequestNonce = useRef(viewRequest?.nonce ?? 0);
  const [localRefresh, setLocalRefresh] = useState(0);
  const refreshSignal = `${refreshToken}:${localRefresh}`;

  useEffect(() => {
    if (!viewRequest || viewRequest.nonce === lastRequestNonce.current) return;
    lastRequestNonce.current = viewRequest.nonce;

    if (viewRequest.kind === "sql") {
      const created = makeSqlTab(viewRequest.sql ?? "");
      setTabState((prev) => ({ tabs: [...prev.tabs, created], activeTabId: created.id }));
      return;
    }

    if (viewRequest.kind === "objects") {
      setTabState((prev) => ({ ...prev, activeTabId: OBJECTS_TAB_ID }));
      return;
    }

    const candidate = makeTableTab(viewRequest.database, viewRequest.table, viewRequest.tab);
    setTabState((prev) => {
      const existing = prev.tabs.find(
        (tab) =>
          tab.kind === "table" && tab.database === viewRequest.database && tab.table === viewRequest.table,
      );
      if (existing && existing.kind === "table") {
        const requestNonce = viewRequest.nonce;
        const subTab = viewRequest.tab;
        return {
          tabs: prev.tabs.map((tab) =>
            tab.id === existing.id && tab.kind === "table"
              ? {
                  ...tab,
                  tableTabRequest: subTab
                    ? { tab: subTab, nonce: requestNonce }
                    : tab.tableTabRequest,
                }
              : tab,
          ),
          activeTabId: existing.id,
        };
      }
      return { tabs: [...prev.tabs, candidate], activeTabId: candidate.id };
    });
  }, [viewRequest]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const objectsActive = activeTabId === OBJECTS_TAB_ID;

  useEffect(() => {
    onActiveTableChange(
      profileId,
      !objectsActive && activeTab?.kind === "table"
        ? { database: activeTab.database, table: activeTab.table }
        : null,
    );
  }, [activeTab, objectsActive, profileId, onActiveTableChange]);

  function addEmptySqlTab() {
    const created = makeSqlTab("");
    setTabState((prev) => ({ tabs: [...prev.tabs, created], activeTabId: created.id }));
  }

  function openTableFromObjects(database: string, table: string) {
    setTabState((prev) => {
      const existing = prev.tabs.find(
        (tab) => tab.kind === "table" && tab.database === database && tab.table === table,
      );
      if (existing) return { ...prev, activeTabId: existing.id };
      const created = makeTableTab(database, table);
      return { tabs: [...prev.tabs, created], activeTabId: created.id };
    });
  }

  function closeTab(tabId: number) {
    setTabState((prev) => {
      const closingIndex = prev.tabs.findIndex((tab) => tab.id === tabId);
      const remaining = prev.tabs.filter((tab) => tab.id !== tabId);
      if (remaining.length === 0) return { tabs: [], activeTabId: OBJECTS_TAB_ID };
      if (prev.activeTabId !== tabId) return { ...prev, tabs: remaining };
      const nextActive = remaining[Math.min(Math.max(closingIndex, 0), remaining.length - 1)];
      return { tabs: remaining, activeTabId: nextActive.id };
    });
  }

  return (
    <main className="content">
      <div className="tab-bar">
        <div className="tabs-scroll">
          <div
            className={`tab tab-objects${objectsActive ? " active" : ""}`}
            onClick={() => setTabState((prev) => ({ ...prev, activeTabId: OBJECTS_TAB_ID }))}
          >
            <svg className="objects-tab-icon" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
              <path d="M2.5 6h11M6 6v7.5" />
            </svg>
            <span>对象</span>
          </div>
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`tab${tab.id === activeTab?.id ? " active" : ""}`}
              title={tab.kind === "table" ? `${tab.database}.${tab.table}` : tab.title}
              onClick={() => setTabState((prev) => ({ ...prev, activeTabId: tab.id }))}
            >
              {tab.kind === "sql" && <span className="tab-query-icon">ƒ</span>}
              <span>{tab.title}</span>
              <button
                className="tab-close"
                aria-label="关闭标签"
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab(tab.id);
                }}
              >
                ×
              </button>
            </div>
          ))}
          <button
            className="tab-add"
            title="新建查询标签页"
            aria-label="新建查询标签页"
            onClick={addEmptySqlTab}
          >
            +
          </button>
        </div>
        <label className="database-picker">
          <span>当前库</span>
          <select
            value={selectedDatabase}
            onChange={(e) => onSelectedDatabaseChange(e.target.value)}
          >
            {databases.map((database) => (
              <option key={database} value={database}>
                {database}
              </option>
            ))}
          </select>
        </label>
        <button
          className="ghost refresh"
          onClick={() => {
            onRefreshTables();
            setLocalRefresh((value) => value + 1);
          }}
        >
          刷新
        </button>
      </div>

      {!activeTab && !objectsActive && (
        <div className="tabs-empty">
          <p className="muted">所有标签页已关闭</p>
          <button className="primary" onClick={addEmptySqlTab}>
            + 新建查询
          </button>
        </div>
      )}

      <div
        style={{
          display: objectsActive ? "flex" : "none",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
          minWidth: 0,
        }}
      >
        <ObjectsPane
          sessionId={session.sessionId}
          database={selectedDatabase}
          refreshSignal={refreshSignal}
          onOpenTable={openTableFromObjects}
        />
      </div>

      {tabs.map((tab) => {
        const visible = !objectsActive && tab.id === activeTab?.id;
        return (
          <div
            key={tab.id}
            style={{
              display: visible ? "flex" : "none",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              minWidth: 0,
            }}
          >
            {tab.kind === "sql" ? (
              <SqlTabPane sessionId={session.sessionId} initialSql={tab.initialSql} />
            ) : (
              <TableTabPane
                sessionId={session.sessionId}
                database={tab.database}
                table={tab.table}
                initialTableTab={tab.initialTableTab}
                tableTabRequest={tab.tableTabRequest}
                refreshSignal={refreshSignal}
              />
            )}
          </div>
        );
      })}
    </main>
  );
}

function SqlTabPane({ sessionId, initialSql }: { sessionId: string; initialSql: string }) {
  const [sql, setSql] = useState(initialSql);
  const [sqlLoad, setSqlLoad] = useState<Load<QueryResult>>(IDLE);
  const dataRequest = useRef(0);

  async function runSql() {
    if (!sql.trim()) return;
    const request = ++dataRequest.current;
    setSqlLoad({ status: "loading" });
    try {
      const result = await api.runSql(sessionId, sql);
      if (request === dataRequest.current) setSqlLoad({ status: "done", data: result });
    } catch (error) {
      if (request === dataRequest.current) {
        setSqlLoad({ status: "error", error: toDbError(error) });
      }
    }
  }

  return (
    <section className="pane">
      <SqlEditor
        value={sql}
        running={sqlLoad.status === "loading"}
        onChange={setSql}
        onRun={runSql}
      />
      <Status load={sqlLoad} describe={describeResult} />
      {sqlLoad.status === "done" && (
        <ResultGrid columns={sqlLoad.data.columns} rows={sqlLoad.data.rows} />
      )}
    </section>
  );
}

function TableTabPane({
  sessionId,
  database,
  table,
  initialTableTab,
  tableTabRequest,
  refreshSignal,
}: {
  sessionId: string;
  database: string;
  table: string;
  initialTableTab: TableTab;
  tableTabRequest: { tab: TableTab; nonce: number } | null;
  refreshSignal: string;
}) {
  const [tableTab, setTableTab] = useState<TableTab>(initialTableTab);
  const [page, setPage] = useState(0);
  const [dataLoad, setDataLoad] = useState<Load<TablePage>>(IDLE);
  const [structureLoad, setStructureLoad] = useState<Load<ColumnInfo[]>>(IDLE);
  const [indexLoad, setIndexLoad] = useState<Load<IndexInfo[]>>(IDLE);
  const [dataVersion, setDataVersion] = useState(0);

  const lastRefreshSignal = useRef(refreshSignal);
  const dataRequest = useRef(0);
  const requestedNonce = tableTabRequest?.nonce;

  useEffect(() => {
    if (!tableTabRequest) return;
    setTableTab(tableTabRequest.tab);
    if (tableTabRequest.tab === "data") setPage(0);
  }, [requestedNonce, tableTabRequest]);

  useEffect(() => {
    if (refreshSignal === lastRefreshSignal.current) return;
    lastRefreshSignal.current = refreshSignal;
    setDataVersion((version) => version + 1);
  }, [refreshSignal]);

  useEffect(() => {
    const request = ++dataRequest.current;

    if (tableTab === "data") {
      setDataLoad({ status: "loading" });
      api
        .fetchTablePage(sessionId, database, table, page * PAGE_SIZE, PAGE_SIZE)
        .then((result) => {
          if (request === dataRequest.current) setDataLoad({ status: "done", data: result });
        })
        .catch((error: unknown) => {
          if (request === dataRequest.current) {
            setDataLoad({ status: "error", error: toDbError(error) });
          }
        });
      return;
    }

    if (tableTab === "structure") {
      setStructureLoad({ status: "loading" });
      api
        .listColumns(sessionId, database, table)
        .then((result) => {
          if (request === dataRequest.current) {
            setStructureLoad({ status: "done", data: result });
          }
        })
        .catch((error: unknown) => {
          if (request === dataRequest.current) {
            setStructureLoad({ status: "error", error: toDbError(error) });
          }
        });
      return;
    }

    setIndexLoad({ status: "loading" });
    api
      .listIndexes(sessionId, database, table)
      .then((result) => {
        if (request === dataRequest.current) {
          setIndexLoad({ status: "done", data: result });
        }
      })
      .catch((error: unknown) => {
        if (request === dataRequest.current) {
          setIndexLoad({ status: "error", error: toDbError(error) });
        }
      });
  }, [sessionId, database, table, tableTab, page, dataVersion]);

  const pages = dataLoad.status === "done" ? pageCount(dataLoad.data.totalRows) : 1;

  return (
    <section className="pane">
      <div className="pane-toolbar">
        <div className="sub-tabs">
          <button
            className={tableTab === "data" ? "active" : ""}
            onClick={() => setTableTab("data")}
          >
            数据
          </button>
          <button
            className={tableTab === "structure" ? "active" : ""}
            onClick={() => setTableTab("structure")}
          >
            结构
          </button>
          <button
            className={tableTab === "index" ? "active" : ""}
            onClick={() => setTableTab("index")}
          >
            索引
          </button>
        </div>
        {tableTab === "data" && dataLoad.status === "done" && (
          <div className="pager">
            <button disabled={page === 0} onClick={() => setPage(0)} aria-label="第一页">
              «
            </button>
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <span>
              第 {page + 1} / {pages} 页
            </span>
            <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
              下一页
            </button>
            <button
              disabled={page + 1 >= pages}
              onClick={() => setPage(pages - 1)}
              aria-label="最后一页"
            >
              »
            </button>
          </div>
        )}
      </div>
      {tableTab === "data" && (
        <>
          <Status load={dataLoad} describe={describeResult} />
          {dataLoad.status === "done" && (
            <ResultGrid
              columns={dataLoad.data.columns}
              rows={dataLoad.data.rows}
              offset={page * PAGE_SIZE}
            />
          )}
        </>
      )}
      {tableTab === "structure" && (
        <>
          <Status load={structureLoad} describe={(columns) => `${columns.length} 个列`} />
          {structureLoad.status === "done" && <ColumnsTable columns={structureLoad.data} />}
        </>
      )}
      {tableTab === "index" && (
        <>
          <Status load={indexLoad} describe={(indexes) => `${indexes.length} 个索引`} />
          {indexLoad.status === "done" && <IndexTable indexes={indexLoad.data} />}
        </>
      )}
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  for (const unit of units) {
    if (value < 1024 || unit === "TB") {
      return `${value >= 10 || unit === "KB" ? Math.round(value) : value.toFixed(1)} ${unit}`;
    }
    value /= 1024;
  }
  return `${bytes} B`;
}

function ObjectsPane({
  sessionId,
  database,
  refreshSignal,
  onOpenTable,
}: {
  sessionId: string;
  database: string;
  refreshSignal: string;
  onOpenTable: (database: string, table: string) => void;
}) {
  const [load, setLoad] = useState<Load<TableInfo[]>>(IDLE);
  const [keyword, setKeyword] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);

  useEffect(() => {
    setSelectedName(null);
  }, [database]);

  useEffect(() => {
    if (!database) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    api
      .listTables(sessionId, database)
      .then((data) => {
        if (!cancelled) setLoad({ status: "done", data });
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoad({ status: "error", error: toDbError(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, database, refreshSignal]);

  const all = load.status === "done" ? load.data : [];
  const kw = keyword.trim().toLowerCase();
  const filtered = kw
    ? all.filter(
        (table) =>
          table.name.toLowerCase().includes(kw) || (table.comment ?? "").toLowerCase().includes(kw),
      )
    : all;
  const selectedRow = filtered.find((table) => table.name === selectedName) ?? null;

  return (
    <section className="pane">
      <div className="pane-toolbar objects-toolbar">
        <div className="objects-actions">
          <button
            disabled={!selectedRow}
            onClick={() => selectedRow && onOpenTable(database, selectedRow.name)}
          >
            打开表
          </button>
          <span className="muted objects-db-label">{database || "未选择数据库"}</span>
        </div>
        <input
          className="objects-filter"
          placeholder="筛选表名或注释…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>
      <Status load={load} describe={(tables) => `${tables.length} 个对象`} />
      {load.status === "done" && (
        <div className="grid-scroll">
          <table className="grid objects-table">
            <colgroup>
              <col className="obj-col-name" />
              <col className="obj-col-rows" />
              <col className="obj-col-size" />
              <col className="obj-col-engine" />
              <col className="obj-col-time" />
              <col className="obj-col-comment" />
            </colgroup>
            <thead>
              <tr>
                <th>名</th>
                <th className="numeric">行</th>
                <th className="numeric">数据长度</th>
                <th>引擎</th>
                <th>修改日期</th>
                <th>注释</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((table) => (
                <tr
                  key={table.name}
                  className={table.name === selectedName ? "row-selected" : undefined}
                  onClick={() => setSelectedName(table.name)}
                  onDoubleClick={() => onOpenTable(database, table.name)}
                  title="双击打开表"
                >
                  <td>
                    <span className="objects-name-cell">
                      <svg
                        className={`tree-icon table-icon${table.kind === "VIEW" ? " view" : ""}`}
                        viewBox="0 0 16 16"
                        aria-hidden="true"
                      >
                        <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
                        <path d="M2.5 6h11M6 6v7.5" />
                      </svg>
                      <span className="objects-name-text" title={table.name}>
                        {table.name}
                      </span>
                    </span>
                  </td>
                  <td className="numeric">{table.tableRows ?? ""}</td>
                  <td className="numeric">{table.dataLength !== null ? formatBytes(table.dataLength) : ""}</td>
                  <td>{table.engine ?? ""}</td>
                  <td>{table.updateTime ?? ""}</td>
                  <td className="objects-comment" title={table.comment ?? ""}>
                    {table.comment ?? ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="empty-state">{kw ? "没有匹配的表" : "该数据库下没有表"}</div>
          )}
        </div>
      )}
      {load.status === "done" && (
        <div className="status-line">
          共 {filtered.length} 个{kw ? `（全部 ${all.length} 个）` : ""} · 双击打开表
        </div>
      )}
    </section>
  );
}
