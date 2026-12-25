import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { MariaSQL, MySQL, sql } from "@codemirror/lang-sql";
import { EditorView, keymap } from "@codemirror/view";
import { EditorSelection, EditorState, Prec } from "@codemirror/state";
import { format } from "sql-formatter";
import { useI18n } from "../i18n";
import type { DbType } from "../types";

interface Props {
  dbType?: DbType;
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
  dbType = "mysql",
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
  const { t, locale } = useI18n();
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
      sql({ dialect: dbType === "mariadb" ? MariaSQL : MySQL, schema }),
      ...(locale === "zh-CN"
        ? [
            EditorState.phrases.of({
              "Go to line": "跳转到行",
              go: "跳转",
              Find: "查找",
              Replace: "替换",
              next: "下一个",
              previous: "上一个",
              all: "全部",
              "match case": "区分大小写",
              regexp: "正则",
              "by word": "全词匹配",
              replace: "替换",
              "replace all": "全部替换",
              close: "关闭",
            }),
          ]
        : []),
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
    [dbType, schema, locale],
  );

  function handleFormat() {
    if (!value.trim() || running) return;
    try {
      const formatted = format(value, {
        language: dbType === "mariadb" ? "mariadb" : "mysql",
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
          title={t("editor.connSelectTitle")}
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
          title={t("editor.dbSelectTitle")}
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
          title={t("editor.formatTitle")}
        >
          {t("editor.format")}
        </button>
        <button
          className="primary editor-run"
          onClick={handleToolbarRun}
          disabled={running || (!value.trim() && !hasEditorSelection)}
          title={hasEditorSelection ? t("editor.runTitleSelected") : t("editor.runTitleAll")}
        >
          {running
            ? t("editor.running")
            : hasEditorSelection
              ? t("editor.runSelected")
              : t("editor.run")}
        </button>
        {formatError ? (
          <span className="hint editor-format-error" title={formatError}>
            {t("editor.formatFailed", { error: formatError })}
          </span>
        ) : (
          <span className="hint">{t("editor.hint")}</span>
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
          placeholder={t("editor.placeholder")}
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
            {t("editor.menu.runSelected")}
          </button>
          <div className="menu-divider" />
          <button
            type="button"
            disabled={running || !hasRawSelection}
            onClick={() => void handleCut()}
          >
            {t("common.cut")}
          </button>
          <button
            type="button"
            disabled={!hasRawSelection}
            onClick={() => void handleCopy()}
          >
            {t("common.copy")}
          </button>
          <button type="button" onClick={() => void handlePaste()}>
            {t("common.paste")}
          </button>
        </div>
      )}
    </div>
  );
}
