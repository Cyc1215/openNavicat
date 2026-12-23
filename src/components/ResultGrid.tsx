import { useState } from "react";
import type { Cell, ResultColumn } from "../types";

const NUMERIC_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|YEAR|BIT|FLOAT|DOUBLE|DECIMAL)( UNSIGNED)?$/;

interface Props {
  columns: ResultColumn[];
  rows: Cell[][];
  /** Row number shown for the first row when the page does not start at the beginning. */
  offset?: number;
}

export default function ResultGrid({ columns, rows, offset = 0 }: Props) {
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);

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
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <td className="row-number">{offset + rowIndex + 1}</td>
                {columns.map((column, columnIndex) => {
                  const value = row[columnIndex] ?? null;
                  const isSelected =
                    selected?.row === rowIndex && selected.column === columnIndex;
                  const className = [
                    NUMERIC_TYPE.test(column.typeName) ? "numeric" : "",
                    isSelected ? "selected" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <td
                      key={columnIndex}
                      className={className}
                      onClick={() => setSelected({ row: rowIndex, column: columnIndex })}
                    >
                      {value === null ? <span className="null">NULL</span> : String(value)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty-state">0 行</div>}
      </div>
      {selected && (
        <pre className="cell-preview">
          {selectedCell === null ? "NULL" : String(selectedCell)}
        </pre>
      )}
    </div>
  );
}
