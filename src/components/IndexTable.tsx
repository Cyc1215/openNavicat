import { useI18n, type MessageKey } from "../i18n";
import type { IndexInfo } from "../types";

function kindLabelKey(index: IndexInfo): { key: MessageKey; className: string } {
  if (index.name === "PRIMARY") return { key: "indexes.kind.pk", className: "idx-kind pk" };
  if (index.indexType === "FULLTEXT") return { key: "indexes.kind.fulltext", className: "idx-kind" };
  if (index.indexType === "SPATIAL" || index.indexType === "RTREE") {
    return { key: "indexes.kind.spatial", className: "idx-kind" };
  }
  if (index.unique) return { key: "indexes.kind.unique", className: "idx-kind unique" };
  return { key: "indexes.kind.normal", className: "idx-kind normal" };
}

export default function IndexTable({ indexes }: { indexes: IndexInfo[] }) {
  const { t, formatNumber } = useI18n();
  return (
    <div className="grid-scroll">
      <table className="grid structure index-table">
        <colgroup>
          <col style={{ width: 200 }} />
          <col style={{ width: 108 }} />
          <col style={{ width: 96 }} />
          <col />
          <col style={{ width: 96 }} />
          <col style={{ width: 200 }} />
        </colgroup>
        <thead>
          <tr>
            <th>{t("indexes.name")}</th>
            <th>{t("indexes.type")}</th>
            <th>{t("indexes.method")}</th>
            <th>{t("indexes.columns")}</th>
            <th className="numeric">{t("indexes.cardinality")}</th>
            <th>{t("indexes.comment")}</th>
          </tr>
        </thead>
        <tbody>
          {indexes.map((index) => {
            const kind = kindLabelKey(index);
            return (
              <tr key={index.name}>
                <td title={index.name} className="mono">
                  {index.name}
                </td>
                <td>
                  <span className={kind.className}>{t(kind.key)}</span>
                </td>
                <td>{index.indexType}</td>
                <td className="wrap-cell index-cols-cell">
                  {index.columns.map((column, position) => (
                    <span
                      key={position}
                      className="index-col-tag"
                      title={t("indexes.colSeqTitle", { pos: position + 1 })}
                    >
                      <span className="index-col-seq">{position + 1}</span>
                      {column}
                    </span>
                  ))}
                </td>
                <td className="numeric" title={t("indexes.cardinalityTitle")}>
                  {index.cardinality !== null ? formatNumber(index.cardinality) : "-"}
                </td>
                <td className="wrap-cell" title={index.comment ?? ""}>
                  {index.comment ?? ""}
                </td>
              </tr>
            );
          })}
          {indexes.length === 0 && (
            <tr>
              <td colSpan={6} className="tree-message">
                {t("indexes.empty")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
