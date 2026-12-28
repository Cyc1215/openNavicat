import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { api, toDbError } from "../api";
import {
  runAgent,
  type AgentStep,
  type AgentTurnMemory,
  type RunOutcome,
} from "../ai/agent";
import {
  emitOpenSettings,
  emitReady,
  listenForContext,
  type AiChatContext,
} from "../ai/bridge";
import { useI18n } from "../i18n";
import { applySettings, loadSettings } from "../settings";
import type { AiSettings, AiUsage, DbType, QueryResult } from "../types";
import MarkdownView from "./MarkdownView";
import ResultGrid from "./ResultGrid";
import SqlCodeBlock from "./SqlCodeBlock";

const STEP_ICONS: Record<AgentStep["type"], string> = {
  think: "✦",
  search_tables: "⌕",
  search_columns: "▤",
  describe_table: "▦",
  sample_rows: "◫",
  execute_sql: "▶",
};

interface Turn {
  id: number;
  request: string;
  status: "running" | "done" | "error" | "stopped";
  steps: AgentStep[];
  streamContent: string;
  answer: string | null;
  sql: string | null;
  lastResult: QueryResult | null;
  tablesUsed: string[];
  usage: AiUsage | null;
  compacted: boolean;
  error: string | null;
  profileId: string;
  connectionName: string;
  database: string;
  dbType: DbType;
}

type Selection = { profileId: string | null; database: string };

