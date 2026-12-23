import { useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { MySQL, sql } from "@codemirror/lang-sql";
import { keymap } from "@codemirror/view";
import { Prec } from "@codemirror/state";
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
  onRun: () => void;
  height?: number;
  schema: Record<string, string[]>;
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
  const [formatError, setFormatError] = useState<string | null>(null);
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

  const extensions = useMemo(
    () => [
      sql({ dialect: MySQL, schema }),
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              onRunRef.current();
              return true;
            },
          },
          {
            key: "Ctrl-Enter",
            run: () => {
              onRunRef.current();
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
        <button className="primary editor-run" onClick={onRun} disabled={running || !value.trim()}>
          {running ? "执行中…" : "▷ 执行"}
        </button>
        {formatError ? (
          <span className="hint editor-format-error" title={formatError}>
            美化失败：{formatError}
          </span>
        ) : (
          <span className="hint">Ctrl+Enter 执行 · Ctrl+Space 提示 · 支持批量执行（遇错停止）</span>
        )}
      </div>
      <CodeMirror
        className="sql-codemirror"
        value={value}
        onChange={onChange}
        extensions={extensions}
        theme={isLight ? "light" : "dark"}
        height="100%"
        placeholder="输入 SQL，Ctrl+Enter 执行"
        basicSetup={{
          lineNumbers: true,
          highlightActiveLineGutter: true,
          foldGutter: false,
          autocompletion: true,
        }}
      />
    </div>
  );
}
