import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, toDbError } from "../api";
import { AI_SYSTEM_PROMPT } from "../ai/summarize";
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
              title="将此 SQL 填入上方编辑器（不会自动执行）"
              onClick={() => onApplySql(code)}
            >
              填入编辑器
            </button>
          )}
          <button type="button" className="ai-code-btn" onClick={handleCopy}>
            {copied ? "已复制" : "复制"}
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
        prev.map((t) =>
          t.id === turnId && !t.content && !t.error
            ? { ...t, error: "已停止生成" }
            : t,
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
          error: "尚未配置 DeepSeek API Key，请先点击下方按钮前往设置。",
        },
      ]);
      return;
    }

    const messages: AiMessage[] = [
      { role: "system", content: AI_SYSTEM_PROMPT },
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
      { role: "system", content: AI_SYSTEM_PROMPT },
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
        prev.map((t) =>
          t.id === assistantTurnId
            ? { ...t, error: "尚未配置 DeepSeek API Key，请先前往设置 → AI 填写。" }
            : t,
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
          <span>AI 助手</span>
          <span className="ai-exp-badge">实验性</span>
          <span className="ai-model-badge" title={aiSettings.baseUrl}>
            {aiSettings.model}
          </span>
        </div>
        <div className="ai-drawer-actions">
          <button
            type="button"
            className="ai-icon-btn"
            title="AI 设置"
            onClick={onOpenSettings}
          >
            设置
          </button>
          {turns.length > 0 && (
            <button
              type="button"
              className="ai-icon-btn"
              title="清空对话"
              onClick={handleClear}
            >
              清空
            </button>
          )}
          <button
            type="button"
            className="modal-x ai-close-btn"
            aria-label="关闭 AI 面板"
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
          title="分析 SQL 执行摘要"
        >
          分析摘要
        </button>
        <button
          type="button"
          className="ai-chip"
          disabled={!hasResult || streaming}
          onClick={() => onQuickAction("result")}
          title="分析查询结果集"
        >
          分析结果
        </button>
        {hasError && (
          <button
            type="button"
            className="ai-chip ai-chip-error"
            disabled={streaming}
            onClick={() => onQuickAction("error")}
            title="排查报错原因"
          >
            报错排查
          </button>
        )}
        <button
          type="button"
          className="ai-chip"
          disabled={!hasSql || streaming}
          onClick={() => onQuickAction("optimize")}
          title="评审与优化当前 SQL"
        >
          优化 SQL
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
              上下文：{contextLabel || "当前查询"}
              {!aiSettings.allowSendRows && "（已脱敏，不含样本行）"}
            </span>
            <span>{showContext ? "收起 ▴" : "查看 ▾"}</span>
          </button>
          {showContext && <pre className="ai-context-preview">{contextText}</pre>}
        </div>
      )}

      <div className="ai-messages" ref={bodyRef}>
        {!hasApiKey && turns.length === 0 && (
          <div className="ai-empty">
            <p className="ai-empty-title">尚未配置 DeepSeek API Key</p>
            <p className="muted">
              配置后即可一键分析 SQL 执行摘要、查询结果分布、报错原因与 SQL 优化建议。
            </p>
            <button type="button" className="primary" onClick={onOpenSettings}>
              前往设置 → AI
            </button>
          </div>
        )}

        {hasApiKey && turns.length === 0 && (
          <div className="ai-empty">
            <p className="ai-empty-title">选择一个分析快捷指令</p>
            <p className="muted">
              支持自动统计结果列的分布、NULL 占比、极值与均值，只发送统计摘要与少量采样行。
            </p>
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
                      <summary>思考过程</summary>
                      <div className="ai-reasoning-content">{turn.reasoning}</div>
                    </details>
                  )}
                  {turn.content ? (
                    <MarkdownView content={turn.content} onApplySql={onApplySql} />
                  ) : streaming && isLastAssistant && !turn.error ? (
                    <div className="ai-thinking muted">正在分析…</div>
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
                          打开 AI 设置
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
          placeholder="基于当前分析继续追问…（Enter 发送，Shift+Enter 换行）"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSendFollowUp();
            }
          }}
        />
        <div className="ai-input-footer">
          <span className="muted ai-input-hint">
            建议 SQL 不会自动执行
          </span>
          {streaming ? (
            <button type="button" className="danger-button ai-send-btn" onClick={stopStream}>
              停止
            </button>
          ) : (
            <button
              type="button"
              className="primary ai-send-btn"
              disabled={!input.trim()}
              onClick={handleSendFollowUp}
            >
              发送
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
