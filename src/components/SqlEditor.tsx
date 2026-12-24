import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { MySQL, sql } from "@codemirror/lang-sql";
import { EditorView, keymap } from "@codemirror/view";
import { EditorSelection, Prec } from "@codemirror/state";
import { format } from "sql-formatter";

interface Props {
  value: string;
  running: boolean;
  connections: { id: string; name: string }[];
  connectionId: string;
  onConnectionChange: (id: string) => void;
  databases: string[];
  database: string;
  onDatabaseChange: (database: string) => void;
  onChange: (value: string) => void;
  onRun: (sqlOverride?: string) => void;
  height?: number;
  schema: Record<string, string[]>;
}

interface EditorContextMenu {
  x: number;
  y: number;
  selectedText: string;
}

function getSelectedText(view: EditorView | null): string {
  if (!view) return "";
  const parts: string[] = [];
  for (const range of view.state.selection.ranges) {
    if (!range.empty) {
      parts.push(view.state.sliceDoc(range.from, range.to));
    }
  }
  return parts.join("\n");
}

async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback below
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  document.body.removeChild(textarea);
}

export default function SqlEditor({
  value,
  running,
  connections,
  connectionId,
  onConnectionChange,
  databases,
  database,
  onDatabaseChange,
  onChange,
  onRun,
  height,
  schema,
}: Props) {
  const onRunRef = useRef(onRun);
  onRunRef.current = onRun;
  const editorViewRef = useRef<EditorView | null>(null);
  const [selectedSql, setSelectedSql] = useState("");
  const [formatError, setFormatError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<EditorContextMenu | null>(null);
  const [isLight, setIsLight] = useState(
    () => document.documentElement.dataset.theme === "light",
  );

  useEffect(() => {
    const observer = new MutationObserver(() =>
      setIsLight(document.documentElement.dataset.theme === "light"),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  const extensions = useMemo(
    () => [
      sql({ dialect: MySQL, schema }),
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet && !update.docChanged) return;
        const next = getSelectedText(update.view).trim();
        setSelectedSql((prev) => (prev === next ? prev : next));
      }),
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: (view) => {
              const selected = getSelectedText(view).trim();
              onRunRef.current(selected || undefined);
              return true;
            },
          },
          {
            key: "Ctrl-Enter",
            run: (view) => {
              const selected = getSelectedText(view).trim();
              onRunRef.current(selected || undefined);
              return true;
            },
          },
        ]),
      ),
    ],
    [schema],
  );

  function handleFormat() {
    if (!value.trim() || running) return;
    try {
      const formatted = format(value, {
        language: "mysql",
        keywordCase: "upper",
        dataTypeCase: "upper",
        tabWidth: 2,
        useTabs: false,
        indentStyle: "standard",
        linesBetweenQueries: 1,
      });
      onChange(formatted);
      setFormatError(null);
    } catch (error) {
      setFormatError(error instanceof Error ? error.message : String(error));
    }
  }

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    const selectedText = getSelectedText(editorViewRef.current);
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      selectedText,
    });
  }

  function handleRunSelected() {
    const selected = contextMenu?.selectedText.trim() ?? "";
    setContextMenu(null);
    if (!selected || running) return;
    onRunRef.current(selected);
  }

  async function handleCut() {
    const view = editorViewRef.current;
    const selected = contextMenu?.selectedText ?? "";
    setContextMenu(null);
    if (!view || !selected) return;
    await writeClipboardText(selected);
    view.dispatch(
      view.state.changeByRange((range) => ({
        range: EditorSelection.cursor(range.from),
        changes: range.empty ? undefined : { from: range.from, to: range.to, insert: "" },
      })),
    );
    view.focus();
  }

  async function handleCopy() {
    const view = editorViewRef.current;
    const selected = contextMenu?.selectedText ?? "";
    setContextMenu(null);
    if (!selected) return;
    await writeClipboardText(selected);
    view?.focus();
  }

  async function handlePaste() {
    const view = editorViewRef.current;
    setContextMenu(null);
    if (!view) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        view.dispatch(view.state.replaceSelection(text));
      }
    } catch {
      // Clipboard read may be unavailable or denied.
    }
    view.focus();
  }

  const hasSelection = Boolean(contextMenu?.selectedText.trim());
  const hasRawSelection = Boolean(contextMenu?.selectedText.length);
  const hasEditorSelection = Boolean(selectedSql);

  function handleToolbarRun() {
    if (running) return;
    if (hasEditorSelection) {
      onRunRef.current(selectedSql);
    } else if (value.trim()) {
      onRunRef.current();
    }
  }

  return (
    <div className="editor" style={height !== undefined ? { height } : undefined}>
      <div className="editor-toolbar">
        <select
          className="editor-select editor-conn-select"
          value={connectionId}
          title="查询使用的连接"
          onChange={(e) => onConnectionChange(e.target.value)}
        >
          {connections.map((conn) => (
            <option key={conn.id} value={conn.id}>
              {conn.name}
            </option>
          ))}
        </select>
        <select
          className="editor-select editor-db-select"
          value={database}
          title="当前数据库（执行 SQL 前自动 USE）"
          onChange={(e) => onDatabaseChange(e.target.value)}
        >
          {databases.map((db) => (
            <option key={db} value={db}>
              {db}
            </option>
          ))}
        </select>
        <button
          className="editor-format"
          onClick={handleFormat}
          disabled={running || !value.trim()}
          title="格式化 SQL（Ctrl+Z 可撤销）"
        >
          美化 SQL
        </button>
        <button
          className="primary editor-run"
          onClick={handleToolbarRun}
          disabled={running || (!value.trim() && !hasEditorSelection)}
          title={hasEditorSelection ? "运行当前选中的 SQL 语句（Ctrl+Enter）" : "运行全部 SQL 语句（Ctrl+Enter）"}
        >
          {running ? "运行中…" : hasEditorSelection ? "▷ 运行当前选中语句" : "▷ 运行"}
        </button>
        {formatError ? (
          <span className="hint editor-format-error" title={formatError}>
            美化失败：{formatError}
          </span>
        ) : (
          <span className="hint">Ctrl+Enter 运行 · Ctrl+Space 提示 · 支持右键运行选中语句</span>
        )}
      </div>
      <div className="sql-codemirror-wrap" onContextMenu={handleContextMenu}>
        <CodeMirror
          className="sql-codemirror"
          value={value}
          onChange={onChange}
          onCreateEditor={(view) => {
            editorViewRef.current = view;
          }}
          extensions={extensions}
          theme={isLight ? "light" : "dark"}
          height="100%"
          placeholder="输入 SQL，Ctrl+Enter 运行"
          basicSetup={{
            lineNumbers: true,
            highlightActiveLineGutter: true,
            foldGutter: false,
            autocompletion: true,
          }}
        />
      </div>

      {contextMenu && (
        <div
          className="context-menu-backdrop"
          onMouseDown={() => setContextMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu(null);
          }}
        />
      )}
      {contextMenu && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 190)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 160)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={running || !hasSelection}
            onClick={handleRunSelected}
          >
            运行当前选中语句
          </button>
          <div className="menu-divider" />
          <button
            type="button"
            disabled={running || !hasRawSelection}
            onClick={() => void handleCut()}
          >
            剪切
          </button>
          <button
            type="button"
            disabled={!hasRawSelection}
            onClick={() => void handleCopy()}
          >
            复制
          </button>
          <button type="button" onClick={() => void handlePaste()}>
            粘贴
          </button>
        </div>
      )}
    </div>
  );
}
