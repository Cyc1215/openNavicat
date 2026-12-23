import { useEffect, useRef, useState } from "react";
import { api, toDbError } from "../api";
import type {
  ColumnInfo,
  DbError,
  IndexInfo,
  QueryResult,
  SessionInfo,
  TablePage,
} from "../types";
import ColumnsTable from "./ColumnsTable";
import IndexTable from "./IndexTable";
import ResultGrid from "./ResultGrid";
import SqlEditor from "./SqlEditor";

type View = { kind: "sql" } | { kind: "table"; database: string; table: string };
type TableTab = "data" | "structure" | "index";

export type ViewRequest =
  | { kind: "sql"; nonce: number; sql?: string }
  | { kind: "table"; database: string; table: string; tab?: TableTab; nonce: number };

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
  const [view, setView] = useState<View>(() =>
    viewRequest?.kind === "table"
      ? { kind: "table", database: viewRequest.database, table: viewRequest.table }
      : { kind: "sql" },
  );
  const [tableTab, setTableTab] = useState<TableTab>(
    viewRequest?.kind === "table" ? viewRequest.tab ?? "data" : "data",
  );
  const [page, setPage] = useState(0);
  const [dataLoad, setDataLoad] = useState<Load<TablePage>>(IDLE);
  const [structureLoad, setStructureLoad] = useState<Load<ColumnInfo[]>>(IDLE);
  const [indexLoad, setIndexLoad] = useState<Load<IndexInfo[]>>(IDLE);
  const [dataVersion, setDataVersion] = useState(0);

  const [sql, setSql] = useState(() =>
    viewRequest?.kind === "sql" && viewRequest.sql !== undefined
      ? viewRequest.sql
      : viewRequest?.kind === "table"
        ? templateSql(viewRequest.database, viewRequest.table)
        : "",
  );
  const [sqlIsTemplate, setSqlIsTemplate] = useState(true);
  const [sqlLoad, setSqlLoad] = useState<Load<QueryResult>>(IDLE);

  const lastRequestNonce = useRef(viewRequest?.nonce ?? 0);
  const lastRefreshToken = useRef(refreshToken);
  const dataRequest = useRef(0);

  const table = view.kind === "table" ? view : null;

  useEffect(() => {
    if (!viewRequest || viewRequest.nonce === lastRequestNonce.current) return;
    lastRequestNonce.current = viewRequest.nonce;
    if (viewRequest.kind === "sql") {
      setView({ kind: "sql" });
      if (viewRequest.sql !== undefined) {
        setSql(viewRequest.sql);
        setSqlIsTemplate(true);
      }
      onActiveTableChange(profileId, null);
      return;
    }
    setView({ kind: "table", database: viewRequest.database, table: viewRequest.table });
    setTableTab(viewRequest.tab ?? "data");
    setPage(0);
    onActiveTableChange(profileId, {
      database: viewRequest.database,
      table: viewRequest.table,
    });
    if (sqlIsTemplate) setSql(templateSql(viewRequest.database, viewRequest.table));
  }, [viewRequest, profileId, onActiveTableChange, sqlIsTemplate]);

  useEffect(() => {
    if (refreshToken === lastRefreshToken.current) return;
    lastRefreshToken.current = refreshToken;
    setDataVersion((version) => version + 1);
  }, [refreshToken]);

  useEffect(() => {
    if (!table) return;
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

    if (tableTab === "structure") {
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
      return;
    }

    setIndexLoad({ status: "loading" });
    api
      .listIndexes(session.sessionId, table.database, table.table)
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
  }, [session.sessionId, table?.database, table?.table, tableTab, page, dataVersion]);

  async function runSql() {
    if (!sql.trim()) return;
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

  function closeTable() {
    setView({ kind: "sql" });
    onActiveTableChange(profileId, null);
  }

  const pages = dataLoad.status === "done" ? pageCount(dataLoad.data.totalRows) : 1;

  return (
    <main className="content">
      <div className="tab-bar">
        <button className={table ? "tab" : "tab active"} onClick={closeTable}>
          查询
        </button>
        {table && (
          <div className="tab active">
            <span>
              {table.database}.{table.table}
            </span>
            <button className="tab-close" aria-label="关闭标签" onClick={closeTable}>
              ×
            </button>
          </div>
        )}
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
            setDataVersion((version) => version + 1);
          }}
        >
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
  );
}
