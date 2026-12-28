import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { api, toDbError } from "../api";
import { runAgent, type AgentStep, type RunOutcome } from "../ai/agent";
import {
  emitApplySql,
  emitOpenSettings,
  emitReady,
  listenForContext,
  type AiChatContext,
} from "../ai/bridge";
import { isReadOnlyQuery, stripSqlBlocks } from "../ai/sqlGuard";
import { useI18n } from "../i18n";
import { applySettings, loadSettings } from "../settings";
import type { AiMessage, AiSettings, DbType } from "../types";
import ResultGrid from "./ResultGrid";

const STEP_ICONS: Record<AgentStep["type"], string> = {
  think: "✦",
  search_tables: "⌕",
  describe_table: "▦",
  execute_sql: "▶",
};

interface Turn {
  id: number;
  request: string;
  status: "running" | "done" | "error" | "stopped";
  steps: AgentStep[];
  answer: string | null;
  sql: string | null;
  error: string | null;
  profileId: string;
  connectionName: string;
  database: string;
}

type Selection = { profileId: string | null; database: string };

function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

export default function AiChatWindow() {
  const { t } = useI18n();
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadSettings().ai);
  const [context, setContext] = useState<AiChatContext | null>(null);
  const [selection, setSelection] = useState<Selection>({ profileId: null, database: "" });
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [running, setRunning] = useState(false);
  const [collapsedSteps, setCollapsedSteps] = useState<Set<number>>(new Set());
  const [openResults, setOpenResults] = useState<Set<string>>(new Set());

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
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  const turnCount = turns.length;
  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    // A new question always jumps to the end; otherwise only follow the stream
    // while the user has not scrolled up to read.
    if (turnCount > lastTurnCountRef.current || stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
    }
    lastTurnCountRef.current = turnCount;
  }, [turnCount, turns, openResults, collapsedSteps]);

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

  async function send(text = input) {
    const request = text.trim();
    if (!request || running) return;
    if (!connection || !database) return;

    const turnId = nextTurnId.current++;
    const sessionId = connection.sessionId;
    const targetDatabase = database;
    setTurns((prev) => [
      ...prev,
      {
        id: turnId,
        request,
        status: "running",
        steps: [],
        answer: null,
        sql: null,
        error: null,
        profileId: connection.profileId,
        connectionName: connection.name,
        database: targetDatabase,
      },
    ]);
    setInput("");
    setRunning(true);

    // Only finished exchanges become context; tool chatter stays out to save tokens.
    const history: AiMessage[] = turns
      .filter((turn) => turn.status === "done" && turn.answer)
      .flatMap((turn) => [
        { role: "user" as const, content: turn.request },
        { role: "assistant" as const, content: turn.answer ?? "" },
      ]);

    const controller = new AbortController();
    abortRef.current = controller;
    const runSql = async (sql: string): Promise<RunOutcome> => {
      try {
        const result = await api.runSql(sessionId, sql, targetDatabase);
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
      dbType,
      aiSettings,
      history,
      runSql,
      onSteps: (steps) => patchTurn(turnId, { steps }),
      signal: controller.signal,
    });
    patchTurn(turnId, {
      status: outcome.stopped ? "stopped" : outcome.error ? "error" : "done",
      answer: outcome.answer,
      sql: outcome.sql,
      error: outcome.error,
    });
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

  function toggleStepGroup(turnId: number) {
    setCollapsedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(turnId)) next.delete(turnId);
      else next.add(turnId);
      return next;
    });
  }

  function toggleResult(key: string) {
    setOpenResults((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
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

  const close = () => void api.closeAiChatWindow().catch(() => undefined);
  const examples = [t("aiChat.example1"), t("aiChat.example2"), t("aiChat.example3")];

  // Results only make sense where they were generated, so tell the main window.
  function applyTurnSql(turn: Turn, run: boolean) {
    void emitApplySql({
      sql: turn.sql ?? "",
      run,
      profileId: turn.profileId,
      database: turn.database,
    }).catch(() => undefined);
  }

  return (
    <div className="ai-chat-host">
      <header className="ai-chat-header">
        <span className="ai-spark">✦</span>
        <strong className="ai-chat-title">{t("aiChat.title")}</strong>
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
        <button
          type="button"
          className="modal-x ai-chat-close"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={close}
        >
          ×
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

        {turns.map((turn) => {
          const stepsOpen = turn.status === "running" || !collapsedSteps.has(turn.id);
          const explanation = turn.answer ? stripSqlBlocks(turn.answer) : "";
          return (
            <div className="ai-chat-turn" key={turn.id}>
              <div className="ai-chat-user">
                <div className="ai-chat-bubble">{turn.request}</div>
              </div>

              <div className={`ai-chat-assistant ${turn.status}`}>
                <div className="ai-chat-turn-meta">
                  {t("aiChat.turnContext", { connection: turn.connectionName, database: turn.database })}
                </div>

                {turn.steps.length > 0 && (
                  <div className="ai-chat-steps">
                    <button
                      type="button"
                      className="ai-chat-steps-toggle"
                      onClick={() => toggleStepGroup(turn.id)}
                    >
                      <span className="ai-chat-caret">{stepsOpen ? "▾" : "▸"}</span>
                      {turn.status === "running"
                        ? t("aiChat.stepsRunning", { count: turn.steps.length })
                        : t("aiChat.stepsSummary", { count: turn.steps.length })}
                    </button>
                    {stepsOpen && (
                      <ol className="ai-chat-step-list">
                        {turn.steps.map((step) => {
                          const resultKey = `${turn.id}:${step.id}`;
                          const showResult = openResults.has(resultKey);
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
                              {step.error && <span className="ai-chat-step-error">{step.error}</span>}
                              {step.sql && (
                                <>
                                  <pre className="ai-chat-step-sql">{step.sql}</pre>
                                  {step.result && (
                                    <button
                                      type="button"
                                      className="ai-chat-link"
                                      onClick={() => toggleResult(resultKey)}
                                    >
                                      {showResult
                                        ? t("aiChat.hideResult")
                                        : t("aiChat.viewResult", { count: step.result.rows.length })}
                                    </button>
                                  )}
                                  {showResult && step.result && (
                                    <div className="ai-chat-result">
                                      <ResultGrid columns={step.result.columns} rows={step.result.rows} />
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

                {turn.status === "running" && turn.steps.length === 0 && (
                  <div className="ai-chat-note">
                    <span className="ai-chat-spinner" aria-hidden="true" />
                    {t("aiChat.running")}
                  </div>
                )}

                {turn.sql && (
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
                      <button
                        type="button"
                        className="secondary-button"
                        title={t("aiChat.applyTitle")}
                        onClick={() => applyTurnSql(turn, false)}
                      >
                        {t("aiChat.apply")}
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={!isReadOnlyQuery(turn.sql)}
                        title={
                          isReadOnlyQuery(turn.sql) ? t("aiChat.runTitle") : t("aiChat.notReadOnly")
                        }
                        onClick={() => applyTurnSql(turn, true)}
                      >
                        {t("aiChat.run")}
                      </button>
                    </div>
                    <pre className="ai-chat-code">{turn.sql}</pre>
                  </div>
                )}

                {(explanation || (!turn.sql && turn.answer)) && (
                  <div className="ai-chat-text">{explanation || turn.answer}</div>
                )}

                {turn.status === "stopped" && <div className="ai-chat-note">{t("aiChat.stopped")}</div>}

                {turn.error && (
                  <div className="ai-chat-error">
                    <span>{turn.error}</span>
                    {!hasKey && (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void emitOpenSettings().catch(() => undefined)}
                      >
                        {t("aiChat.goToSettings")}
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
