/**
 * Agent harness for AI Query, adopting patterns from OpenCode & DeepSeek harnesses:
 * - SSE streaming with live `reasoning_content` and `content` callbacks
 * - `reasoning_content` echo-back on assistant tool-call messages (required by
 *   DeepSeek thinking mode in multi-turn tool loops)
 * - Compact up-front table index injection for small/medium databases
 * - High-leverage read-only DB toolset (`search_tables`, `search_columns`,
 *   batched `describe_tables`, `sample_rows`, capped `execute_sql`)
 * - Strict tool-argument parse error feedback + doom-loop detection
 * - Older tool-output pruning to keep long sessions lean
 * - Graceful synthesis round when the round budget is exhausted
 */

import { api, toDbError } from "../api";
import { getLocale, t } from "../i18n";
import type {
  AiChatResult,
  AiMessage,
  AiSettings,
  AiStreamEvent,
  AiToolCall,
  AiToolCallRef,
  AiUsage,
  DbType,
  QueryResult,
  TableInfo,
} from "../types";
import { extractSql, isReadOnlyQuery } from "./sqlGuard";

export const MAX_AGENT_ROUNDS = 15;
const SCHEMA_INDEX_THRESHOLD = 60;
const MAX_TOOL_RESULT_ROWS = 50;
const MAX_SAMPLE_ROWS = 10;
const MAX_CELL_CHARS = 200;
const MAX_TABLES = 200;
const MAX_SEARCH_NAMES = 8;
const PRUNE_CHAR_BUDGET = 48_000;
const DOOM_LOOP_WARN_AT = 2;
const DOOM_LOOP_STOP_AT = 3;

export type RunOutcome = {
  results: QueryResult[];
  error: { message: string; code: string | null } | null;
};

export type AgentStepType =
  | "think"
  | "search_tables"
  | "search_columns"
  | "describe_table"
  | "sample_rows"
  | "execute_sql";

export interface AgentStep {
  id: number;
  type: AgentStepType;
  status: "running" | "done" | "error";
  title: string;
  detail?: string;
  /** Thinking / reasoning text generated during this step (for `think` steps). */
  reasoning?: string;
  error?: string;
  sql?: string;
  /** Full result set of a successful `execute_sql` / `sample_rows` step. */
  result?: QueryResult;
}

export interface AgentTurnMemory {
  request: string;
  sql: string | null;
  answer: string | null;
  tablesUsed: string[];
}

export interface AgentOutcome {
  answer: string | null;
  sql: string | null;
  lastResult: QueryResult | null;
  tablesUsed: string[];
  usage: AiUsage | null;
  compacted: boolean;
  error: string | null;
  stopped: boolean;
}

export interface AgentStreamState {
  content: string;
  round: number;
}

