import type { KeyboardEvent } from "react";

interface Props {
  value: string;
  running: boolean;
  onChange: (value: string) => void;
  onRun: () => void;
}

export default function SqlEditor({ value, running, onChange, onRun }: Props) {
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onRun();
    }
  }

  return (
    <div className="editor">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="输入 SQL，Ctrl+Enter 执行"
        spellCheck={false}
      />
      <div className="editor-actions">
        <span className="hint">一次执行一条语句</span>
        <button className="primary" onClick={onRun} disabled={running || !value.trim()}>
          {running ? "执行中…" : "执行"}
        </button>
      </div>
    </div>
  );
}
