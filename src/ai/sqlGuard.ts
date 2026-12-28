/**
 * Guards and helpers for SQL the AI agent wants to run.
 *
 * `maskLiterals` replaces string literals, quoted identifiers and comments with
 * blanks so keyword checks only ever look at real SQL tokens. Doing the checks
 * on the raw text would let `SELECT '#'; DROP TABLE t` slip through.
 */

const READ_ONLY_KEYWORDS = new Set(["select", "with", "show", "desc", "describe", "explain"]);

/** Words that can only belong to a write statement once the leading keyword is read-only. */
const WRITE_KEYWORDS =
  /\b(insert|update|delete|drop|alter|create|truncate|rename|grant|revoke|call|load|handler|lock|unlock)\b/i;

function maskLiterals(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i++;
      while (i < n) {
        if (sql[i] === "\\" && quote !== "`") {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += " ";
      continue;
    }
    if ((ch === "-" && sql[i + 1] === "-") || ch === "#") {
      while (i < n && sql[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** True when `sql` is exactly one read-only statement that is safe to execute. */
export function isReadOnlyQuery(sql: string): boolean {
  const masked = maskLiterals(sql).trim();
  if (!masked) return false;

  // Exactly one statement; a trailing semicolon is fine.
  const body = masked.replace(/;\s*$/, "");
  if (!body || body.includes(";")) return false;

  const first = /^[a-zA-Z]+/.exec(body)?.[0].toLowerCase();
  if (!first || !READ_ONLY_KEYWORDS.has(first)) return false;

  // `WITH … UPDATE/DELETE` is valid MySQL 8, and SELECT … INTO OUTFILE writes files.
  if (WRITE_KEYWORDS.test(body)) return false;
  if (/\binto\s+(outfile|dumpfile)\b/i.test(body)) return false;
  return true;
}

const FENCED_BLOCK = /```[ \t]*(\w+)?[ \t]*\r?\n([\s\S]*?)```/g;

/** Pulls the first SQL-looking fenced block (or the whole text) out of a model reply. */
export function extractSql(text: string): string | null {
  let fallback: string | null = null;
  for (const match of text.matchAll(FENCED_BLOCK)) {
    const lang = (match[1] ?? "").toLowerCase();
    const body = match[2].trim();
    if (!body) continue;
    if (lang === "sql" || lang === "mysql" || lang === "mariadb") return body;
    if (fallback === null) fallback = body;
  }
  if (fallback !== null) return fallback;
  const trimmed = text.trim();
  return /^(select|with|show|desc|describe|explain)\b/i.test(trimmed) ? trimmed : null;
}

/** The reply with fenced SQL blocks removed, for showing the prose part alone. */
export function stripSqlBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, "").trim();
}
