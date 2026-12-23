import type { ColumnInfo } from "../types";

export default function ColumnsTable({ columns }: { columns: ColumnInfo[] }) {
  return (
    <div className="grid-scroll">
      <table className="grid structure">
        <colgroup>
          <col className="col-index" />
          <col className="col-name" />
          <col className="col-type" />
          <col className="col-small" />
          <col className="col-small" />
          <col className="col-default" />
          <col className="col-extra" />
          <col className="col-comment" />
        </colgroup>
        <thead>
          <tr>
            <th>#</th>
            <th>列名</th>
            <th>类型</th>
            <th>可空</th>
            <th>键</th>
            <th>默认值</th>
            <th>额外</th>
            <th>注释</th>
          </tr>
        </thead>
        <tbody>
          {columns.map((column) => (
            <tr key={column.ordinal}>
              <td className="numeric">{column.ordinal}</td>
              <td title={column.name}>{column.name}</td>
              <td title={column.columnType}>{column.columnType}</td>
              <td>{column.nullable ? "是" : "否"}</td>
              <td title={column.key}>{column.key}</td>
              <td
                className={column.defaultValue === null ? "null" : undefined}
                title={column.defaultValue ?? "NULL"}
              >
                {column.defaultValue ?? "NULL"}
              </td>
              <td className="wrap-cell" title={column.extra}>
                {column.extra}
              </td>
              <td className="wrap-cell comment-cell" title={column.comment}>
                {column.comment}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
