import type { ColumnInfo } from "../types";
import { useI18n } from "../i18n";

export default function ColumnsTable({ columns }: { columns: ColumnInfo[] }) {
  const { t } = useI18n();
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
            <th>{t("columns.name")}</th>
            <th>{t("columns.type")}</th>
            <th>{t("columns.nullable")}</th>
            <th>{t("columns.key")}</th>
            <th>{t("columns.default")}</th>
            <th>{t("columns.extra")}</th>
            <th>{t("columns.comment")}</th>
          </tr>
        </thead>
        <tbody>
          {columns.map((column) => (
            <tr key={column.ordinal}>
              <td className="numeric">{column.ordinal}</td>
              <td title={column.name}>{column.name}</td>
              <td title={column.columnType}>{column.columnType}</td>
              <td>{column.nullable ? t("common.yes") : t("common.no")}</td>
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
