import { useEffect, useRef, useState } from "react";
import { api, toDbError } from "./api";
import ColumnsTable from "./components/ColumnsTable";
import ConnectionForm from "./components/ConnectionForm";
import ResultGrid from "./components/ResultGrid";
import Sidebar from "./components/Sidebar";
import SqlEditor from "./components/SqlEditor";
import type {
  ColumnInfo,
  ConnectParams,
  DbError,
  QueryResult,
  SessionInfo,
  TableInfo,
  TablePage,
} from "./types";
import "./App.css";

type View = { kind: "sql" } | { kind: "table"; database: string; table: string };
type TableTab = "data" | "structure";

/** One asynchronous load kept as a single state object so status and payload can't disagree. */
type Load<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; data: T }
  | { status: "error"; error: DbError };

const IDLE: Load<never> = { status: "idle" };
const PAGE_SIZE = 100;
const SYSTEM_DATABASES = ["information_schema", "mysql", "performance_schema", "sys"];

function pickDefaultDatabase(databases: string[]): string {
  return databases.find((database) => !SYSTEM_DATABASES.includes(database)) ?? databases[0] ?? "";
}

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

function templateSql(database: string, table: string): string {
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

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [target, setTarget] = useState("");
  const [databases, setDatabases] = useState<string[]>([]);
  const [selectedDatabase, setSelectedDatabase] = useState("");
  const [tablesLoad, setTablesLoad] = useState<Load<TableInfo[]>>(IDLE);
  const [tablesVersion, setTablesVersion] = useState(0);

  const [view, setView] = useState<View>({ kind: "sql" });
  const [tableTab, setTableTab] = useState<TableTab>("data");
  const [page, setPage] = useState(0);
  const [dataLoad, setDataLoad] = useState<Load<TablePage>>(IDLE);
  const [structureLoad, setStructureLoad] = useState<Load<ColumnInfo[]>>(IDLE);
  const [dataVersion, setDataVersion] = useState(0);

  const [sql, setSql] = useState("");
  const [sqlIsTemplate, setSqlIsTemplate] = useState(true);
  const [sqlLoad, setSqlLoad] = useState<Load<QueryResult>>(IDLE);

  // Bumped on every request; a response that arrives for a view the user has left is dropped.
  const tablesRequest = useRef(0);
  const dataRequest = useRef(0);

  const table = view.kind === "table" ? view : null;

  useEffect(() => {
    if (!session || !selectedDatabase) {
      setTablesLoad(IDLE);
      return;
    }
    const request = ++tablesRequest.current;
    setTablesLoad({ status: "loading" });
    api
      .listTables(session.sessionId, selectedDatabase)
      .then((result) => {
        if (request === tablesRequest.current) setTablesLoad({ status: "done", data: result });
      })
      .catch((error: unknown) => {
        if (request === tablesRequest.current) {
          setTablesLoad({ status: "error", error: toDbError(error) });
        }
      });
  }, [session, selectedDatabase, tablesVersion]);

  useEffect(() => {
    if (!session || !table) return;
    const request = ++dataRequest.current;

    if (tableTab === "data") {
      setDataLoad({ status: "loading" });
      api
        .fetchTablePage(
          session.sessionId,
          table.database,
          table.table,
          page * PAGE_SIZE,
          PAGE_SIZE,
        )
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

    setStructureLoad({ status: "loading" });
    api
      .listColumns(session.sessionId, table.database, table.table)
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
  }, [session, table, tableTab, page, dataVersion]);

  async function handleConnect(params: ConnectParams) {
    const info = await api.connect(params);
    setSession(info);
    setTarget(`${params.host.trim()}:${params.port}`);
    setDatabases(info.databases);
    setSelectedDatabase(info.currentDatabase ?? pickDefaultDatabase(info.databases));
    setView({ kind: "sql" });
    setSqlLoad(IDLE);
  }

  async function handleDisconnect() {
    if (!session) return;
    await api.disconnect(session.sessionId);
    setSession(null);
    setDatabases([]);
    setSelectedDatabase("");
    setTablesLoad(IDLE);
    setView({ kind: "sql" });
    setPage(0);
    setDataLoad(IDLE);
    setStructureLoad(IDLE);
    setSqlLoad(IDLE);
  }

  function handleRefresh() {
    setTablesVersion((version) => version + 1);
    setDataVersion((version) => version + 1);
  }

  function openTable(name: string) {
    setView({ kind: "table", database: selectedDatabase, table: name });
    setTableTab("data");
    setPage(0);
    if (sqlIsTemplate) setSql(templateSql(selectedDatabase, name));
  }

  async function runSql() {
    if (!session || !sql.trim()) return;
    const request = ++dataRequest.current;
    setSqlLoad({ status: "loading" });
    try {
      const result = await api.runSql(session.sessionId, sql);
      if (request === dataRequest.current) setSqlLoad({ status: "done", data: result });
    } catch (error) {
      if (request === dataRequest.current) {
        setSqlLoad({ status: "error", error: toDbError(error) });
      }
    }
  }

  if (!session) {
    return <ConnectionForm onConnected={handleConnect} />;
  }

  const pages =
    dataLoad.status === "done" ? pageCount(dataLoad.data.totalRows) : 1;

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">openNavicat</span>
        <span className="status-dot" title="已连接" />
        <span className="target">{target}</span>
        <span className="version">MySQL {session.serverVersion}</span>
        <button className="ghost" onClick={handleDisconnect}>
          断开
        </button>
      </header>

      <div className="main">
        <Sidebar
          databases={databases}
          selectedDatabase={selectedDatabase}
          tables={tablesLoad.status === "done" ? tablesLoad.data : []}
          loading={tablesLoad.status === "loading"}
          error={tablesLoad.status === "error" ? tablesLoad.error : null}
          activeTable={table}
          onDatabaseChange={setSelectedDatabase}
          onRefresh={handleRefresh}
          onOpenTable={openTable}
        />

        <main className="content">
          <div className="tab-bar">
            <button
              className={table ? "tab" : "tab active"}
              onClick={() => setView({ kind: "sql" })}
            >
              查询
            </button>
            {table && (
              <div className="tab active">
                <span>
                  {table.database}.{table.table}
                </span>
                <button
                  className="tab-close"
                  aria-label="关闭标签"
                  onClick={() => setView({ kind: "sql" })}
                >
                  ×
                </button>
              </div>
            )}
            <button className="ghost refresh" onClick={handleRefresh}>
              刷新
            </button>
          </div>

          {table ? (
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
              {tableTab === "data" ? (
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
              ) : (
                <>
                  <Status
                    load={structureLoad}
                    describe={(columns) => `${columns.length} 个列`}
                  />
                  {structureLoad.status === "done" && (
                    <ColumnsTable columns={structureLoad.data} />
                  )}
                </>
              )}
            </section>
          ) : (
            <section className="pane">
              <SqlEditor
                value={sql}
                running={sqlLoad.status === "loading"}
                onChange={(value) => {
                  setSql(value);
                  setSqlIsTemplate(false);
                }}
                onRun={runSql}
              />
              <Status load={sqlLoad} describe={describeResult} />
              {sqlLoad.status === "done" && (
                <ResultGrid columns={sqlLoad.data.columns} rows={sqlLoad.data.rows} />
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
