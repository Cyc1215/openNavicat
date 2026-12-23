import type { ColumnInfo } from "../types";

export default function ColumnsTable({ columns }: { columns: ColumnInfo[] }) {
  return (
    <div className="grid-scroll">
      <table className="grid structure">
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
              <td>{column.name}</td>
              <td>{column.columnType}</td>
              <td>{column.nullable ? "是" : "否"}</td>
              <td>{column.key}</td>
              <td className={column.defaultValue === null ? "null" : undefined}>
                {column.defaultValue ?? "NULL"}
              </td>
              <td>{column.extra}</td>
              <td>{column.comment}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
