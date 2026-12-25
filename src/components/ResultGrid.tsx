import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { Cell, ResultColumn } from "../types";

const NUMERIC_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|YEAR|BIT|FLOAT|DOUBLE|DECIMAL)( UNSIGNED)?$/;

const GRID_PAGE_SIZE = 100;

interface Props {
  columns: ResultColumn[];
  rows: Cell[][];
  /** Row number shown for the first row when the page does not start at the beginning. */
  offset?: number;
}

interface RowProps {
  cells: Cell[];
  numericFlags: boolean[];
  dataIndex: number;
  displayNumber: number;
  selectedColumn: number | null;
  onSelect: (row: number, column: number) => void;
}

const GridRow = memo(function GridRow({
  cells,
  numericFlags,
  dataIndex,
  displayNumber,
  selectedColumn,
  onSelect,
}: RowProps) {
  return (
    <tr>
      <td className="row-number">{displayNumber}</td>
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
            onClick={() => onSelect(dataIndex, columnIndex)}
          >
            {value === null ? <span className="null">NULL</span> : String(value)}
          </td>
        );
      })}
    </tr>
  );
});

export default function ResultGrid({ columns, rows, offset = 0 }: Props) {
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
    setSelected(null);
  }, [rows, columns, offset]);

  useEffect(() => {
    setCopied(false);
  }, [selected]);

  const handleSelectCell = useCallback((row: number, column: number) => {
    setSelected({ row, column });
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
    return <div className="empty-state">没有可显示的列</div>;
  }
  const selectedCell = selected ? (rows[selected.row]?.[selected.column] ?? null) : null;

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
          <tbody>
            {visibleRows.map((row, rowIndex) => {
              const dataIndex = startIndex + rowIndex;
              return (
                <GridRow
                  key={dataIndex}
                  cells={row}
                  numericFlags={numericFlags}
                  dataIndex={dataIndex}
                  displayNumber={offset + dataIndex + 1}
                  selectedColumn={selected?.row === dataIndex ? selected.column : null}
                  onSelect={handleSelectCell}
                />
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty-state">0 行</div>}
      </div>
      {rows.length > GRID_PAGE_SIZE && (
        <div className="grid-footer">
          <div className="pager">
            <button disabled={currentPage === 0} onClick={() => setPage(0)} aria-label="第一页">
              «
            </button>
            <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
              上一页
            </button>
            <span>
              第 {currentPage + 1} / {pageCount} 页（每页 {GRID_PAGE_SIZE} 行，共 {rows.length} 行）
            </span>
            <button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>
              下一页
            </button>
            <button
              disabled={currentPage + 1 >= pageCount}
              onClick={() => setPage(pageCount - 1)}
              aria-label="最后一页"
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
                  void navigator.clipboard?.writeText(text).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1200);
                  });
                }}
              >
                {copied ? "已复制" : "复制"}
              </button>
              <button type="button" aria-label="关闭预览" onClick={() => setSelected(null)}>
                ×
              </button>
            </div>
          </div>
          <pre className="cell-preview">
            {selectedCell === null ? "NULL" : String(selectedCell)}
          </pre>
        </div>
      )}
    </div>
  );
}
