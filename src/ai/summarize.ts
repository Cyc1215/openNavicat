import type { AiSettings, Cell, DbError, QueryResult, SqlBatchRow } from "../types";

const NUMERIC_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|YEAR|BIT|FLOAT|DOUBLE|DECIMAL)( UNSIGNED)?$/;
const TEMPORAL_TYPE = /^(DATE|DATETIME|TIMESTAMP|TIME)/;

const MAX_SQL_CHARS = 4000;
const MAX_CELL_CHARS = 120;
const MAX_TOP_VALUES = 5;
const MAX_SCHEMA_TABLES = 8;

export const AI_SYSTEM_PROMPT = [
  "你是内置于 MySQL 客户端 openNavicat 的资深数据库分析助手。",
  "请使用清晰、简洁的中文回答，优先输出可执行、有信息量的结论，使用 Markdown 结构化排版。",
  "规则：",
  "1. 严格基于用户提供的 SQL、执行摘要、列统计信息和采样行进行分析，不要编造不存在的数据或字段。",
  "2. 如果数据存在截断（truncated）或仅提供了统计摘要/部分采样行，分析结论中应明确说明范围限制。",
  "3. 如需给出后续查询、修复或优化 SQL，请放在 ```sql 代码块中，方便用户一键填入编辑器。",
  "4. 若涉及 DELETE / UPDATE / DROP / ALTER 等危险操作，必须显著提示风险并建议先用 SELECT 验证或备份。",
].join("\n");

function truncate(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

function formatCell(cell: Cell): string {
  if (cell === null) return "NULL";
  return truncate(String(cell).replace(/\s+/g, " "), MAX_CELL_CHARS);
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) >= 1000 && Number.isInteger(n)) return n.toLocaleString("zh-CN");
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/\.?0+$/, "");
}

function parseNumeric(cell: Cell): number | null {
  if (cell === null || typeof cell === "boolean") return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  const trimmed = cell.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function summarizeColumn(
  index: number,
  name: string,
  typeName: string,
  rows: Cell[][],
): string {
  const total = rows.length;
  let nullCount = 0;

  if (NUMERIC_TYPE.test(typeName)) {
    let count = 0;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (const row of rows) {
      const value = row[index] ?? null;
      if (value === null) {
        nullCount += 1;
        continue;
      }
      const num = parseNumeric(value);
      if (num !== null) {
        count += 1;
        if (num < min) min = num;
        if (num > max) max = num;
        sum += num;
      }
    }
    const parts = [`- \`${name}\` (${typeName})：NULL ${nullCount}/${total}`];
    if (count > 0) {
      parts.push(
        `min=${formatNumber(min)}`,
        `max=${formatNumber(max)}`,
        `avg=${formatNumber(sum / count)}`,
        `sum=${formatNumber(sum)}`,
      );
    }
    return parts.join("，");
  }

  if (TEMPORAL_TYPE.test(typeName)) {
    let minStr: string | null = null;
    let maxStr: string | null = null;
    for (const row of rows) {
      const value = row[index] ?? null;
      if (value === null) {
        nullCount += 1;
        continue;
      }
      const text = String(value);
      if (minStr === null || text < minStr) minStr = text;
      if (maxStr === null || text > maxStr) maxStr = text;
    }
    const parts = [`- \`${name}\` (${typeName})：NULL ${nullCount}/${total}`];
    if (minStr !== null && maxStr !== null) {
      parts.push(`范围=${minStr} ~ ${maxStr}`);
    }
    return parts.join("，");
  }

  const freq = new Map<string, number>();
  let overflow = false;
  for (const row of rows) {
    const value = row[index] ?? null;
    if (value === null) {
      nullCount += 1;
      continue;
    }
    const key = truncate(String(value).replace(/\s+/g, " "), 48);
    if (freq.has(key)) {
      freq.set(key, (freq.get(key) ?? 0) + 1);
    } else if (freq.size < 200) {
      freq.set(key, 1);
    } else {
      overflow = true;
    }
  }
  const top = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TOP_VALUES)
    .map(([val, cnt]) => `"${val}"(${cnt})`);
  const distinctText = overflow ? `>200` : String(freq.size);
  const parts = [`- \`${name}\` (${typeName})：NULL ${nullCount}/${total}`, `去重≈${distinctText}`];
  if (top.length > 0) {
    parts.push(`Top：${top.join("、")}`);
  }
  return parts.join("，");
}

function buildMarkdownTable(result: QueryResult, limit: number): string {
  const sample = result.rows.slice(0, limit);
  if (sample.length === 0 || result.columns.length === 0) return "_（无行数据）_";
  const header = `| ${result.columns.map((c) => c.name.replace(/\|/g, "\\|")).join(" | ")} |`;
  const sep = `| ${result.columns.map(() => "---").join(" | ")} |`;
  const body = sample.map(
    (row) =>
      `| ${result.columns
        .map((_, idx) => formatCell(row[idx] ?? null).replace(/\|/g, "\\|"))
        .join(" | ")} |`,
  );
  return [header, sep, ...body].join("\n");
}

export function extractRelevantSchema(
  sql: string,
  schema: Record<string, string[]>,
): string {
  const lowerSql = sql.toLowerCase();
  const matched = Object.entries(schema)
    .filter(([table]) => {
      const needle = table.toLowerCase();
      return needle.length > 0 && lowerSql.includes(needle);
    })
    .slice(0, MAX_SCHEMA_TABLES);

  if (matched.length === 0) return "";
  return matched
    .map(([table, cols]) => `- \`${table}\`: ${cols.slice(0, 40).join(", ")}${cols.length > 40 ? ", …" : ""}`)
    .join("\n");
}

