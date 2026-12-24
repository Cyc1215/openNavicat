import { Channel, invoke } from "@tauri-apps/api/core";
import type {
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
  SessionInfo,
  SqlDumpContent,
  SyncExecOutcome,
  TableColumnRef,
  TableDiff,
  TableInfo,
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

  listTables: (sessionId: string, database: string) =>
    invoke<TableInfo[]>("list_tables", { sessionId, database }),

  listColumns: (sessionId: string, database: string, table: string) =>
    invoke<ColumnInfo[]>("list_columns", { sessionId, database, table }),

  listDatabaseColumns: (sessionId: string, database: string) =>
    invoke<TableColumnRef[]>("list_database_columns", { sessionId, database }),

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

  checkUpdate: (source: string) =>
    invoke<UpdateCheckOutcome>("check_update", { source }),

  installUpdate: (onProgress: (progress: UpdateProgress) => void) => {
    const channel = new Channel<UpdateProgress>();
    channel.onmessage = onProgress;
    return invoke<void>("install_update", { channel });
  },
};
