import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useI18n } from "../i18n";
import type { Cell, ResultColumn } from "../types";

const NUMERIC_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|YEAR|BIT|FLOAT|DOUBLE|DECIMAL)( UNSIGNED)?$/;
const NUMBER_LITERAL = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

const GRID_PAGE_SIZE = 100;

interface Props {
  columns: ResultColumn[];
  rows: Cell[][];
  /** Row number shown for the first row when the page does not start at the beginning. */
  offset?: number;
  /** Database name used when generating INSERT/UPDATE statements. */
  database?: string;
  /** Table name used when generating INSERT/UPDATE statements. */
  table?: string;
  /** Source SQL for query result grids, used to infer a single target table when possible. */
  sourceSql?: string;
  /** Primary key column names for generating concise UPDATE WHERE clauses. */
  primaryKeys?: string[];
  /** Optional refresh action shown in the cell context menu. */
  onRefresh?: () => void;
}

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

function escapeSqlString(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\0/g, "\\0")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\x1a/g, "\\Z");
}

function formatSqlValue(value: Cell, column: ResultColumn): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (NUMERIC_TYPE.test(column.typeName) && NUMBER_LITERAL.test(value.trim())) {
    return value.trim();
  }
  return `'${escapeSqlString(value)}'`;
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, " ")
    .replace(/#[^\r\n]*/g, " ");
}

function inferTableFromSql(sourceSql: string | undefined, fallbackDb?: string): string | null {
  if (!sourceSql) return null;
  const cleaned = stripSqlComments(sourceSql).trim();
  if (!/^select\b/i.test(cleaned)) return null;
  if ((cleaned.match(/\bselect\b/gi) ?? []).length > 1) return null;
  if (/\b(join|union)\b/i.test(cleaned)) return null;
  const fromMatch = cleaned.match(
    /\bfrom\s+(`(?:[^`]|``)+`|[A-Za-z0-9_$]+)(?:\s*\.\s*(`(?:[^`]|``)+`|[A-Za-z0-9_$]+))?(?=\s|$|;|,|\bwhere\b|\border\b|\bgroup\b|\bhaving\b|\blimit\b)/i,
  );
  if (!fromMatch) return null;
  const afterFrom = cleaned.slice((fromMatch.index ?? 0) + fromMatch[0].length).trimStart();
  if (afterFrom.startsWith(",")) return null;
  const unquote = (part: string) =>
    part.startsWith("`") && part.endsWith("`") ? part.slice(1, -1).replace(/``/g, "`") : part;
  if (fromMatch[2]) {
    return `${quoteIdent(unquote(fromMatch[1]))}.${quoteIdent(unquote(fromMatch[2]))}`;
  }
  const tableName = unquote(fromMatch[1]);
  return fallbackDb ? `${quoteIdent(fallbackDb)}.${quoteIdent(tableName)}` : quoteIdent(tableName);
}

function resolveTargetTable(database?: string, table?: string, sourceSql?: string): string {
  if (database && table) return `${quoteIdent(database)}.${quoteIdent(table)}`;
  if (table) return quoteIdent(table);
  return inferTableFromSql(sourceSql, database) ?? "`table_name`";
}

function buildInsertSql(
  targetTable: string,
  columns: ResultColumn[],
  row: Cell[],
): string {
  const colList = columns.map((col) => quoteIdent(col.name)).join(", ");
  const valList = columns.map((col, idx) => formatSqlValue(row[idx] ?? null, col)).join(", ");
  return `INSERT INTO ${targetTable} (${colList}) VALUES (${valList});`;
}

