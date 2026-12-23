import type { IndexInfo } from "../types";

function kindLabel(index: IndexInfo): { text: string; className: string } {
  if (index.name === "PRIMARY") return { text: "主键", className: "idx-kind pk" };
  if (index.indexType === "FULLTEXT") return { text: "全文索引", className: "idx-kind" };
  if (index.indexType === "SPATIAL" || index.indexType === "RTREE") {
    return { text: "空间索引", className: "idx-kind" };
  }
  if (index.unique) return { text: "唯一索引", className: "idx-kind unique" };
  return { text: "普通索引", className: "idx-kind normal" };
}

export default function IndexTable({ indexes }: { indexes: IndexInfo[] }) {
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
            <th>索引名</th>
            <th>类型</th>
            <th>方法</th>
            <th>包含字段（按索引顺序）</th>
            <th className="numeric">基数</th>
            <th>注释</th>
          </tr>
        </thead>
        <tbody>
          {indexes.map((index) => {
            const kind = kindLabel(index);
            return (
              <tr key={index.name}>
                <td title={index.name} className="mono">
                  {index.name}
                </td>
                <td>
                  <span className={kind.className}>{kind.text}</span>
                </td>
                <td>{index.indexType}</td>
                <td className="wrap-cell index-cols-cell">
                  {index.columns.map((column, position) => (
                    <span key={position} className="index-col-tag" title={`第 ${position + 1} 列`}>
                      <span className="index-col-seq">{position + 1}</span>
                      {column}
                    </span>
                  ))}
                </td>
                <td className="numeric" title="索引基数估算（不同值数量的统计估计）">
                  {index.cardinality?.toLocaleString("zh-CN") ?? "-"}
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
                该表没有索引
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