export function buildSummaryPrompt(
  database: string,
  batchRows: SqlBatchRow[],
  result: QueryResult | null,
  error: DbError | null,
  schema: Record<string, string[]>,
): { label: string; contextText: string; userPrompt: string } {
  const totalElapsed = batchRows.reduce((sum, r) => sum + r.elapsedMs, 0);
  const failedCount = batchRows.filter((r) => r.failed).length;
  const okCount = batchRows.length - failedCount;

  const lines: string[] = [
    `当前数据库：\`${database || "（未选择）"}\``,
    `执行语句数：共 ${batchRows.length} 条（成功 ${okCount}，失败 ${failedCount}），总耗时 ${Math.round(totalElapsed)} ms`,
  ];

  if (error) {
    lines.push(
      `错误摘要：${error.code ? `[${error.code}] ` : ""}${error.message}`,
    );
  }

  lines.push("", "### 执行明细");
  const shown = batchRows.slice(0, 30);
  shown.forEach((row, idx) => {
    lines.push(
      `${idx + 1}. **${row.failed ? "失败" : "成功"}**（${Math.round(row.elapsedMs)} ms）· ${row.info}`,
      `   SQL: \`${truncate(row.sql.replace(/\s+/g, " ").trim(), 400)}\``,
    );
  });
  if (batchRows.length > shown.length) {
    lines.push(`…（其余 ${batchRows.length - shown.length} 条已省略）`);
  }

  if (result && result.columns.length > 0) {
    lines.push(
      "",
      `最后一条查询返回了 ${result.rows.length} 行 × ${result.columns.length} 列${result.truncated ? "（结果已截断）" : ""}。`,
    );
  }

  const allSql = batchRows.map((r) => r.sql).join("\n");
  const relevantSchema = extractRelevantSchema(allSql, schema);
  if (relevantSchema) {
    lines.push("", "### 相关表结构", relevantSchema);
  }

  const userPrompt = failedCount > 0
    ? "请分析本次 SQL 执行摘要：指出失败原因、已完成语句的影响（注意是否非事务回滚），并给出修复后的 SQL 建议。"
    : "请分析本次 SQL 执行摘要：概括执行情况、耗时较慢或需要关注的语句，并给出优化或后续检查建议。";

  return {
    label: failedCount > 0 ? "摘要与报错分析" : "执行摘要分析",
    contextText: lines.join("\n"),
    userPrompt,
  };
}

export function buildResultPrompt(
  database: string,
  sql: string,
  result: QueryResult,
  aiSettings: AiSettings,
  schema: Record<string, string[]>,
): { label: string; contextText: string; userPrompt: string } {
  const lines: string[] = [
    `当前数据库：\`${database || "（未选择）"}\``,
    `执行耗时：${result.elapsedMs} ms`,
    `返回规模：${result.rows.length} 行 × ${result.columns.length} 列${result.truncated ? "（结果集已被客户端截断）" : ""}`,
  ];

  if (result.rowsAffected !== null) {
    lines.push(`影响行数：${result.rowsAffected}`);
  }

  lines.push("", "### 执行的 SQL", "```sql", truncate(sql.trim(), MAX_SQL_CHARS), "```");

  if (result.columns.length > 0) {
    lines.push("", "### 列统计摘要（基于客户端取回的全部行计算）");
    result.columns.forEach((col, index) => {
      lines.push(summarizeColumn(index, col.name, col.typeName, result.rows));
    });

    if (aiSettings.allowSendRows && aiSettings.maxSampleRows > 0 && result.rows.length > 0) {
      const sampleCount = Math.min(aiSettings.maxSampleRows, result.rows.length);
      lines.push(
        "",
        `### 采样数据（前 ${sampleCount} / ${result.rows.length} 行）`,
        buildMarkdownTable(result, sampleCount),
      );
    } else if (!aiSettings.allowSendRows) {
      lines.push("", "_（已根据隐私设置关闭采样行发送，仅提供统计摘要）_");
    }
  }

  const relevantSchema = extractRelevantSchema(sql, schema);
  if (relevantSchema) {
    lines.push("", "### 相关表结构", relevantSchema);
  }

  return {
    label: "查询结果分析",
    contextText: lines.join("\n"),
    userPrompt:
      "请分析以上 SQL 查询结果：1) 数据整体概况；2) 关键发现与特征；3) 可能的异常值或数据质量问题；4) 值得进一步分析的建议 SQL（如有）。",
  };
}

export function buildSqlOptimizePrompt(
  database: string,
  sql: string,
  schema: Record<string, string[]>,
  error: DbError | null,
): { label: string; contextText: string; userPrompt: string } {
  const lines: string[] = [
    `当前数据库：\`${database || "（未选择）"}\``,
    "",
    "### 当前 SQL",
    "```sql",
    truncate(sql.trim(), MAX_SQL_CHARS),
    "```",
  ];
  if (error) {
    lines.push("", `### 执行报错\n${error.code ? `[${error.code}] ` : ""}${error.message}`);
  }
  const relevantSchema = extractRelevantSchema(sql, schema);
  if (relevantSchema) {
    lines.push("", "### 相关表结构", relevantSchema);
  }
  return {
    label: error ? "SQL 报错排查" : "SQL 优化建议",
    contextText: lines.join("\n"),
    userPrompt: error
      ? "请排查以上 SQL 的报错原因，并给出可直接执行的修复版 SQL。"
      : "请评审以上 SQL 的正确性、可读性与性能风险（如索引命中、全表扫描、N+1、分页问题），并给出优化后的 SQL。",
  };
}
