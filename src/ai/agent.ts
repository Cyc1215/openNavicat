/**
 * Agent loop for the query tab: the model is given three tools (search tables,
 * describe a table, run read-only SQL) and keeps calling them until it can
 * answer the user's request. Orchestration lives here; the Rust side only
 * transports one `ai_chat` round at a time.
 */

import { api, toDbError } from "../api";
import { getLocale, t } from "../i18n";
import type {
  AiChatResult,
  AiMessage,
  AiSettings,
  AiToolCall,
  AiToolCallRef,
  DbType,
  QueryResult,
  TableInfo,
} from "../types";
import { extractSql, isReadOnlyQuery } from "./sqlGuard";

export const MAX_AGENT_ROUNDS = 8;
const MAX_TOOL_RESULT_ROWS = 50;
const MAX_CELL_CHARS = 200;
const MAX_TABLES = 300;
const MAX_SEARCH_NAMES = 8;

/** What `SqlTabPane.runSql` hands back so tool results can be fed to the model. */
export type RunOutcome = {
  results: QueryResult[];
  error: { message: string; code: string | null } | null;
};

export type AgentStepType = "think" | "search_tables" | "describe_table" | "execute_sql";

export interface AgentStep {
  id: number;
  type: AgentStepType;
  status: "running" | "done" | "error";
  title: string;
  detail?: string;
  error?: string;
  sql?: string;
  /** Full result set of a successful `execute_sql` step, for the UI to render. */
  result?: QueryResult;
}

export interface AgentOutcome {
  answer: string | null;
  sql: string | null;
  error: string | null;
  stopped: boolean;
}

export interface AgentContext {
  request: string;
  sessionId: string;
  database: string;
  dbType: DbType;
  aiSettings: AiSettings;
  /** Earlier turns of the conversation (user questions and final answers only). */
  history?: AiMessage[];
  runSql: (sql: string) => Promise<RunOutcome>;
  onSteps: (steps: AgentStep[]) => void;
  signal: AbortSignal;
}

type BeginStep = (type: AgentStepType, title: string, sql?: string) => number;
type FinishStep = (id: number, patch: Partial<AgentStep>) => void;

