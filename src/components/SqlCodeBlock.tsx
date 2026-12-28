import { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { MariaSQL, MySQL, sql } from "@codemirror/lang-sql";
import type { DbType } from "../types";

interface Props {
  code: string;
  dbType?: DbType;
  maxHeight?: number;
  lineNumbers?: boolean;
  className?: string;
}

export default function SqlCodeBlock({
  code,
  dbType = "mysql",
  maxHeight = 260,
  lineNumbers = false,
  className,
}: Props) {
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
    () => [sql({ dialect: dbType === "mariadb" ? MariaSQL : MySQL })],
    [dbType],
  );

  return (
    <div
      className={`ai-sql-block${className ? ` ${className}` : ""}`}
      style={{ maxHeight }}
    >
      <CodeMirror
        value={code}
        extensions={extensions}
        theme={isLight ? "light" : "dark"}
        editable={false}
        readOnly
        basicSetup={{
          lineNumbers,
          highlightActiveLine: false,
          highlightActiveLineGutter: false,
          foldGutter: false,
          autocompletion: false,
          searchKeymap: false,
        }}
      />
    </div>
  );
}