export interface AgentContext {
  request: string;
  sessionId: string;
  database: string;
  dbType: DbType;
  aiSettings: AiSettings;
  /** Earlier finished turns from this database context. */
  history?: AgentTurnMemory[];
  runSql: (sql: string) => Promise<RunOutcome>;
  onSteps: (steps: AgentStep[]) => void;
  onStream?: (stream: AgentStreamState) => void;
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
        "Find tables in the current database matching one or more space-separated keywords (scored against table names and comments). Omit keyword to list tables (capped). Returns name, comment, kind (BASE TABLE or VIEW), and approxRows.",
      parameters: {
        type: "object",
        properties: {
          keyword: {
            type: "string",
            description: 'One or more keywords separated by spaces, e.g. "order 订单".',
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_columns",
      description:
        "Search column names and column comments across ALL tables in the current database. Use this when you don't know which table holds a concept like 'mobile', 'refund', 'status', or '手机号'.",
      parameters: {
        type: "object",
        properties: {
          keyword: {
            type: "string",
            description: "One or more space-separated keywords to match against column name/comment.",
          },
        },
        required: ["keyword"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "describe_tables",
      description:
        "Inspect columns (name, type, nullable, key, default, extra, comment) and indexes for one or more tables in a single call. Always call this for every table you plan to query before writing SQL.",
      parameters: {
        type: "object",
        properties: {
          tables: {
            type: "array",
            items: { type: "string" },
            description: "Exact table names to describe (batch multiple tables together).",
          },
        },
        required: ["tables"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sample_rows",
      description:
        "Fetch a small sample of rows (up to 10) from one table to inspect real value formats, enum/status codes, timestamps, or JSON structures.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Exact table name." },
          limit: {
            type: "integer",
            description: "Number of rows to sample (1-10, default 5).",
          },
        },
        required: ["table"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "execute_sql",
      description:
        "Run ONE read-only SQL statement (SELECT / WITH / SHOW / DESCRIBE / EXPLAIN) against the current database. Returns up to 50 rows to the model (up to 200 rows shown in the UI) with a 30s timeout.",
      parameters: {
        type: "object",
        properties: {
          sql: {
            type: "string",
            description: "A single read-only statement, without a trailing semicolon.",
          },
          purpose: {
            type: "string",
            description: "One short phrase describing what this query checks.",
          },
        },
        required: ["sql"],
      },
    },
  },
];

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

function parseArguments(
  call: AiToolCall,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const raw = (call.arguments ?? "").trim();
  if (!raw) return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, value: parsed as Record<string, unknown> };
    }
    return { ok: false, error: "Arguments must be a JSON object." };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function canonicalCallSignature(name: string, args: Record<string, unknown>): string {
  const sortedKeys = Object.keys(args).sort();
  const normalized: Record<string, unknown> = {};
  for (const k of sortedKeys) normalized[k] = args[k];
  return `${name}:${JSON.stringify(normalized)}`;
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

function formatSchemaIndex(tables: TableInfo[]): string {
  if (tables.length === 0) {
    return "\n\n[Schema index: this database currently has 0 tables.]";
  }
  if (tables.length > SCHEMA_INDEX_THRESHOLD) {
    return `\n\n[Schema index: this database has ${tables.length} tables (too many to list inline). Use search_tables and search_columns to discover relevant tables.]`;
  }
  const lines = tables.map((table) => {
    const comment = table.comment ? ` — ${table.comment.replace(/\s+/g, " ").slice(0, 60)}` : "";
    const rows = typeof table.tableRows === "number" ? ` (~${table.tableRows} rows)` : "";
    const viewTag = table.kind === "VIEW" ? " [VIEW]" : "";
    return `- ${table.name}${viewTag}${rows}${comment}`;
  });
  return `\n\n[Schema index — ${tables.length} tables in this database:\n${lines.join("\n")}\n]`;
}

function buildSystemPrompt(
  dbType: DbType,
  database: string,
  tables: TableInfo[] | null,
): string {
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  const weekday = now.toLocaleDateString(getLocale(), { weekday: "long" });
  const base = t("ai.agentPrompt.system", {
    dialect: dbType === "mariadb" ? "MariaDB" : "MySQL",
    database,
    today,
    weekday,
  });
  return tables ? base + formatSchemaIndex(tables) : base;
}

function buildHistoryMessages(history: AgentTurnMemory[] | undefined): AiMessage[] {
  if (!history || history.length === 0) return [];
  // Keep the most recent 6 finished turns in structured form so follow-up
  // questions ("再按城市分组", "只看昨天的") retain SQL & table context.
  return history.slice(-6).flatMap((turn) => {
    const parts: string[] = [];
    if (turn.tablesUsed.length > 0) {
      parts.push(`[Tables used: ${turn.tablesUsed.join(", ")}]`);
    }
    if (turn.sql) {
      parts.push(`\`\`\`sql\n${turn.sql}\n\`\`\``);
    }
    if (turn.answer) {
      parts.push(turn.answer);
    }
    const content = parts.join("\n\n") || "(no response)";
    return [
      { role: "user" as const, content: turn.request },
      { role: "assistant" as const, content },
    ];
  });
}

function estimateChars(messages: AiMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += (m.content?.length ?? 0) + (m.reasoningContent?.length ?? 0);
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        total += tc.function.name.length + tc.function.arguments.length;
      }
    }
  }
  return total;
}

/**
 * OpenCode-style pruning: when the working context grows large, compact older
 * `execute_sql` / `sample_rows` tool outputs while keeping recent tool calls
 * and all schema descriptions intact.
 */
function pruneMessages(messages: AiMessage[]): boolean {
  if (estimateChars(messages) <= PRUNE_CHAR_BUDGET) return false;
  let pruned = false;
  // Preserve the last 6 messages untouched.
  const cutoff = Math.max(1, messages.length - 6);
  for (let i = 1; i < cutoff; i++) {
    const msg = messages[i];
    if (msg.role === "tool" && msg.content && msg.content.length > 600) {
      try {
        const parsed = JSON.parse(msg.content) as Record<string, unknown>;
        if (Array.isArray(parsed.rows) && parsed.rows.length > 3) {
          msg.content = JSON.stringify({
            pruned: true,
            columns: parsed.columns,
            rowCount: parsed.rowCount,
            sampleRows: parsed.rows.slice(0, 2),
            note: "Earlier result rows pruned to save context.",
          });
          pruned = true;
        }
      } catch {
        // Ignore non-JSON tool messages.
      }
    }
  }
  return pruned;
}

function scoreTable(table: TableInfo, terms: string[]): number {
  const name = table.name.toLowerCase();
  const comment = (table.comment ?? "").toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (name === term) score += 10;
    else if (name.startsWith(term)) score += 6;
    else if (name.includes(term)) score += 4;
    if (comment.includes(term)) score += 3;
  }
  return score;
}

