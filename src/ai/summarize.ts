import { formatLocaleNumber, t } from "../i18n";
import type { AiSettings, Cell, DbError, QueryResult, SqlBatchRow } from "../types";

const NUMERIC_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|YEAR|BIT|FLOAT|DOUBLE|DECIMAL)( UNSIGNED)?$/;
const TEMPORAL_TYPE = /^(DATE|DATETIME|TIMESTAMP|TIME)/;

const MAX_SQL_CHARS = 4000;
const MAX_CELL_CHARS = 120;
const MAX_TOP_VALUES = 5;
const MAX_SCHEMA_TABLES = 8;

export function getAiSystemPrompt(): string {
  return t("ai.prompt.system");
}

function truncate(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

function formatCell(cell: Cell): string {
  if (cell === null) return "NULL";
  return truncate(String(cell).replace(/\s+/g, " "), MAX_CELL_CHARS);
}

function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) >= 1000 && Number.isInteger(n)) return formatLocaleNumber(n);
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
    const parts = [`- \`${name}\` (${typeName})${t("ai.prompt.colon")}NULL ${nullCount}/${total}`];
    if (count > 0) {
      parts.push(
        `min=${formatNumber(min)}`,
        `max=${formatNumber(max)}`,
        `avg=${formatNumber(sum / count)}`,
        `sum=${formatNumber(sum)}`,
      );
    }
    return parts.join(t("ai.prompt.clauseSep"));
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
    const parts = [`- \`${name}\` (${typeName})${t("ai.prompt.colon")}NULL ${nullCount}/${total}`];
    if (minStr !== null && maxStr !== null) {
      parts.push(t("ai.prompt.range", { min: minStr, max: maxStr }));
    }
    return parts.join(t("ai.prompt.clauseSep"));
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
  const parts = [
    `- \`${name}\` (${typeName})${t("ai.prompt.colon")}NULL ${nullCount}/${total}`,
    t("ai.prompt.distinct", { count: distinctText }),
  ];
  if (top.length > 0) {
    parts.push(t("ai.prompt.top", { items: top.join(t("ai.prompt.itemSep")) }));
  }
  return parts.join(t("ai.prompt.clauseSep"));
}

function buildMarkdownTable(result: QueryResult, limit: number): string {
  const sample = result.rows.slice(0, limit);
  if (sample.length === 0 || result.columns.length === 0) return t("ai.prompt.noRows");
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
    t("ai.prompt.currentDb", { database: database || t("common.unselected") }),
    t("ai.prompt.batchStats", {
      total: batchRows.length,
      ok: okCount,
      failed: failedCount,
      elapsed: Math.round(totalElapsed),
    }),
  ];

  if (error) {
    lines.push(
      t("ai.prompt.errorSummary", {
        error: `${error.code ? `[${error.code}] ` : ""}${error.message}`,
      }),
    );
  }

  lines.push("", t("ai.prompt.execDetails"));
  const shown = batchRows.slice(0, 30);
  shown.forEach((row, idx) => {
    lines.push(
      `${idx + 1}. **${row.failed ? t("common.failed") : t("common.success")}**${t("ai.prompt.parenOpen")}${Math.round(row.elapsedMs)} ms${t("ai.prompt.parenClose")} · ${row.info}`,
      `   SQL: \`${truncate(row.sql.replace(/\s+/g, " ").trim(), 400)}\``,
    );
  });
  if (batchRows.length > shown.length) {
    lines.push(t("ai.prompt.omitted", { count: batchRows.length - shown.length }));
  }

  if (result && result.columns.length > 0) {
    lines.push(
      "",
      t("ai.prompt.lastQueryReturned", {
        rows: result.rows.length,
        cols: result.columns.length,
        truncated: result.truncated ? t("ai.prompt.truncatedShort") : "",
      }),
    );
  }

  const allSql = batchRows.map((r) => r.sql).join("\n");
  const relevantSchema = extractRelevantSchema(allSql, schema);
  if (relevantSchema) {
    lines.push("", t("ai.prompt.relatedSchema"), relevantSchema);
  }

  const userPrompt = failedCount > 0
    ? t("ai.prompt.summaryFailQuestion")
    : t("ai.prompt.summaryOkQuestion");

  return {
    label: failedCount > 0 ? t("ai.prompt.labelSummaryError") : t("ai.prompt.labelSummary"),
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
    t("ai.prompt.currentDb", { database: database || t("common.unselected") }),
    t("ai.prompt.elapsed", { elapsed: result.elapsedMs }),
    t("ai.prompt.resultSize", {
      rows: result.rows.length,
      cols: result.columns.length,
      truncated: result.truncated ? t("ai.prompt.truncatedLong") : "",
    }),
  ];

  if (result.rowsAffected !== null) {
    lines.push(t("ai.prompt.rowsAffected", { count: result.rowsAffected }));
  }

  lines.push("", t("ai.prompt.executedSql"), "```sql", truncate(sql.trim(), MAX_SQL_CHARS), "```");

  if (result.columns.length > 0) {
    lines.push("", t("ai.prompt.columnStats"));
    result.columns.forEach((col, index) => {
      lines.push(summarizeColumn(index, col.name, col.typeName, result.rows));
    });

    if (aiSettings.allowSendRows && aiSettings.maxSampleRows > 0 && result.rows.length > 0) {
      const sampleCount = Math.min(aiSettings.maxSampleRows, result.rows.length);
      lines.push(
        "",
        t("ai.prompt.sampleData", { sample: sampleCount, total: result.rows.length }),
        buildMarkdownTable(result, sampleCount),
      );
    } else if (!aiSettings.allowSendRows) {
      lines.push("", t("ai.prompt.sampleRedacted"));
    }
  }

  const relevantSchema = extractRelevantSchema(sql, schema);
  if (relevantSchema) {
    lines.push("", t("ai.prompt.relatedSchema"), relevantSchema);
  }

  return {
    label: t("ai.prompt.labelResult"),
    contextText: lines.join("\n"),
    userPrompt: t("ai.prompt.resultQuestion"),
  };
}

export function buildSqlOptimizePrompt(
  database: string,
  sql: string,
  schema: Record<string, string[]>,
  error: DbError | null,
): { label: string; contextText: string; userPrompt: string } {
  const lines: string[] = [
    t("ai.prompt.currentDb", { database: database || t("common.unselected") }),
    "",
    t("ai.prompt.currentSql"),
    "```sql",
    truncate(sql.trim(), MAX_SQL_CHARS),
    "```",
  ];
  if (error) {
    lines.push("", `${t("ai.prompt.execError")}\n${error.code ? `[${error.code}] ` : ""}${error.message}`);
  }
  const relevantSchema = extractRelevantSchema(sql, schema);
  if (relevantSchema) {
    lines.push("", t("ai.prompt.relatedSchema"), relevantSchema);
  }
  return {
    label: error ? t("ai.prompt.labelSqlError") : t("ai.prompt.labelSqlOptimize"),
    contextText: lines.join("\n"),
    userPrompt: error ? t("ai.prompt.sqlErrorQuestion") : t("ai.prompt.sqlOptimizeQuestion"),
  };
}
