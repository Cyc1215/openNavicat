import { Fragment, type ReactNode } from "react";
import type { DbType } from "../types";
import SqlCodeBlock from "./SqlCodeBlock";

interface Props {
  text: string;
  dbType?: DbType;
  /** When true, fenced SQL blocks are omitted (used when Final SQL is shown in its own card). */
  hideSqlBlocks?: boolean;
}

const SQL_LANGS = new Set(["sql", "mysql", "mariadb"]);

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches `code`, **bold**, or *italic* without backtracking pitfalls.
  const pattern = /(`[^`]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let idx = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="ai-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={`${keyPrefix}-b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<em key={`${keyPrefix}-i-${idx++}`}>{token.slice(1, -1)}</em>);
    }
    lastIndex = start + token.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  return /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(trimmed);
}

export default function MarkdownView({ text, dbType = "mysql", hideSqlBlocks = false }: Props) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^```[ \t]*([\w-]*)[ \t]*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1].toLowerCase();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```[ \t]*$/.test(lines[i].trim())) {
        body.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const code = body.join("\n").trim();
      if (code && !(hideSqlBlocks && SQL_LANGS.has(lang))) {
        if (SQL_LANGS.has(lang)) {
          blocks.push(<SqlCodeBlock key={`b-${key++}`} code={code} dbType={dbType} />);
        } else {
          blocks.push(
            <pre key={`b-${key++}`} className="ai-chat-code">
              {code}
            </pre>,
          );
        }
      }
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], `h-${key}`);
      if (level <= 2) {
        blocks.push(
          <h4 key={`b-${key++}`} className="ai-md-h">
            {content}
          </h4>,
        );
      } else {
        blocks.push(
          <h5 key={`b-${key++}`} className="ai-md-h ai-md-h-sm">
            {content}
          </h5>,
        );
      }
      i++;
      continue;
    }

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`b-${key++}`} className="ai-md-table-wrap">
          <table className="ai-md-table">
            <thead>
              <tr>
                {header.map((cell, ci) => (
                  <th key={ci}>{renderInline(cell, `th-${key}-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {header.map((_, ci) => (
                    <td key={ci}>{renderInline(row[ci] ?? "", `td-${key}-${ri}-${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={`b-${key++}`} className="ai-md-quote">
          {quoteLines.map((q, qi) => (
            <Fragment key={qi}>
              {qi > 0 && <br />}
              {renderInline(q, `q-${key}-${qi}`)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`b-${key++}`} className="ai-md-list">
          {items.map((item, ii) => (
            <li key={ii}>{renderInline(item, `ul-${key}-${ii}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={`b-${key++}`} className="ai-md-list">
          {items.map((item, ii) => (
            <li key={ii}>{renderInline(item, `ol-${key}-${ii}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (stop before block-level syntax)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      const tr = l.trim();
      if (
        !tr ||
        /^```/.test(tr) ||
        /^#{1,4}\s+/.test(tr) ||
        tr.startsWith(">") ||
        /^[-*+]\s+/.test(tr) ||
        /^\d+\.\s+/.test(tr) ||
        (l.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(l);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push(
        <p key={`b-${key++}`} className="ai-md-p">
          {paraLines.map((pl, pi) => (
            <Fragment key={pi}>
              {pi > 0 && <br />}
              {renderInline(pl, `p-${key}-${pi}`)}
            </Fragment>
          ))}
        </p>,
      );
    }
  }

  return <div className="ai-md">{blocks}</div>;
}