interface ToolRunSideEffects {
  onExecuted: (sql: string, result: QueryResult) => void;
  onTablesUsed: (tables: string[]) => void;
}

async function executeTool(
  ctx: AgentContext,
  call: AiToolCall,
  tablesCache: { current: TableInfo[] | null },
  begin: BeginStep,
  finish: FinishStep,
  effects: ToolRunSideEffects,
  callCounts: Map<string, number>,
): Promise<{ output: string; stopLoop?: boolean }> {
  const parsedArgs = parseArguments(call);
  if (!parsedArgs.ok) {
    const id = begin("think", `${call.name}`);
    finish(id, { status: "error", error: parsedArgs.error });
    return { output: JSON.stringify({ error: parsedArgs.error }) };
  }
  const args = parsedArgs.value;

  const sig = canonicalCallSignature(call.name, args);
  const count = (callCounts.get(sig) ?? 0) + 1;
  callCounts.set(sig, count);
  if (count >= DOOM_LOOP_STOP_AT) {
    return {
      output: JSON.stringify({
        error: "Repeated identical tool call detected multiple times. Stopping loop to synthesize answer.",
      }),
      stopLoop: true,
    };
  }
  const doomWarning =
    count === DOOM_LOOP_WARN_AT
      ? "NOTE: You already ran this exact tool call with the same arguments earlier. Use the previous result or try a different approach."
      : undefined;

  const withWarning = (payload: Record<string, unknown>) =>
    JSON.stringify(doomWarning ? { ...payload, warning: doomWarning } : payload);

  if (call.name === "search_tables") {
    const keyword = typeof args.keyword === "string" ? args.keyword.trim() : "";
    const id = begin(
      "search_tables",
      keyword ? t("aiChat.step.search", { keyword }) : t("aiChat.step.listTables"),
    );
    try {
      if (!tablesCache.current) {
        tablesCache.current = await api.listTables(ctx.sessionId, ctx.database);
      }
      const terms = keyword
        .split(/\s+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const hits =
        terms.length > 0
          ? tablesCache.current
              .map((table) => ({ table, score: scoreTable(table, terms) }))
              .filter((entry) => entry.score > 0)
              .sort((a, b) => b.score - a.score || a.table.name.localeCompare(b.table.name))
              .map((entry) => entry.table)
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
      return {
        output: withWarning({
          total: hits.length,
          truncated: hits.length > MAX_TABLES,
          tables: matched.map((table) => ({
            name: table.name,
            comment: table.comment ?? "",
            kind: table.kind,
            approxRows: table.tableRows,
          })),
        }),
      };
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return { output: JSON.stringify({ error: message }) };
    }
  }

  if (call.name === "search_columns") {
    const keyword = typeof args.keyword === "string" ? args.keyword.trim() : "";
    const id = begin("search_columns", t("aiChat.step.searchColumns", { keyword }));
    try {
      if (!keyword) throw new Error(t("aiChat.tool.missingKeyword"));
      const hits = await api.searchColumns(ctx.sessionId, ctx.database, keyword, 80);
      finish(
        id,
        hits.length === 0
          ? { detail: t("aiChat.step.searchColumnsNone") }
          : { detail: t("aiChat.step.searchColumnsDone", { count: hits.length }) },
      );
      return {
        output: withWarning({
          total: hits.length,
          columns: hits.map((h) => ({
            table: h.tableName,
            column: h.columnName,
            type: h.columnType,
            comment: h.comment || undefined,
          })),
        }),
      };
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return { output: JSON.stringify({ error: message }) };
    }
  }

  // Support both batched `describe_tables({ tables: [...] })` and legacy single `describe_table`.
  if (call.name === "describe_tables" || call.name === "describe_table") {
    const rawTables = Array.isArray(args.tables)
      ? args.tables.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
      : typeof args.table === "string" && args.table.trim()
        ? [args.table.trim()]
        : [];
    const tables = [...new Set(rawTables)].slice(0, 12);
    const id = begin(
      "describe_table",
      t("aiChat.step.describe", { table: tables.join(", ") }),
    );
    try {
      if (tables.length === 0) throw new Error(t("aiChat.tool.missingTable"));
      const described = await Promise.all(
        tables.map(async (table) => {
          const [columns, indexes] = await Promise.all([
            api.listColumns(ctx.sessionId, ctx.database, table),
            api.listIndexes(ctx.sessionId, ctx.database, table),
          ]);
          return {
            table,
            columns: columns.map((column) => ({
              name: column.name,
              type: column.columnType,
              nullable: column.nullable,
              key: column.key || undefined,
              default: column.defaultValue ?? undefined,
              extra: column.extra || undefined,
              comment: column.comment || undefined,
            })),
            indexes: indexes.map((index) => ({
              name: index.name,
              unique: index.unique,
              columns: index.columns,
            })),
          };
        }),
      );
      effects.onTablesUsed(tables);
      const totalCols = described.reduce((sum, item) => sum + item.columns.length, 0);
      finish(id, {
        detail: t("aiChat.step.describeBatchDone", {
          tables: described.length,
          columns: totalCols,
        }),
      });
      return {
        output: withWarning(
          described.length === 1 ? described[0] : { tables: described },
        ),
      };
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return { output: JSON.stringify({ error: message }) };
    }
  }

  if (call.name === "sample_rows") {
    const table = typeof args.table === "string" ? args.table.trim() : "";
    const limitRaw = typeof args.limit === "number" ? Math.floor(args.limit) : 5;
    const limit = Math.max(1, Math.min(MAX_SAMPLE_ROWS, Number.isFinite(limitRaw) ? limitRaw : 5));
    const sql = table ? `SELECT * FROM ${quoteIdent(table)} LIMIT ${limit}` : "";
    const id = begin("sample_rows", t("aiChat.step.sample", { table }), sql || undefined);
    try {
      if (!table) throw new Error(t("aiChat.tool.missingTable"));
      const outcome = await ctx.runSql(sql);
      if (outcome.error) {
        finish(id, { status: "error", error: outcome.error.message });
        return { output: JSON.stringify({ error: outcome.error.message }) };
      }
      const last = outcome.results[outcome.results.length - 1];
      if (!last) {
        const message = t("aiChat.tool.noResult");
        finish(id, { status: "error", error: message });
        return { output: JSON.stringify({ error: message }) };
      }
      effects.onTablesUsed([table]);
      finish(id, {
        detail: t("aiChat.step.executeDone", {
          rows: last.rows.length,
          ms: last.elapsedMs,
        }),
        result: last,
      });
      return {
        output: withWarning({
          table,
          columns: last.columns.map((column) => column.name),
          rowCount: last.rows.length,
          rows: last.rows.slice(0, MAX_SAMPLE_ROWS).map((row) => row.map(truncateCell)),
        }),
      };
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return { output: JSON.stringify({ error: message }) };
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
      return { output: JSON.stringify({ error: message }) };
    }
    try {
      const outcome = await ctx.runSql(sql);
      if (outcome.error) {
        finish(id, { status: "error", error: outcome.error.message });
        return { output: JSON.stringify({ error: outcome.error.message }) };
      }
      const last = outcome.results[outcome.results.length - 1];
      if (!last) {
        const message = t("aiChat.tool.noResult");
        finish(id, { status: "error", error: message });
        return { output: JSON.stringify({ error: message }) };
      }
      effects.onExecuted(sql, last);
      finish(id, {
        detail: t("aiChat.step.executeDone", {
          rows: last.rows.length,
          ms: last.elapsedMs,
        }) + (last.truncated ? " +" : ""),
        result: last,
      });
      return {
        output: withWarning({
          columns: last.columns.map((column) => column.name),
          rowCount: last.rows.length,
          rows: last.rows.slice(0, MAX_TOOL_RESULT_ROWS).map((row) => row.map(truncateCell)),
          truncated: last.truncated || last.rows.length > MAX_TOOL_RESULT_ROWS,
          elapsedMs: last.elapsedMs,
        }),
      };
    } catch (error) {
      const message = toDbError(error).message;
      finish(id, { status: "error", error: message });
      return { output: JSON.stringify({ error: message }) };
    }
  }

  const message = t("aiChat.tool.unknown", { name: call.name });
  return { output: JSON.stringify({ error: message }) };
}

export async function runAgent(ctx: AgentContext): Promise<AgentOutcome> {
  const { signal, aiSettings } = ctx;
  const requestId = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const cancelInflight = () => void api.aiCancel(requestId).catch(() => undefined);
  signal.addEventListener("abort", cancelInflight, { once: true });

  let steps: AgentStep[] = [];
  let nextStepId = 1;
  let lastExecutedSql: string | null = null;
  let lastResult: QueryResult | null = null;
  let lastUsage: AiUsage | null = null;
  let compacted = false;
  const tablesUsed = new Set<string>();
  const tablesCache: { current: TableInfo[] | null } = { current: null };
  const callCounts = new Map<string, number>();

  const publish = () => ctx.onSteps(steps);
  const begin: BeginStep = (type, title, sql) => {
    const id = nextStepId++;
    steps = [...steps, { id, type, status: "running", title, sql }];
    publish();
    return id;
  };
  const patchStep = (id: number, patch: Partial<AgentStep>) => {
    steps = steps.map((step) => (step.id === id ? { ...step, ...patch } : step));
    publish();
  };
  const finish: FinishStep = (id, patch) => {
    steps = steps.map((step) =>
      step.id === id ? { ...step, ...patch, status: patch.status ?? "done" } : step,
    );
    publish();
  };
  const stopped = (): AgentOutcome => {
    steps = steps.map((step) =>
      step.status === "running"
        ? { ...step, status: "done", detail: t("aiChat.stopped") }
        : step,
    );
    publish();
    return {
      answer: null,
      sql: lastExecutedSql,
      lastResult,
      tablesUsed: [...tablesUsed],
      usage: lastUsage,
      compacted,
      error: null,
      stopped: true,
    };
  };

  // Preload table directory once so small/medium databases skip discovery rounds.
  try {
    tablesCache.current = await api.listTables(ctx.sessionId, ctx.database);
  } catch {
    tablesCache.current = null;
  }
  if (signal.aborted) {
    signal.removeEventListener("abort", cancelInflight);
    return stopped();
  }

  const messages: AiMessage[] = [
    { role: "system", content: buildSystemPrompt(ctx.dbType, ctx.database, tablesCache.current) },
    ...buildHistoryMessages(ctx.history),
    { role: "user", content: ctx.request.trim() },
  ];
  const config = {
    baseUrl: aiSettings.baseUrl,
    apiKey: aiSettings.apiKey,
    model: aiSettings.model,
    temperature: 0,
  };

  const callRound = async (
    round: number,
    allowTools: boolean,
    thinkId: number,
  ): Promise<AiChatResult> => {
    let streamReasoning = "";
    let streamContent = "";
    const handleEvent = (event: AiStreamEvent) => {
      if (event.kind === "reasoning") {
        streamReasoning += event.delta;
        patchStep(thinkId, { reasoning: streamReasoning });
      } else if (event.kind === "content") {
        streamContent += event.delta;
        ctx.onStream?.({ content: streamContent, round });
      }
    };
    return api.aiChat(
      config,
      messages,
      allowTools ? TOOLS : undefined,
      requestId,
      handleEvent,
      allowTools ? "auto" : undefined,
    );
  };

  const synthesize = async (round: number, reasonText: string): Promise<AgentOutcome> => {
    messages.push({ role: "user", content: reasonText });
    const thinkId = begin("think", t("aiChat.step.synthesizing"));
    ctx.onStream?.({ content: "", round });
    try {
      const result = await callRound(round, false, thinkId);
      if (result.usage) lastUsage = result.usage;
      finish(thinkId, {
        detail: t("aiChat.step.answered"),
        ...(result.reasoningContent ? { reasoning: result.reasoningContent } : {}),
      });
      return {
        answer: result.content,
        sql: extractSql(result.content ?? "") ?? lastExecutedSql,
        lastResult,
        tablesUsed: [...tablesUsed],
        usage: lastUsage,
        compacted,
        error: null,
        stopped: false,
      };
    } catch (error) {
      if (signal.aborted) return stopped();
      const message = toDbError(error).message;
      finish(thinkId, { status: "error", error: message });
      return {
        answer: null,
        sql: lastExecutedSql,
        lastResult,
        tablesUsed: [...tablesUsed],
        usage: lastUsage,
        compacted,
        error: message,
        stopped: false,
      };
    }
  };

  try {
    for (let round = 1; round <= MAX_AGENT_ROUNDS; round++) {
      if (signal.aborted) return stopped();
      if (pruneMessages(messages)) compacted = true;

      const thinkId = begin("think", t("aiChat.step.thinking", { round }));
      ctx.onStream?.({ content: "", round });

      let result: AiChatResult;
      try {
        result = await callRound(round, true, thinkId);
      } catch (error) {
        if (signal.aborted) return stopped();
        const message = toDbError(error).message;
        finish(thinkId, { status: "error", error: message });
        return {
          answer: null,
          sql: lastExecutedSql,
          lastResult,
          tablesUsed: [...tablesUsed],
          usage: lastUsage,
          compacted,
          error: message,
          stopped: false,
        };
      }
      if (signal.aborted) return stopped();
      if (result.usage) lastUsage = result.usage;

      if (result.toolCalls.length === 0) {
        finish(thinkId, {
          detail: t("aiChat.step.answered"),
          ...(result.reasoningContent ? { reasoning: result.reasoningContent } : {}),
        });
        return {
          answer: result.content,
          sql: extractSql(result.content ?? "") ?? lastExecutedSql,
          lastResult,
          tablesUsed: [...tablesUsed],
          usage: lastUsage,
          compacted,
          error: null,
          stopped: false,
        };
      }

      finish(thinkId, {
        detail: t("aiChat.step.toolCalls", { count: result.toolCalls.length }),
        ...(result.reasoningContent ? { reasoning: result.reasoningContent } : {}),
      });

      const refs = result.toolCalls.map(toToolCallRef);
      messages.push({
        role: "assistant",
        content: result.content ?? null,
        // Crucial for DeepSeek thinking-mode multi-turn tool calling!
        ...(result.reasoningContent ? { reasoningContent: result.reasoningContent } : {}),
        toolCalls: refs,
      });

      let forceSynthesize = false;
      for (let index = 0; index < result.toolCalls.length; index++) {
        if (signal.aborted) return stopped();
        const { output, stopLoop } = await executeTool(
          ctx,
          result.toolCalls[index],
          tablesCache,
          begin,
          finish,
          {
            onExecuted: (sql, queryResult) => {
              lastExecutedSql = sql;
              lastResult = queryResult;
            },
            onTablesUsed: (names) => {
              for (const name of names) tablesUsed.add(name);
            },
          },
          callCounts,
        );
        messages.push({ role: "tool", toolCallId: refs[index].id, content: output });
        if (stopLoop) forceSynthesize = true;
      }

      if (forceSynthesize) {
        return await synthesize(round + 1, t("ai.agentPrompt.doomStop"));
      }
      if (round === MAX_AGENT_ROUNDS) {
        return await synthesize(round + 1, t("ai.agentPrompt.roundLimit"));
      }
    }
  } finally {
    signal.removeEventListener("abort", cancelInflight);
  }

  return {
    answer: null,
    sql: lastExecutedSql,
    lastResult,
    tablesUsed: [...tablesUsed],
    usage: lastUsage,
    compacted,
    error: t("aiChat.maxRounds", { count: MAX_AGENT_ROUNDS }),
    stopped: false,
  };
}
