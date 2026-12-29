/** Mirrors the serde structs in `src-tauri/src/db/mod.rs` (all `rename_all = "camelCase"`). */

export type Cell = string | number | boolean | null;

export interface ResultColumn {
  name: string;
  /** Wire type name, e.g. `BIGINT UNSIGNED` or `VARCHAR`. */
  typeName: string;
}

export interface QueryResult {
  columns: ResultColumn[];
  rows: Cell[][];
  truncated: boolean;
  /** Only reported for statements that return no result set. */
  rowsAffected: number | null;
  lastInsertId: string | null;
  elapsedMs: number;
}

export interface TablePage {
  columns: ResultColumn[];
  rows: Cell[][];
  /** A string when the count does not fit a JS number. */
  totalRows: number | string;
  elapsedMs: number;
  sql: string;
}

export interface TableMeta {
  /** `BASE TABLE` or `VIEW`. */
  kind: string;
  comment: string | null;
}

/** One column written by a grid edit; `null` stores SQL NULL. */
export interface CellChange {
  column: string;
  value: string | null;
}

/** A primary key column and the value identifying one row. */
export interface RowKey {
  column: string;
  value: string;
}

export interface RowEditOutcome {
  /** Rows an `UPDATE` matched, not only those whose values changed. */
  rowsAffected: number;
  lastInsertId: string | null;
}

/** A grid edit either completed, or failed with the error that keeps the editor open. */
export type MutationResult = { ok: true; outcome: RowEditOutcome } | { ok: false; error: DbError };

export type FilterOp =
  | "="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "LIKE"
  | "NOT LIKE"
  | "IS NULL"
  | "IS NOT NULL";

export interface FilterCondition {
  column: string;
  op: FilterOp;
  value: string;
  logic: "AND" | "OR";
}

export interface UpdateCheckOutcome {
  available: boolean;
  currentVersion: string;
  version: string | null;
  notes: string | null;
  source: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export interface AppInfo {
  name: string;
  version: string;
  buildCommit: string;
  buildProfile: string;
  platform: string;
  tauriVersion: string;
  dataDir: string;
}

export type DbType = "mysql" | "mariadb";

export interface SessionInfo {
  sessionId: string;
  serverVersion: string;
  serverKind: DbType;
  databases: string[];
  currentDatabase: string | null;
}

export interface TableInfo {
  name: string;
  /** `BASE TABLE` or `VIEW`. */
  kind: string;
  engine: string | null;
  /** The server's estimate, not an exact count. */
  tableRows: number | null;
  dataLength: number | null;
  updateTime: string | null;
  comment: string | null;
}

export interface TableColumnRef {
  tableName: string;
  columnName: string;
}

export interface ColumnSearchHit {
  tableName: string;
  columnName: string;
  columnType: string;
  comment: string;
}

export interface ColumnInfo {
  name: string;
  ordinal: number;
  defaultValue: string | null;
  nullable: boolean;
  columnType: string;
  key: string;
  extra: string;
  comment: string;
}

export interface IndexInfo {
  name: string;
  unique: boolean;
  /** `BTREE`, `HASH`, `FULLTEXT` or `SPATIAL`. */
  indexType: string;
  /** Ordered columns, including prefix length like `col(10)` when present. */
  columns: string[];
  cardinality: number | null;
  comment: string | null;
}

export type SslMode = "preferred" | "disabled" | "required";

export interface ConnectParams {
  dbType: DbType;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string | null;
  sslMode: SslMode;
}

export interface ConnectionProfile extends ConnectParams {
  id: string;
  name: string;
  savePassword: boolean;
}

export interface DbError {
  message: string;
  /** The database error code (e.g. "1064") when the server reported one. */
  code: string | null;
}

export type SchemaDiffKind = "create" | "alter" | "drop" | "same";

export interface TableDiff {
  name: string;
  kind: SchemaDiffKind;
  statements: string[];
}

export interface SyncExecOutcome {
  ok: boolean;
  error: string | null;
}

export type SqlDumpContent = "both" | "structure" | "data";

export interface PickedFile {
  path: string;
  size: number;
}

export interface ExportProgress {
  tablesDone: number;
  tablesTotal: number;
  currentTable: string;
  rows: number;
}

export interface ExportSummary {
  path: string;
  tables: number;
  rows: number;
  bytes: number;
  elapsedMs: number;
  cancelled: boolean;
}

export interface ImportProgress {
  executed: number;
  failed: number;
  preview: string;
}

export interface ImportSummary {
  executed: number;
  succeeded: number;
  failed: number;
  cancelled: boolean;
  elapsedMs: number;
  errors: string[];
}

export interface CharsetInfo {
  name: string;
  defaultCollation: string;
  collations: string[];
}

export interface DatabaseMeta {
  name: string;
  charset: string | null;
  collation: string | null;
}

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number | null;
}

export interface AiSettings extends AiConfig {
  enabled: boolean;
}

/** A tool call requested by the model, as returned by the backend. */
export interface AiToolCall {
  id: string;
  name: string;
  /** Raw JSON text of the call arguments. */
  arguments: string;
}

/** OpenAI wire shape for echoing an assistant's tool calls back. */
export interface AiToolCallRef {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AiUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export type AiStreamEvent =
  | { kind: "reasoning"; delta: string }
  | { kind: "content"; delta: string }
  | { kind: "toolCall"; index: number; name: string };

export interface AiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  /** Thinking text returned by reasoning models (e.g. DeepSeek thinking mode). */
  reasoningContent?: string | null;
  /** Set on `tool` messages: the id of the tool call being answered. */
  toolCallId?: string;
  /** Echoed back on assistant messages that requested tool calls. */
  toolCalls?: AiToolCallRef[];
}

export interface AiChatResult {
  content: string | null;
  reasoningContent: string | null;
  toolCalls: AiToolCall[];
  finishReason: string | null;
  usage: AiUsage | null;
}

export interface SqlBatchRow {
  sql: string;
  info: string;
  elapsedMs: number;
  failed: boolean;
}