function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export default function AiChatWindow() {
  const { t } = useI18n();
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadSettings().ai);
  const [context, setContext] = useState<AiChatContext | null>(null);
  const [selection, setSelection] = useState<Selection>({ profileId: null, database: "" });
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [running, setRunning] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState<Set<number>>(new Set());
  const [expandedStepReasonings, setExpandedStepReasonings] = useState<Set<string>>(new Set());
  const [openStepResults, setOpenStepResults] = useState<Set<string>>(new Set());
  const [collapsedMainResults, setCollapsedMainResults] = useState<Set<number>>(new Set());

  const aliveRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const nextTurnId = useRef(1);
  // Set once the user picks a connection/database here; cleared when the
  // selection is re-synced with the main window.
  const dirtyRef = useRef(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottomRef = useRef(true);
  const lastTurnCountRef = useRef(0);

  const connection =
    context?.connections.find((item) => item.profileId === selection.profileId) ?? null;
  const database =
    connection?.databases.includes(selection.database)
      ? selection.database
      : (connection?.databases[0] ?? "");
  const dbType: DbType = connection?.dbType ?? "mysql";
  const hasKey = aiSettings.apiKey.trim().length > 0;
  const canSend = !running && hasKey && connection !== null && database !== "";

  const latestUsage = [...turns].reverse().find((turn) => turn.usage)?.usage ?? null;

  const adoptContext = useCallback((next: AiChatContext) => {
    if (!aliveRef.current) return;
    setContext(next);
    setSelection((current) => {
      if (dirtyRef.current) {
        const kept = next.connections.find((item) => item.profileId === current.profileId);
        if (kept && kept.databases.includes(current.database)) return current;
        if (kept) return { profileId: kept.profileId, database: kept.databases[0] ?? "" };
      }
      dirtyRef.current = false;
      const active =
        next.connections.find((item) => item.profileId === next.activeProfileId) ??
        next.connections[0];
      if (!active) return { profileId: null, database: "" };
      return {
        profileId: active.profileId,
        database: active.databases.includes(next.database)
          ? next.database
          : (active.databases[0] ?? ""),
      };
    });
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    applySettings(loadSettings());
    setAiSettings(loadSettings().ai);
    function refresh() {
      applySettings(loadSettings());
      setAiSettings(loadSettings().ai);
    }
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);

    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    void listenForContext(adoptContext)
      .then((stop) => {
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
        return emitReady();
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      aliveRef.current = false;
      unlisten?.();
      abortRef.current?.abort();
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [adoptContext]);

  useEffect(() => {
    const title = t("app.aiWindowTitle");
    document.title = title;
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [t]);

  function handleMessagesScroll() {
    const el = messagesRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  const turnCount = turns.length;
  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    if (turnCount > lastTurnCountRef.current || stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
    }
    lastTurnCountRef.current = turnCount;
  }, [turnCount, turns, openStepResults, expandedSteps, expandedStepReasonings, collapsedMainResults]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  function patchTurn(id: number, patch: Partial<Turn>) {
    if (!aliveRef.current) return;
    setTurns((prev) => prev.map((turn) => (turn.id === id ? { ...turn, ...patch } : turn)));
  }

  function clearConversation() {
    if (running) abortRef.current?.abort();
    setTurns([]);
    setExpandedSteps(new Set());
    setExpandedStepReasonings(new Set());
    setOpenStepResults(new Set());
    setCollapsedMainResults(new Set());
  }

  async function send(text = input) {
    const request = text.trim();
    if (!request || running) return;
    if (!connection || !database) return;

    const turnId = nextTurnId.current++;
    const sessionId = connection.sessionId;
    const targetDatabase = database;
    const targetProfileId = connection.profileId;
    const targetDbType = dbType;

    setTurns((prev) => [
      ...prev,
      {
        id: turnId,
        request,
        status: "running",
        steps: [],
        streamContent: "",
        answer: null,
        sql: null,
        lastResult: null,
        tablesUsed: [],
        usage: null,
        compacted: false,
        error: null,
        profileId: targetProfileId,
        connectionName: connection.name,
        database: targetDatabase,
        dbType: targetDbType,
      },
    ]);
    setInput("");
    setRunning(true);

    // Keep structured history only from the same connection & database so schema
    // assumptions never bleed across databases.
    const history: AgentTurnMemory[] = turns
      .filter(
        (turn) =>
          turn.status === "done" &&
          turn.profileId === targetProfileId &&
          turn.database === targetDatabase,
      )
      .map((turn) => ({
        request: turn.request,
        sql: turn.sql,
        answer: turn.answer,
        tablesUsed: turn.tablesUsed,
      }));

    const controller = new AbortController();
    abortRef.current = controller;
    const runSql = async (sql: string): Promise<RunOutcome> => {
      try {
        const result = await api.runAiSql(sessionId, sql, targetDatabase, 200, 30);
        return { results: [result], error: null };
      } catch (error) {
        const dbError = toDbError(error);
        return { results: [], error: { message: dbError.message, code: dbError.code } };
      }
    };

    const outcome = await runAgent({
      request,
      sessionId,
      database: targetDatabase,
      dbType: targetDbType,
      aiSettings,
      history,
      runSql,
      onSteps: (steps) => patchTurn(turnId, { steps }),
      onStream: (stream) =>
        patchTurn(turnId, {
          streamContent: stream.content,
        }),
      signal: controller.signal,
    });

    patchTurn(turnId, {
      status: outcome.stopped ? "stopped" : outcome.error ? "error" : "done",
      answer: outcome.answer,
      streamContent: "",
      sql: outcome.sql,
      lastResult: outcome.lastResult,
      tablesUsed: outcome.tablesUsed,
      usage: outcome.usage,
      compacted: outcome.compacted,
      error: outcome.error,
    });

    // Auto-collapse big results (>50 rows) to keep chat readable; keep <=50 rows open.
    if (outcome.lastResult && outcome.lastResult.rows.length > 50) {
      setCollapsedMainResults((prev) => new Set(prev).add(turnId));
    }

    if (aliveRef.current) setRunning(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    } else if (event.key === "Escape" && running) {
      abortRef.current?.abort();
    }
  }

  function toggleSet<T>(setter: React.Dispatch<React.SetStateAction<Set<T>>>, value: T) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  function selectProfile(profileId: string) {
    dirtyRef.current = true;
    const target = context?.connections.find((item) => item.profileId === profileId);
    setSelection((current) => ({
      profileId,
      database: target?.databases.includes(current.database)
        ? current.database
        : (target?.databases[0] ?? ""),
    }));
  }

  function selectDatabase(name: string) {
    dirtyRef.current = true;
    setSelection((current) => ({ ...current, database: name }));
  }

  const examples = [t("aiChat.example1"), t("aiChat.example2"), t("aiChat.example3")];

  return (
    <div className="ai-chat-host">
      <header className="ai-chat-header">
        <select
          className="editor-select"
          value={selection.profileId ?? ""}
          disabled={running || (context?.connections.length ?? 0) === 0}
          title={t("editor.connSelectTitle")}
          onChange={(event) => selectProfile(event.target.value)}
        >
          {(context?.connections ?? []).map((item) => (
            <option key={item.profileId} value={item.profileId}>
              {item.name}
            </option>
          ))}
        </select>
        <select
          className="editor-select editor-db-select"
          value={database}
          disabled={running || !connection}
          title={t("editor.dbSelectTitle")}
          onChange={(event) => selectDatabase(event.target.value)}
        >
          {(connection?.databases ?? []).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <span className="ai-chat-header-hint">{t("aiChat.headerHint")}</span>
        {latestUsage && (
          <span
            className="ai-chat-token-badge"
            title={t("aiChat.tokensTitle", {
              prompt: latestUsage.promptTokens,
              completion: latestUsage.completionTokens,
            })}
          >
            {formatTokens(latestUsage.totalTokens)} tok
          </span>
        )}
        <button
          type="button"
          className="ai-chat-clear"
          disabled={turns.length === 0}
          title={t("aiChat.clearTitle")}
          onClick={clearConversation}
        >
          {t("aiChat.clear")}
        </button>
      </header>

      {!hasKey && (
        <div className="ai-chat-banner">
          <span>
            <strong>{t("aiChat.noKeyTitle")}</strong> {t("aiChat.noKeyDesc")}
          </span>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void emitOpenSettings().catch(() => undefined)}
          >
            {t("aiChat.goToSettings")}
          </button>
        </div>
      )}

      <div className="ai-chat-messages" ref={messagesRef} onScroll={handleMessagesScroll}>
        {turns.length === 0 && (
          <div className="ai-chat-empty">
            <span className="ai-chat-empty-icon">✦</span>
            <strong>{t("aiChat.introTitle")}</strong>
            <p>{t("aiChat.introDesc")}</p>
            {!connection && <p className="ai-chat-empty-warn">{t("aiChat.noConnection")}</p>}
            <div className="ai-chat-examples">
              {examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="ai-chip"
                  disabled={!canSend}
                  onClick={() => void send(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn, turnIndex) => {
          const prevTurn = turnIndex > 0 ? turns[turnIndex - 1] : null;
          const switchedContext =
            prevTurn !== null &&
            (prevTurn.profileId !== turn.profileId || prevTurn.database !== turn.database);
          const stepsOpen = turn.status === "running" || expandedSteps.has(turn.id);
          const mainResultOpen = !collapsedMainResults.has(turn.id);
          const displayAnswer = turn.status === "running" ? turn.streamContent : turn.answer;
          const hasSqlCard = turn.status !== "running" && Boolean(turn.sql);

          return (
            <div className="ai-chat-turn" key={turn.id}>
              {switchedContext && (
                <div className="ai-chat-context-divider">
                  <span>
                    {t("aiChat.contextSwitched", {
                      connection: turn.connectionName,
                      database: turn.database,
                    })}
                  </span>
                </div>
              )}

              <div className="ai-chat-user">
                <div className="ai-chat-bubble">{turn.request}</div>
              </div>

              <div className={`ai-chat-assistant ${turn.status}`}>
                <div className="ai-chat-turn-meta">
                  <span>
                    {t("aiChat.turnContext", {
                      connection: turn.connectionName,
                      database: turn.database,
                    })}
                  </span>
                  {turn.compacted && (
                    <span className="ai-chat-meta-tag">{t("aiChat.compacted")}</span>
                  )}
                </div>

                {turn.steps.length > 0 && (
                  <div className="ai-chat-steps">
                    <button
                      type="button"
                      className="ai-chat-steps-toggle"
                      onClick={() => toggleSet(setExpandedSteps, turn.id)}
                    >
                      <span className="ai-chat-caret">{stepsOpen ? "▾" : "▸"}</span>
                      {turn.status === "running"
                        ? t("aiChat.stepsRunning", { count: turn.steps.length })
                        : t("aiChat.stepsSummary", { count: turn.steps.length })}
                    </button>
                    {stepsOpen && (
                      <ol className="ai-chat-step-list">
                        {turn.steps.map((step) => {
                          const stepKey = `${turn.id}:${step.id}`;
                          const showResult = openStepResults.has(stepKey);
                          const showReasoning =
                            Boolean(step.reasoning) &&
                            (step.status === "running" || expandedStepReasonings.has(stepKey));
                          return (
                            <li key={step.id} className={`ai-chat-step ${step.status}`}>
                              <span className="ai-chat-step-icon" aria-hidden="true">
                                {STEP_ICONS[step.type]}
                              </span>
                              <span className="ai-chat-step-title">{step.title}</span>
                              {step.status === "running" && (
                                <span className="ai-chat-spinner" aria-hidden="true" />
                              )}
                              {step.status !== "running" && step.detail && (
                                <span className="ai-chat-step-detail">{step.detail}</span>
                              )}
                              {step.reasoning && step.status !== "running" && (
                                <button
                                  type="button"
                                  className="ai-chat-link"
                                  onClick={() => toggleSet(setExpandedStepReasonings, stepKey)}
                                >
                                  {showReasoning
                                    ? `${t("aiChat.thinkingDone")} ▴`
                                    : `${t("aiChat.thinkingDone")} ▾`}
                                </button>
                              )}
                              {step.error && <span className="ai-chat-step-error">{step.error}</span>}
                              {showReasoning && step.reasoning && (
                                <div className="ai-chat-step-reasoning">{step.reasoning}</div>
                              )}
                              {step.sql && (
                                <>
                                  <div className="ai-chat-step-sql-wrap">
                                    <SqlCodeBlock
                                      code={step.sql}
                                      dbType={turn.dbType}
                                      maxHeight={160}
                                    />
                                  </div>
                                  {step.result && (
                                    <button
                                      type="button"
                                      className="ai-chat-link"
                                      onClick={() => toggleSet(setOpenStepResults, stepKey)}
                                    >
                                      {showResult
                                        ? t("aiChat.hideResult")
                                        : t("aiChat.viewResult", { count: step.result.rows.length })}
                                    </button>
                                  )}
                                  {showResult && step.result && (
                                    <div className="ai-chat-result">
                                      <ResultGrid
                                        columns={step.result.columns}
                                        rows={step.result.rows}
                                      />
                                    </div>
                                  )}
                                </>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>
                )}

                {turn.status === "running" &&
                  !turn.streamContent &&
                  turn.steps.length === 0 && (
                  <div className="ai-chat-note">
                    <span className="ai-chat-spinner" aria-hidden="true" />
                    {t("aiChat.running")}
                  </div>
                )}

                {hasSqlCard && turn.sql && (
                  <div className="ai-chat-answer">
                    <div className="ai-chat-answer-head">
                      <span>{t("aiChat.finalSql")}</span>
                      <button
                        type="button"
                        className="ai-chat-link"
                        onClick={() => copyText(turn.sql ?? "")}
                      >
                        {t("common.copy")}
                      </button>
                    </div>
                    <SqlCodeBlock code={turn.sql} dbType={turn.dbType} maxHeight={260} lineNumbers />
                  </div>
                )}

                {turn.status !== "running" && turn.lastResult && (
                  <div className="ai-chat-main-result">
                    <button
                      type="button"
                      className="ai-chat-result-toggle"
                      onClick={() => toggleSet(setCollapsedMainResults, turn.id)}
                    >
                      <span className="ai-chat-caret">{mainResultOpen ? "▾" : "▸"}</span>
                      <span>
                        {t("aiChat.resultSummary", {
                          rows: turn.lastResult.rows.length,
                          ms: turn.lastResult.elapsedMs,
                        })}
                        {turn.lastResult.truncated ? ` · ${t("aiChat.resultTruncated")}` : ""}
                      </span>
                    </button>
                    {mainResultOpen && (
                      <div className="ai-chat-result-panel">
                        <ResultGrid
                          columns={turn.lastResult.columns}
                          rows={turn.lastResult.rows}
                        />
                      </div>
                    )}
                  </div>
                )}

                {displayAnswer && (
                  <div className="ai-chat-text">
                    <MarkdownView
                      text={displayAnswer}
                      dbType={turn.dbType}
                      hideSqlBlocks={hasSqlCard}
                    />
                  </div>
                )}

                {turn.status === "stopped" && (
                  <div className="ai-chat-note">
                    <span>{t("aiChat.stopped")}</span>
                    <button
                      type="button"
                      className="ai-chat-link"
                      disabled={!canSend}
                      onClick={() => void send(turn.request)}
                    >
                      {t("aiChat.retry")}
                    </button>
                  </div>
                )}

                {turn.error && (
                  <div className="ai-chat-error">
                    <span>{turn.error}</span>
                    {!hasKey ? (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void emitOpenSettings().catch(() => undefined)}
                      >
                        {t("aiChat.goToSettings")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!canSend}
                        onClick={() => void send(turn.request)}
                      >
                        {t("aiChat.retry")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <footer className="ai-chat-input">
        <textarea
          ref={inputRef}
          className="ai-chat-textarea"
          rows={1}
          value={input}
          placeholder={t("aiChat.placeholder")}
          disabled={!canSend && !running}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          spellCheck={false}
        />
        {running ? (
          <button type="button" className="secondary-button" onClick={() => abortRef.current?.abort()}>
            {t("common.stop")}
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!canSend || !input.trim()}
            onClick={() => void send()}
          >
            {t("aiChat.send")}
          </button>
        )}
      </footer>
    </div>
  );
}