const TOOLS = [
  {
    type: "function",
    function: {
      name: "search_tables",
      description:
        "Find tables of the current database whose name or comment contains the keyword (case-insensitive substring). Omit the keyword to list every table (capped). Returns name, comment, kind (BASE TABLE or VIEW) and an approximate row count.",
      parameters: {
        type: "object",
        properties: {
          keyword: {
            type: "string",
            description: 'Substring to match against table names and comments, e.g. "订单" or "order".',
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "describe_table",
      description:
        "Return the columns (name, type, nullable, key, comment) and indexes of one table. Call it for every table you plan to query before writing SQL.",
      parameters: {
        type: "object",
        properties: { table: { type: "string", description: "Exact table name." } },
        required: ["table"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "execute_sql",
      description:
        "Run ONE read-only SQL statement (SELECT / SHOW / DESCRIBE / EXPLAIN) against the current database and return up to 50 rows. Anything else is rejected with an error.",
      parameters: {
        type: "object",
        properties: {
          sql: { type: "string", description: "A single read-only statement, without a trailing semicolon." },
          purpose: { type: "string", description: "One short sentence on what this query checks." },
        },
        required: ["sql"],
      },
    },
  },
];

function parseArguments(call: AiToolCall): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(call.arguments || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toToolCallRef(call: AiToolCall, index: number): AiToolCallRef {
  return {
    id: call.id || `call_${index}`,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  };
}

function truncateCell(cell: QueryResult["rows"][number][number]): QueryResult["rows"][number][number] {
  if (typeof cell === "string" && cell.length > MAX_CELL_CHARS) {
    return `${cell.slice(0, MAX_CELL_CHARS)}…`;
  }
  return cell;
}

function buildSystemPrompt(dbType: DbType, database: string): string {
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  const weekday = now.toLocaleDateString(getLocale(), { weekday: "long" });
  return t("ai.agentPrompt.system", {
    dialect: dbType === "mariadb" ? "MariaDB" : "MySQL",
    database,
    today,
    weekday,
  });
}

async function executeTool(
  ctx: AgentContext,
  call: AiToolCall,
  tablesCache: { current: TableInfo[] | null },
  begin: BeginStep,
  finish: FinishStep,
  onExecuted: (sql: string) => void,
): Promise<string> {
  const args = parseArguments(call);

  if (call.name === "search_tables") {
    const keyword = typeof args.keyword === "string" ? args.keyword.trim() : "";
    const id = begin(
      "search_tables",
      keyword
        ? t("aiChat.step.search", { keyword })
        : t("aiChat.step.listTables"),
    );
    try {
      if (!tablesCache.current) {
        tablesCache.current = await api.listTables(ctx.sessionId, ctx.database);
      }
      const needle = keyword.toLowerCase();
      const hits = needle
        ? tablesCache.current.filter(
            (table) =>
              table.name.toLowerCase().includes(needle) ||
              (table.comment ?? "").toLowerCase().includes(needle),
          )
        : tablesCache.current;
      const matched = hits.slice(0, MAX_TABLES);
      const shown = matched.slice(0, MAX_SEARCH_NAMES).map((table) => table.name).join(", ");
      finish(
        id,
        hits.length === 0
          ? { detail: t("aiChat.step.searchNone") }
          : {
              detail: t("aiChat.step.searchDone", {
                count: hits.length,
                tables: shown + (hits.length > MAX_SEARCH_NAMES ? " …" : ""),
              }),
            },
      );
      return JSON.stringify({
        total: hits.length,
        truncated: hits.length > MAX_TABLES,
        tables: matched.map((table) => ({
          name: table.name,
          comment: table.comment ?? "",
          kind: table.kind,
          approxRows: table.tableRows,
        })),
      });
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return JSON.stringify({ error: message });
    }
  }

  if (call.name === "describe_table") {
    const table = typeof args.table === "string" ? args.table.trim() : "";
    const id = begin("describe_table", t("aiChat.step.describe", { table }));
    try {
      if (!table) throw new Error(t("aiChat.tool.missingTable"));
      const [columns, indexes] = await Promise.all([
        api.listColumns(ctx.sessionId, ctx.database, table),
        api.listIndexes(ctx.sessionId, ctx.database, table),
      ]);
      finish(id, { detail: t("aiChat.step.describeDone", { count: columns.length }) });
      return JSON.stringify({
        table,
        columns: columns.map((column) => ({
          name: column.name,
          type: column.columnType,
          nullable: column.nullable,
          key: column.key || undefined,
          comment: column.comment || undefined,
        })),
        indexes: indexes.map((index) => ({
          name: index.name,
          unique: index.unique,
          columns: index.columns,
        })),
      });
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return JSON.stringify({ error: message });
    }
  }

  if (call.name === "execute_sql") {
    const sql = typeof args.sql === "string" ? args.sql.trim() : "";
    const purpose = typeof args.purpose === "string" ? args.purpose.trim() : "";
    const id = begin(
      "execute_sql",
      purpose ? t("aiChat.step.executeWith", { purpose }) : t("aiChat.step.execute"),
      sql,
    );
    if (!isReadOnlyQuery(sql)) {
      const message = t("aiChat.tool.notReadOnly");
      finish(id, { status: "error", error: message });
      return JSON.stringify({ error: message });
    }
    try {
      const outcome = await ctx.runSql(sql);
      if (outcome.error) {
        finish(id, { status: "error", error: outcome.error.message });
        return JSON.stringify({ error: outcome.error.message });
      }
      const last = outcome.results[outcome.results.length - 1];
      if (!last) {
        const message = t("aiChat.tool.noResult");
        finish(id, { status: "error", error: message });
        return JSON.stringify({ error: message });
      }
      onExecuted(sql);
      finish(id, {
        detail: t("aiChat.step.executeDone", {
          rows: last.rows.length,
          ms: last.elapsedMs,
        }),
        result: last,
      });
      return JSON.stringify({
        columns: last.columns.map((column) => column.name),
        rowCount: last.rows.length,
        rows: last.rows.slice(0, MAX_TOOL_RESULT_ROWS).map((row) => row.map(truncateCell)),
        truncated: last.rows.length > MAX_TOOL_RESULT_ROWS,
        elapsedMs: last.elapsedMs,
      });
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return JSON.stringify({ error: message });
    }
  }

  const message = t("aiChat.tool.unknown", { name: call.name });
  return JSON.stringify({ error: message });
}

export async function runAgent(ctx: AgentContext): Promise<AgentOutcome> {
  const { signal, aiSettings } = ctx;
  const requestId = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const cancelInflight = () => void api.aiCancel(requestId).catch(() => undefined);
  signal.addEventListener("abort", cancelInflight, { once: true });

  let steps: AgentStep[] = [];
  let nextStepId = 1;
  let lastExecutedSql: string | null = null;
  const tablesCache: { current: TableInfo[] | null } = { current: null };

  const publish = () => ctx.onSteps(steps);
  const begin: BeginStep = (type, title, sql) => {
    const id = nextStepId++;
    steps = [...steps, { id, type, status: "running", title, sql }];
    publish();
    return id;
  };
  const finish: FinishStep = (id, patch) => {
    steps = steps.map((step) =>
      step.id === id ? { ...step, ...patch, status: patch.status ?? "done" } : step,
    );
    publish();
  };
  const stopped = (): AgentOutcome => {
    // Close out any step still spinning so the timeline does not look alive.
    steps = steps.map((step) =>
      step.status === "running"
        ? { ...step, status: "done", detail: t("aiChat.stopped") }
        : step,
    );
    publish();
    return { answer: null, sql: lastExecutedSql, error: null, stopped: true };
  };

  const messages: AiMessage[] = [
    { role: "system", content: buildSystemPrompt(ctx.dbType, ctx.database) },
    ...(ctx.history ?? []),
    { role: "user", content: ctx.request.trim() },
  ];
  const config = {
    baseUrl: aiSettings.baseUrl,
    apiKey: aiSettings.apiKey,
    model: aiSettings.model,
    temperature: 0,
  };

  try {
    for (let round = 1; round <= MAX_AGENT_ROUNDS; round++) {
      if (signal.aborted) return stopped();
      const thinkId = begin("think", t("aiChat.step.thinking", { round }));

      let result: AiChatResult;
      try {
        result = await api.aiChat(config, messages, TOOLS, requestId);
      } catch (error) {
        if (signal.aborted) return stopped();
        const message = toDbError(error).message;
        finish(thinkId, { status: "error", error: message });
        return { answer: null, sql: lastExecutedSql, error: message, stopped: false };
      }
      if (signal.aborted) return stopped();

      if (result.toolCalls.length === 0) {
        finish(thinkId, { detail: t("aiChat.step.answered") });
        return {
          answer: result.content,
          sql: extractSql(result.content ?? ""),
          error: null,
          stopped: false,
        };
      }

      finish(thinkId, {
        detail: t("aiChat.step.toolCalls", { count: result.toolCalls.length }),
      });
      const refs = result.toolCalls.map(toToolCallRef);
      messages.push({ role: "assistant", content: result.content ?? null, toolCalls: refs });

      if (round === MAX_AGENT_ROUNDS) break;

      for (let index = 0; index < result.toolCalls.length; index++) {
        if (signal.aborted) return stopped();
        const output = await executeTool(
          ctx,
          result.toolCalls[index],
          tablesCache,
          begin,
          finish,
          (sql) => {
            lastExecutedSql = sql;
          },
        );
        messages.push({ role: "tool", toolCallId: refs[index].id, content: output });
      }
    }
  } finally {
    signal.removeEventListener("abort", cancelInflight);
  }

  return {
    answer: null,
    sql: lastExecutedSql,
    error: t("aiChat.maxRounds", { count: MAX_AGENT_ROUNDS }),
    stopped: false,
  };
}
