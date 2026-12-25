import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, toDbError } from "../api";
import { getAiSystemPrompt } from "../ai/summarize";
import { useI18n } from "../i18n";
import type { AiMessage, AiSettings } from "../types";

export interface AiAnalysisTrigger {
  nonce: number;
  label: string;
  contextText: string;
  userPrompt: string;
}

interface ChatTurn {
  id: number;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  error?: string;
  displayLabel?: string;
}

interface Props {
  aiSettings: AiSettings;
  trigger: AiAnalysisTrigger | null;
  hasSummary: boolean;
  hasResult: boolean;
  hasError: boolean;
  hasSql: boolean;
  onQuickAction: (kind: "summary" | "result" | "optimize" | "error") => void;
  onApplySql: (sql: string) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={key++} className="ai-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function CodeBlock({
  lang,
  code,
  onApplySql,
}: {
  lang: string;
  code: string;
  onApplySql: (sql: string) => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const isSql = lang.toLowerCase() === "sql";

  function handleCopy() {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  }

  return (
    <div className="ai-code-block">
      <div className="ai-code-header">
        <span className="ai-code-lang">{lang || "code"}</span>
        <div className="ai-code-actions">
          {isSql && (
            <button
              type="button"
              className="ai-code-btn ai-code-apply"
              title={t("ai.drawer.applySqlTitle")}
              onClick={() => onApplySql(code)}
            >
              {t("ai.drawer.applySql")}
            </button>
          )}
          <button type="button" className="ai-code-btn" onClick={handleCopy}>
            {copied ? t("common.copied") : t("common.copy")}
          </button>
        </div>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MarkdownView({
  content,
  onApplySql,
}: {
  content: string;
  onApplySql: (sql: string) => void;
}) {
  const blocks: ReactNode[] = [];
  const lines = content.split(/\r?\n/);
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(/^```([\w-]*)\s*$/);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <CodeBlock key={key++} lang={lang} code={codeLines.join("\n")} onApplySql={onApplySql} />,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const cls = `ai-md-h ai-md-h${level}`;
      blocks.push(
        <div key={key++} className={cls}>
          {renderInline(heading[2])}
        </div>,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseCells = (raw: string) =>
        raw
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = parseCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(parseCells(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={key++} className="ai-md-table-wrap">
          <table className="ai-md-table">
            <thead>
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx}>{renderInline(r[cIdx] ?? "")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={key++} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={key++} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote key={key++} className="ai-md-quote">
          {renderInline(quoteLines.join(" "))}
        </blockquote>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={key++} className="ai-md-p">
        {paraLines.map((pl, idx) => (
          <span key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </span>
        ))}
      </p>,
    );
  }

  return <div className="ai-md">{blocks}</div>;
}

export default function AiDrawer({
  aiSettings,
  trigger,
  hasSummary,
  hasResult,
  hasError,
  hasSql,
  onQuickAction,
  onApplySql,
  onOpenSettings,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [contextLabel, setContextLabel] = useState<string>("");
  const [contextText, setContextText] = useState<string>("");
  const [streaming, setStreaming] = useState(false);
  const [input, setInput] = useState("");
  const [showContext, setShowContext] = useState(false);

  const nextTurnId = useRef(1);
  const activeReqId = useRef<string | null>(null);
  const activeTurnId = useRef<number | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const hasApiKey = aiSettings.apiKey.trim().length > 0;

  useEffect(() => {
    const el = bodyRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns, streaming]);

  useEffect(() => {
    return () => {
      if (activeReqId.current) {
        void api.aiCancel(activeReqId.current).catch(() => undefined);
        activeReqId.current = null;
      }
      activeTurnId.current = null;
    };
  }, []);

  function stopStream() {
    const reqId = activeReqId.current;
    const turnId = activeTurnId.current;
    activeReqId.current = null;
    activeTurnId.current = null;
    setStreaming(false);
    if (turnId !== null) {
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === turnId && !turn.content && !turn.error
            ? { ...turn, error: t("ai.drawer.stopped") }
            : turn,
        ),
      );
    }
    if (reqId) {
      void api.aiCancel(reqId).catch(() => undefined);
    }
  }

  async function sendMessages(
    messages: AiMessage[],
    assistantTurnId: number,
  ): Promise<void> {
    if (activeReqId.current) {
      void api.aiCancel(activeReqId.current).catch(() => undefined);
    }
    const reqId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeReqId.current = reqId;
    activeTurnId.current = assistantTurnId;
    setStreaming(true);

    try {
      await api.aiChatStream(
        {
          baseUrl: aiSettings.baseUrl,
          apiKey: aiSettings.apiKey,
          model: aiSettings.model,
        },
        messages,
        reqId,
        (event) => {
          if (activeReqId.current !== reqId) return;
          if (event.kind === "reasoning") {
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? { ...t, reasoning: (t.reasoning ?? "") + event.text }
                  : t,
              ),
            );
          } else if (event.kind === "delta") {
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId ? { ...t, content: t.content + event.text } : t,
              ),
            );
          } else if (event.kind === "error") {
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId ? { ...t, error: event.message } : t,
              ),
            );
            activeReqId.current = null;
            activeTurnId.current = null;
            setStreaming(false);
          } else if (event.kind === "done") {
            activeReqId.current = null;
            activeTurnId.current = null;
            setStreaming(false);
          }
        },
      );
    } catch (reason) {
      if (activeReqId.current === reqId) {
        const message = toDbError(reason).message;
        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantTurnId ? { ...t, error: t.error ?? message } : t,
          ),
        );
      }
    } finally {
      if (activeReqId.current === reqId) {
        activeReqId.current = null;
        activeTurnId.current = null;
        setStreaming(false);
      }
    }
  }

  function startAnalysis(label: string, ctxText: string, userPrompt: string) {
    setContextLabel(label);
    setContextText(ctxText);
    setShowContext(false);

    const userTurnId = nextTurnId.current++;
    const assistantTurnId = nextTurnId.current++;
    const composedUserContent = `${ctxText}\n\n---\n${userPrompt}`;

    setTurns([
      {
        id: userTurnId,
        role: "user",
        content: composedUserContent,
        displayLabel: `[${label}] ${userPrompt}`,
      },
      {
        id: assistantTurnId,
        role: "assistant",
        content: "",
      },
    ]);

    if (!hasApiKey) {
      setTurns([
        {
          id: userTurnId,
          role: "user",
          content: composedUserContent,
          displayLabel: `[${label}] ${userPrompt}`,
        },
        {
          id: assistantTurnId,
          role: "assistant",
          content: "",
          error: t("ai.drawer.noKeyError"),
        },
      ]);
      return;
    }

    const messages: AiMessage[] = [
      { role: "system", content: getAiSystemPrompt() },
      { role: "user", content: composedUserContent },
    ];
    void sendMessages(messages, assistantTurnId);
  }

  useEffect(() => {
    if (!trigger) return;
    startAnalysis(trigger.label, trigger.contextText, trigger.userPrompt);
    return () => {
      if (activeReqId.current) {
        void api.aiCancel(activeReqId.current).catch(() => undefined);
        activeReqId.current = null;
      }
      activeTurnId.current = null;
      setStreaming(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger]);

  function handleSendFollowUp() {
    const question = input.trim();
    if (!question || streaming) return;
    setInput("");

    const userTurnId = nextTurnId.current++;
    const assistantTurnId = nextTurnId.current++;

    const historyMessages: AiMessage[] = [
      { role: "system", content: getAiSystemPrompt() },
      ...turns
        .filter((t) => t.content.trim().length > 0 && !t.error)
        .map((t) => ({ role: t.role, content: t.content })),
    ];

    if (historyMessages.length === 1 && contextText) {
      historyMessages.push({
        role: "user",
        content: `${contextText}\n\n---\n${question}`,
      });
    } else {
      historyMessages.push({ role: "user", content: question });
    }

    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: "user", content: question },
      { id: assistantTurnId, role: "assistant", content: "" },
    ]);

    if (!hasApiKey) {
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantTurnId
            ? { ...turn, error: t("ai.drawer.noKeyFollowUpError") }
            : turn,
        ),
      );
      return;
    }

    void sendMessages(historyMessages, assistantTurnId);
  }

  function handleClear() {
    stopStream();
    setTurns([]);
    setContextLabel("");
    setContextText("");
  }

  return (
    <aside className="ai-drawer">
      <div className="ai-drawer-header">
        <div className="ai-drawer-title">
          <span className="ai-spark">✦</span>
          <span>{t("ai.drawer.title")}</span>
          <span className="ai-exp-badge">{t("common.experimental")}</span>
          <span className="ai-model-badge" title={aiSettings.baseUrl}>
            {aiSettings.model}
          </span>
        </div>
        <div className="ai-drawer-actions">
          <button
            type="button"
            className="ai-icon-btn"
            title={t("ai.drawer.settingsTitle")}
            onClick={onOpenSettings}
          >
            {t("ai.drawer.settings")}
          </button>
          {turns.length > 0 && (
            <button
              type="button"
              className="ai-icon-btn"
              title={t("ai.drawer.clearTitle")}
              onClick={handleClear}
            >
              {t("common.clear")}
            </button>
          )}
          <button
            type="button"
            className="modal-x ai-close-btn"
            aria-label={t("ai.drawer.closeAria")}
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div className="ai-quick-bar">
        <button
          type="button"
          className="ai-chip"
          disabled={!hasSummary || streaming}
          onClick={() => onQuickAction("summary")}
          title={t("ai.drawer.quickSummaryTitle")}
        >
          {t("ai.drawer.quickSummary")}
        </button>
        <button
          type="button"
          className="ai-chip"
          disabled={!hasResult || streaming}
          onClick={() => onQuickAction("result")}
          title={t("ai.drawer.quickResultTitle")}
        >
          {t("ai.drawer.quickResult")}
        </button>
        {hasError && (
          <button
            type="button"
            className="ai-chip ai-chip-error"
            disabled={streaming}
            onClick={() => onQuickAction("error")}
            title={t("ai.drawer.quickErrorTitle")}
          >
            {t("ai.drawer.quickError")}
          </button>
        )}
        <button
          type="button"
          className="ai-chip"
          disabled={!hasSql || streaming}
          onClick={() => onQuickAction("optimize")}
          title={t("ai.drawer.quickOptimizeTitle")}
        >
          {t("ai.drawer.quickOptimize")}
        </button>
      </div>

      {contextText && (
        <div className="ai-context-bar">
          <button
            type="button"
            className="ai-context-toggle"
            onClick={() => setShowContext((v) => !v)}
          >
            <span>
              {t("ai.drawer.context", { label: contextLabel || t("ai.drawer.contextDefault") })}
              {!aiSettings.allowSendRows && t("ai.drawer.contextRedacted")}
            </span>
            <span>{showContext ? t("ai.drawer.contextHide") : t("ai.drawer.contextShow")}</span>
          </button>
          {showContext && <pre className="ai-context-preview">{contextText}</pre>}
        </div>
      )}

      <div className="ai-messages" ref={bodyRef}>
        {!hasApiKey && turns.length === 0 && (
          <div className="ai-empty">
            <p className="ai-empty-title">{t("ai.drawer.noKeyTitle")}</p>
            <p className="muted">{t("ai.drawer.noKeyDesc")}</p>
            <button type="button" className="primary" onClick={onOpenSettings}>
              {t("ai.drawer.goToSettings")}
            </button>
          </div>
        )}

        {hasApiKey && turns.length === 0 && (
          <div className="ai-empty">
            <p className="ai-empty-title">{t("ai.drawer.emptyTitle")}</p>
            <p className="muted">{t("ai.drawer.emptyDesc")}</p>
          </div>
        )}

        {turns.map((turn, idx) => {
          const isLastAssistant =
            turn.role === "assistant" && idx === turns.length - 1;
          return (
            <div key={turn.id} className={`ai-msg ai-msg-${turn.role}`}>
              {turn.role === "user" ? (
                <div className="ai-user-bubble">
                  {turn.displayLabel ?? turn.content}
                </div>
              ) : (
                <div className="ai-assistant-body">
                  {turn.reasoning && (
                    <details className="ai-reasoning" open={streaming && isLastAssistant && !turn.content}>
                      <summary>{t("ai.drawer.reasoning")}</summary>
                      <div className="ai-reasoning-content">{turn.reasoning}</div>
                    </details>
                  )}
                  {turn.content ? (
                    <MarkdownView content={turn.content} onApplySql={onApplySql} />
                  ) : streaming && isLastAssistant && !turn.error ? (
                    <div className="ai-thinking muted">{t("ai.drawer.thinking")}</div>
                  ) : null}
                  {turn.error && (
                    <div className="error-box ai-error-box">
                      <div>{turn.error}</div>
                      {!hasApiKey && (
                        <button
                          type="button"
                          className="secondary-button ai-error-btn"
                          onClick={onOpenSettings}
                        >
                          {t("ai.drawer.openSettings")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="ai-input-area">
        <textarea
          className="ai-input"
          rows={2}
          value={input}
          placeholder={t("ai.drawer.inputPlaceholder")}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSendFollowUp();
            }
          }}
        />
        <div className="ai-input-footer">
          <span className="muted ai-input-hint">{t("ai.drawer.inputHint")}</span>
          {streaming ? (
            <button type="button" className="danger-button ai-send-btn" onClick={stopStream}>
              {t("common.stop")}
            </button>
          ) : (
            <button
              type="button"
              className="primary ai-send-btn"
              disabled={!input.trim()}
              onClick={handleSendFollowUp}
            >
              {t("ai.drawer.send")}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
