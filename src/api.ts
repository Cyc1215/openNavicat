import { invoke } from "@tauri-apps/api/core";
import type {
  ColumnInfo,
  ConnectParams,
  DbError,
  IndexInfo,
  QueryResult,
  SessionInfo,
  SyncExecOutcome,
  TableColumnRef,
  TableDiff,
  TableInfo,
  TablePage,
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
  ) => invoke<TablePage>("fetch_table_page", { sessionId, database, table, offset, limit }),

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
};