function buildUpdateSql(
  targetTable: string,
  columns: ResultColumn[],
  row: Cell[],
  primaryKeys?: string[],
): string {
  const pkSet = new Set(primaryKeys ?? []);
  const pkIndices =
    pkSet.size > 0
      ? columns.map((col, idx) => (pkSet.has(col.name) ? idx : -1)).filter((idx) => idx >= 0)
      : [];
  const hasFullPk = pkSet.size > 0 && pkIndices.length === pkSet.size;
  const whereIndices = hasFullPk ? pkIndices : columns.map((_, idx) => idx);
  const setIndices =
    hasFullPk && columns.length > pkIndices.length
      ? columns.map((_, idx) => (pkSet.has(columns[idx].name) ? -1 : idx)).filter((idx) => idx >= 0)
      : columns.map((_, idx) => idx);

  const setClause = setIndices
    .map((idx) => `${quoteIdent(columns[idx].name)} = ${formatSqlValue(row[idx] ?? null, columns[idx])}`)
    .join(", ");
  const whereClause = whereIndices
    .map((idx) => {
      const val = row[idx] ?? null;
      return val === null
        ? `${quoteIdent(columns[idx].name)} IS NULL`
        : `${quoteIdent(columns[idx].name)} = ${formatSqlValue(val, columns[idx])}`;
    })
    .join(" AND ");
  return `UPDATE ${targetTable} SET ${setClause} WHERE ${whereClause};`;
}

async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback below
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  document.body.removeChild(textarea);
}

function getRowIndicesFromDomSelection(tbody: HTMLTableSectionElement | null): number[] {
  if (!tbody) return [];
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return [];
  const rows = Array.from(tbody.querySelectorAll<HTMLTableRowElement>("tr[data-row-index]"));
  const matched = new Set<number>();
  for (let r = 0; r < selection.rangeCount; r++) {
    const range = selection.getRangeAt(r);
    for (const tr of rows) {
      if (!range.intersectsNode(tr)) continue;
      const trRange = document.createRange();
      trRange.selectNodeContents(tr);
      if (
        range.compareBoundaryPoints(Range.END_TO_START, trRange) >= 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, trRange) <= 0
      ) {
        continue;
      }
      const idx = Number(tr.dataset.rowIndex);
      if (Number.isInteger(idx)) matched.add(idx);
    }
  }
  return Array.from(matched).sort((a, b) => a - b);
}

interface RowProps {
  cells: Cell[];
  numericFlags: boolean[];
  dataIndex: number;
  displayNumber: number;
  isRowSelected: boolean;
  selectedColumn: number | null;
  onSelect: (event: MouseEvent, row: number, column: number) => void;
  onContextMenu: (event: MouseEvent, row: number, column: number) => void;
}

const GridRow = memo(function GridRow({
  cells,
  numericFlags,
  dataIndex,
  displayNumber,
  isRowSelected,
  selectedColumn,
  onSelect,
  onContextMenu,
}: RowProps) {
  return (
    <tr data-row-index={dataIndex} className={isRowSelected ? "row-selected" : undefined}>
      <td
        className="row-number"
        onMouseDown={(event) => {
          if (event.shiftKey) event.preventDefault();
        }}
        onClick={(event) => onSelect(event, dataIndex, 0)}
        onContextMenu={(event) => onContextMenu(event, dataIndex, 0)}
      >
        {displayNumber}
      </td>
      {cells.map((value, columnIndex) => {
        const isSelected = selectedColumn === columnIndex;
        const className = [
          numericFlags[columnIndex] ? "numeric" : "",
          isSelected ? "selected" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <td
            key={columnIndex}
            className={className || undefined}
            onMouseDown={(event) => {
              if (event.shiftKey) event.preventDefault();
            }}
            onClick={(event) => onSelect(event, dataIndex, columnIndex)}
            onContextMenu={(event) => onContextMenu(event, dataIndex, columnIndex)}
          >
            {value === null ? <span className="null">NULL</span> : String(value)}
          </td>
        );
      })}
    </tr>
  );
});

