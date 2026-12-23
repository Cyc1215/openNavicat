import { useState } from "react";
import type { DbError, TableInfo } from "../types";

interface Props {
  databases: string[];
  selectedDatabase: string;
  tables: TableInfo[];
  loading: boolean;
  error: DbError | null;
  /** The table whose tab is open, if any. */
  activeTable: { database: string; table: string } | null;
  onDatabaseChange: (database: string) => void;
  onRefresh: () => void;
  onOpenTable: (table: string) => void;
}

function formatRows(rows: number | null): string {
  if (rows === null) return "";
  return rows >= 10_000 ? `${(rows / 10_000).toFixed(1)} 万` : rows.toLocaleString("zh-CN");
}

export default function Sidebar({
  databases,
  selectedDatabase,
  tables,
  loading,
  error,
  activeTable,
  onDatabaseChange,
  onRefresh,
  onOpenTable,
}: Props) {
  const [filter, setFilter] = useState("");
  const keyword = filter.trim().toLowerCase();
  const visible = keyword
    ? tables.filter((table) => table.name.toLowerCase().includes(keyword))
    : tables;

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <select
          value={selectedDatabase}
          onChange={(e) => onDatabaseChange(e.target.value)}
          aria-label="数据库"
        >
          {databases.map((database) => (
            <option key={database} value={database}>
              {database}
            </option>
          ))}
        </select>
        <button
          className="icon-button"
          onClick={onRefresh}
          disabled={loading}
          title="刷新"
          aria-label="刷新"
        >
          ⟳
        </button>
      </div>
      <input
        className="filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="过滤表…"
      />
      {error ? (
        <div className="error-box">{error.message}</div>
      ) : (
        <ul className="table-list">
          {visible.map((table) => {
            const isActive =
              activeTable?.database === selectedDatabase && activeTable.table === table.name;
            return (
              <li key={table.name}>
                <button
                  className={`table-item${isActive ? " active" : ""}`}
                  title={table.comment || undefined}
                  onClick={() => onOpenTable(table.name)}
                >
                  <span className="table-name">{table.name}</span>
                  <span className="table-meta">
                    {table.kind === "VIEW" ? "视图" : formatRows(table.tableRows)}
                  </span>
                </button>
              </li>
            );
          })}
          {!loading && visible.length === 0 && <li className="table-list-empty">没有表</li>}
        </ul>
      )}
    </aside>
  );
}
