import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AiChatResult,
  AiConfig,
  AiMessage,
  AiStreamEvent,
  AppInfo,
  CellChange,
  CharsetInfo,
  ColumnSearchHit,
  DatabaseMeta,
  FilterCondition,
  ColumnInfo,
  ConnectParams,
  DbError,
  ExportProgress,
  ExportSummary,
  ImportProgress,
  ImportSummary,
  IndexInfo,
  PickedFile,
  QueryResult,
  RowEditOutcome,
  RowKey,
  SessionInfo,
  SqlDumpContent,
  SyncExecOutcome,
  TableColumnRef,
  TableDiff,
  TableInfo,
  TableMeta,
  TablePage,
  UpdateCheckOutcome,
  UpdateProgress,
} from "./types";

/** A rejected `invoke()` carries whatever the command returned as its error. */
export function toDbError(error: unknown): DbError {
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message, code } = error as DbError;
    return { message: String(message), code: typeof code === "string" ? code : null };
  }
  return { message: typeof error === "string" ? error : String(error), code: null };
}

export const api = {
  connect: (params: ConnectParams) => invoke<SessionInfo>("connect_mysql", { params }),
  testConnection: (params: ConnectParams) =>
    invoke<string>("test_connection", { params }),
  disconnect: (sessionId: string) => invoke<void>("disconnect", { sessionId }),

  listDatabases: (sessionId: string) =>
    invoke<string[]>("list_databases", { sessionId }),

  listTables: (sessionId: string, database: string) =>
    invoke<TableInfo[]>("list_tables", { sessionId, database }),

  listColumns: (sessionId: string, database: string, table: string) =>
    invoke<ColumnInfo[]>("list_columns", { sessionId, database, table }),

  listDatabaseColumns: (sessionId: string, database: string) =>
    invoke<TableColumnRef[]>("list_database_columns", { sessionId, database }),

  searchColumns: (sessionId: string, database: string, keyword: string, limit = 80) =>
    invoke<ColumnSearchHit[]>("search_columns", { sessionId, database, keyword, limit }),

  listIndexes: (sessionId: string, database: string, table: string) =>
    invoke<IndexInfo[]>("list_indexes", { sessionId, database, table }),

  fetchTablePage: (
    sessionId: string,
    database: string,
    table: string,
    offset: number,
    limit: number,
    filters: FilterCondition[] = [],
  ) => invoke<TablePage>("fetch_table_page", { sessionId, database, table, offset, limit, filters }),

  runSql: (sessionId: string, sql: string, database?: string | null) =>
    invoke<QueryResult>("run_sql", { sessionId, sql, database: database ?? null }),

  getTableMeta: (sessionId: string, database: string, table: string) =>
    invoke<TableMeta>("get_table_meta", { sessionId, database, table }),

  updateTableRow: (
    sessionId: string,
    database: string,
    table: string,
    changes: CellChange[],
    keys: RowKey[],
  ) =>
    invoke<RowEditOutcome>("update_table_row", {
      sessionId,
      database,
      table,
      changes,
      keys,
    }),

  insertTableRow: (sessionId: string, database: string, table: string, values: CellChange[]) =>
    invoke<RowEditOutcome>("insert_table_row", { sessionId, database, table, values }),

  deleteTableRows: (sessionId: string, database: string, table: string, rows: RowKey[][]) =>
    invoke<RowEditOutcome>("delete_table_rows", { sessionId, database, table, rows }),

  runAiSql: (
    sessionId: string,
    sql: string,
    database?: string | null,
    maxRows = 200,
    timeoutSecs = 30,
  ) =>
    invoke<QueryResult>("run_ai_sql", {
      sessionId,
      sql,
      database: database ?? null,
      maxRows,
      timeoutSecs,
    }),

  listDatabasesForParams: (params: ConnectParams) =>
    invoke<string[]>("list_databases_for_params", { params }),

  compareSchema: (
    sourceParams: ConnectParams,
    sourceDatabase: string,
    targetParams: ConnectParams,
    targetDatabase: string,
  ) =>
    invoke<TableDiff[]>("compare_schema", {
      sourceParams,
      sourceDatabase,
      targetParams,
      targetDatabase,
    }),

  executeSchemaSync: (targetParams: ConnectParams, targetDatabase: string, statements: string[]) =>
    invoke<SyncExecOutcome[]>("execute_schema_sync", {
      targetParams,
      targetDatabase,
      statements,
    }),

  openStructureSyncWindow: () => invoke<void>("open_structure_sync_window"),
  closeStructureSyncWindow: () => invoke<void>("close_structure_sync_window"),

  openAiChatWindow: () => invoke<void>("open_ai_chat_window"),
  closeAiChatWindow: () => invoke<void>("close_ai_chat_window"),

  pickSqlSavePath: (defaultName: string) =>
    invoke<string | null>("pick_sql_save_path", { defaultName }),
  pickSqlFile: () => invoke<PickedFile | null>("pick_sql_file"),

  exportSqlFile: (
    params: {
      sessionId: string;
      database: string;
      table: string | null;
      content: SqlDumpContent;
      dropIfExists: boolean;
      path: string;
      taskId: string;
    },
    onProgress: (progress: ExportProgress) => void,
  ) => {
    const channel = new Channel<ExportProgress>();
    channel.onmessage = onProgress;
    return invoke<ExportSummary>("export_sql_file", { ...params, progress: channel });
  },

  runSqlFile: (
    params: {
      sessionId: string;
      database: string;
      path: string;
      continueOnError: boolean;
      ignoreForeignKeys: boolean;
      taskId: string;
    },
    onProgress: (progress: ImportProgress) => void,
  ) => {
    const channel = new Channel<ImportProgress>();
    channel.onmessage = onProgress;
    return invoke<ImportSummary>("run_sql_file", { ...params, progress: channel });
  },

  cancelSqlTransfer: (taskId: string) =>
    invoke<void>("cancel_sql_transfer", { taskId }),

  listCharsets: (sessionId: string) =>
    invoke<CharsetInfo[]>("list_charsets", { sessionId }),

  getDatabaseInfo: (sessionId: string, database: string) =>
    invoke<DatabaseMeta>("get_database_info", { sessionId, database }),

  createDatabase: (
    sessionId: string,
    name: string,
    charset: string | null,
    collation: string | null,
  ) => invoke<void>("create_database", { sessionId, name, charset, collation }),

  alterDatabase: (
    sessionId: string,
    name: string,
    charset: string | null,
    collation: string | null,
  ) => invoke<void>("alter_database", { sessionId, name, charset, collation }),

  dropDatabase: (sessionId: string, name: string) =>
    invoke<void>("drop_database", { sessionId, name }),

  renameTable: (sessionId: string, database: string, table: string, newName: string) =>
    invoke<void>("rename_table", { sessionId, database, table, newName }),

  emptyTable: (sessionId: string, database: string, table: string) =>
    invoke<void>("empty_table", { sessionId, database, table }),

  truncateTable: (sessionId: string, database: string, table: string) =>
    invoke<void>("truncate_table", { sessionId, database, table }),

  dropTable: (sessionId: string, database: string, table: string, isView: boolean) =>
    invoke<void>("drop_table", { sessionId, database, table, isView }),

  duplicateTable: (
    sessionId: string,
    database: string,
    sourceTable: string,
    newTable: string,
    includeData: boolean,
  ) => invoke<void>("duplicate_table", { sessionId, database, sourceTable, newTable, includeData }),

  checkUpdate: (source: string) =>
    invoke<UpdateCheckOutcome>("check_update", { source }),

  installUpdate: (onProgress: (progress: UpdateProgress) => void) => {
    const channel = new Channel<UpdateProgress>();
    channel.onmessage = onProgress;
    return invoke<void>("install_update", { channel });
  },

  aiChat: (
    config: AiConfig,
    messages: AiMessage[],
    tools: unknown,
    requestId: string,
    onEvent?: (event: AiStreamEvent) => void,
    toolChoice?: unknown,
  ) => {
    const channel = new Channel<AiStreamEvent>();
    if (onEvent) channel.onmessage = onEvent;
    return invoke<AiChatResult>("ai_chat", {
      config,
      messages,
      tools,
      toolChoice: toolChoice ?? null,
      requestId,
      onEvent: channel,
    });
  },

  aiCancel: (requestId: string) => invoke<void>("ai_cancel", { requestId }),

  aiTestConnection: (config: AiConfig) =>
    invoke<string>("ai_test_connection", { config }),

  setLocale: (locale: string) => invoke<void>("set_locale", { locale }),
  getAppInfo: () => invoke<AppInfo>("get_app_info"),
  openDataDir: () => invoke<void>("open_data_dir"),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
};