export default function ResultGrid({
  columns,
  rows,
  offset = 0,
  database,
  table,
  sourceSql,
  primaryKeys,
  onRefresh,
}: Props) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set());
  const [copied, setCopied] = useState(false);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    row: number;
    column: number;
    targetRows: number[];
    selectedText: string;
  } | null>(null);
  const [page, setPage] = useState(0);
  const toastTimerRef = useRef<number | null>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const anchorRowRef = useRef<number | null>(null);
  const selectedRowsRef = useRef(selectedRows);
  selectedRowsRef.current = selectedRows;

  useEffect(() => {
    setPage(0);
    setSelected(null);
    setSelectedRows(new Set());
    anchorRowRef.current = null;
    setMenu(null);
  }, [rows, columns, offset]);

  useEffect(() => {
    setCopied(false);
  }, [selected]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((message: string) => {
    setCopyToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setCopyToast(null);
      toastTimerRef.current = null;
    }, 1200);
  }, []);

  const handleSelectCell = useCallback((event: MouseEvent, row: number, column: number) => {
    const toggle = event.ctrlKey || event.metaKey;
    const range = event.shiftKey;

    if (range) {
      const anchor = anchorRowRef.current ?? row;
      const start = Math.min(anchor, row);
      const end = Math.max(anchor, row);
      const next = toggle ? new Set(selectedRowsRef.current) : new Set<number>();
      for (let i = start; i <= end; i++) next.add(i);
      setSelectedRows(next);
      setSelected({ row, column });
      return;
    }

    if (toggle) {
      const next = new Set(selectedRowsRef.current);
      if (next.has(row)) {
        next.delete(row);
      } else {
        next.add(row);
      }
      anchorRowRef.current = row;
      setSelectedRows(next);
      setSelected({ row, column });
      return;
    }

    // Preserve multi-row drag text selection instead of collapsing it on mouseup click.
    const domRows = getRowIndicesFromDomSelection(tbodyRef.current);
    if (domRows.length >= 2) {
      return;
    }

    anchorRowRef.current = row;
    setSelectedRows(new Set([row]));
    setSelected({ row, column });
  }, []);

  const handleCellContextMenu = useCallback((event: MouseEvent, row: number, column: number) => {
    event.preventDefault();
    event.stopPropagation();

    const selection = window.getSelection();
    const selectedText = selection && !selection.isCollapsed ? selection.toString() : "";
    const domRows = getRowIndicesFromDomSelection(tbodyRef.current);
    const currentSelectedRows = selectedRowsRef.current;

    let targetRows: number[];
    if (domRows.length >= 2) {
      targetRows = domRows;
    } else if (currentSelectedRows.size >= 2 && currentSelectedRows.has(row)) {
      targetRows = Array.from(currentSelectedRows).sort((a, b) => a - b);
    } else {
      targetRows = [row];
      anchorRowRef.current = row;
      setSelectedRows(new Set([row]));
      setSelected({ row, column });
    }

    setMenu({ x: event.clientX, y: event.clientY, row, column, targetRows, selectedText });
  }, []);

  const numericFlags = useMemo(
    () => columns.map((column) => NUMERIC_TYPE.test(column.typeName)),
    [columns],
  );

  const pageCount = Math.max(1, Math.ceil(rows.length / GRID_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const startIndex = currentPage * GRID_PAGE_SIZE;
  const visibleRows = rows.slice(startIndex, startIndex + GRID_PAGE_SIZE);

  if (columns.length === 0) {
    return <div className="empty-state">{t("grid.noColumns")}</div>;
  }
  const selectedCell = selected ? (rows[selected.row]?.[selected.column] ?? null) : null;
  const menuRow = menu ? rows[menu.row] : null;
  const menuCell = menuRow && menu ? (menuRow[menu.column] ?? null) : null;
  const menuTargetRows = menu
    ? menu.targetRows.map((idx) => rows[idx]).filter((r): r is Cell[] => Array.isArray(r))
    : [];
  const menuRowCount = menuTargetRows.length;
  const targetTable = resolveTargetTable(database, table, sourceSql);

  return (
    <div className="grid-area">
      <div className="grid-scroll">
        <table className="grid data-grid">
          <thead>
            <tr>
              <th className="row-number" />
              {columns.map((column, index) => (
                <th key={index} title={column.typeName}>
                  {column.name}
                  <span className="column-type">{column.typeName}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={tbodyRef}>
            {visibleRows.map((row, rowIndex) => {
              const dataIndex = startIndex + rowIndex;
              return (
                <GridRow
                  key={dataIndex}
                  cells={row}
                  numericFlags={numericFlags}
                  dataIndex={dataIndex}
                  displayNumber={offset + dataIndex + 1}
                  isRowSelected={selectedRows.has(dataIndex)}
                  selectedColumn={selected?.row === dataIndex ? selected.column : null}
                  onSelect={handleSelectCell}
                  onContextMenu={handleCellContextMenu}
                />
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty-state">{t("grid.zeroRows")}</div>}
      </div>
      {rows.length > GRID_PAGE_SIZE && (
        <div className="grid-footer">
          <div className="pager">
            <button disabled={currentPage === 0} onClick={() => setPage(0)} aria-label={t("common.firstPage")}>
              «
            </button>
            <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
              {t("common.previousPage")}
            </button>
            <span>
              {t("grid.pageSummary", {
                page: currentPage + 1,
                pages: pageCount,
                pageSize: GRID_PAGE_SIZE,
                total: rows.length,
              })}
            </span>
            <button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>
              {t("common.nextPage")}
            </button>
            <button
              disabled={currentPage + 1 >= pageCount}
              onClick={() => setPage(pageCount - 1)}
              aria-label={t("common.lastPage")}
            >
              »
            </button>
          </div>
        </div>
      )}
      {selected && (
        <div className="cell-preview-wrap">
          <div className="cell-preview-bar">
            <span>
              {columns[selected.column]?.name}
              <span className="column-type">{columns[selected.column]?.typeName}</span>
            </span>
            <div className="cell-preview-actions">
              <button
                type="button"
                onClick={() => {
                  const text = selectedCell === null ? "NULL" : String(selectedCell);
                  void writeClipboardText(text).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1200);
                  });
                }}
              >
                {copied ? t("common.copied") : t("common.copy")}
              </button>
              <button type="button" aria-label={t("grid.closePreview")} onClick={() => setSelected(null)}>
                ×
              </button>
            </div>
          </div>
          <pre className="cell-preview">
            {selectedCell === null ? "NULL" : String(selectedCell)}
          </pre>
        </div>
      )}
      {copyToast && <div className="grid-copy-toast">{copyToast}</div>}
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
      {menu && menuRowCount > 0 && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 230)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - (onRefresh ? 190 : 155))),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menu.selectedText && menuRowCount > 1 && (
            <button
              onClick={() => {
                const text = menu.selectedText;
                setMenu(null);
                void writeClipboardText(text).then(() => showToast(t("grid.copiedSelected")));
              }}
            >
              {t("grid.copySelected")}
            </button>
          )}
          <button
            onClick={() => {
              const text = menuCell === null ? "NULL" : String(menuCell);
              setMenu(null);
              void writeClipboardText(text).then(() => showToast(t("grid.copiedCell")));
            }}
          >
            {t("grid.copyCell")}
          </button>
          <div className="menu-divider" />
          <button
            onClick={() => {
              const sqlText = menuTargetRows
                .map((row) => buildInsertSql(targetTable, columns, row))
                .join("\n");
              setMenu(null);
              void writeClipboardText(sqlText).then(() =>
                showToast(
                  menuRowCount > 1
                    ? t("grid.copiedInsertMulti", { count: menuRowCount })
                    : t("grid.copiedInsert"),
                ),
              );
            }}
          >
            {menuRowCount > 1
              ? t("grid.copyInsertMulti", { count: menuRowCount })
              : t("grid.copyInsert")}
          </button>
          <button
            onClick={() => {
              const sqlText = menuTargetRows
                .map((row) => buildUpdateSql(targetTable, columns, row, primaryKeys))
                .join("\n");
              setMenu(null);
              void writeClipboardText(sqlText).then(() =>
                showToast(
                  menuRowCount > 1
                    ? t("grid.copiedUpdateMulti", { count: menuRowCount })
                    : t("grid.copiedUpdate"),
                ),
              );
            }}
          >
            {menuRowCount > 1
              ? t("grid.copyUpdateMulti", { count: menuRowCount })
              : t("grid.copyUpdate")}
          </button>
          {onRefresh && (
            <>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  setMenu(null);
                  onRefresh();
                }}
              >
                {t("common.refresh")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
