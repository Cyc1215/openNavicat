import type { KeyboardEvent } from "react";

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
}: Props) {
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onRun();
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
        <button className="primary editor-run" onClick={onRun} disabled={running || !value.trim()}>
          {running ? "执行中…" : "▷ 执行"}
        </button>
        <span className="hint">Ctrl+Enter 执行 · 支持多条 SQL 批量执行（遇错停止）</span>
      </div>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="输入 SQL，Ctrl+Enter 执行"
        spellCheck={false}
      />
    </div>
  );
}
