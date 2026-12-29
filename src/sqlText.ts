// Rendering cells as MySQL text: identifiers and literals for SQL previews and the clipboard.
import type { Cell, ResultColumn } from "./types";

export const NUMERIC_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT|YEAR|BIT|FLOAT|DOUBLE|DECIMAL)( UNSIGNED)?$/;
const NUMBER_LITERAL = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

export function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

export function escapeSqlString(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\0/g, "\\0")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\x1a/g, "\\Z");
}

export function formatSqlValue(value: Cell, column: ResultColumn): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (NUMERIC_TYPE.test(column.typeName) && NUMBER_LITERAL.test(value.trim())) {
    return value.trim();
  }
  return `'${escapeSqlString(value)}'`;
}
