import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from "react";
import { useI18n } from "../i18n";
import { NUMERIC_TYPE, formatSqlValue, quoteIdent } from "../sqlText";
import type { Cell, DbError, MutationResult, ResultColumn } from "../types";
import DeleteRowsModal from "./DeleteRowsModal";

const GRID_PAGE_SIZE = 100;
/** Row index of the "new row" shown above the data while it is being typed. */
const PENDING_ROW = -1;

interface Props {
  columns: ResultColumn[];
  rows: Cell[][];
  /** Row number shown for the first row when the page does not start at the beginning. */
  offset?: number;
  /** Database name used when generating INSERT/UPDATE statements. */
  database?: string;
  /** Table name used when generating INSERT/UPDATE statements. */
  table?: string;
  /** Source SQL for query result grids, used to infer a single target table when possible. */
  sourceSql?: string;
  /** Primary key column names for generating concise UPDATE WHERE clauses. */
  primaryKeys?: string[];
  /** Optional refresh action shown in the cell context menu. */
  onRefresh?: () => void;
  /** Enables in-place editing. The grid must show a single base table with a primary key. */
  editable?: boolean;
  /** Column names that stay read-only: the primary key and generated columns. */
  readOnlyColumns?: string[];
  /** Increments to open a new pending row above the data. */
  newRowRequest?: number;
  /** Applies the edit of one cell; `null` stores SQL NULL. */
  onUpdateCell?: (row: number, column: number, value: string | null) => Promise<MutationResult>;
  /** Inserts a pending row. Only the typed columns are passed. */
  onInsertRow?: (values: PendingValue[]) => Promise<MutationResult>;
  onDeleteRows?: (rows: number[]) => Promise<MutationResult>;
}

/** A value typed into the pending row; `null` is an explicit NULL. */
export interface PendingValue {
  column: number;
  value: string | null;
}

interface CommitOptions {
  /** Move the selection on, as Tab does. */
  advance?: boolean;
  backward?: boolean;
  /** Insert the pending row now. */
  insert?: boolean;
  /** The commit was caused by focus leaving the editor. */
  fromBlur?: boolean;
}

/** What the callbacks handed to the rows read, so they keep one identity across renders. */
interface LiveState {
  startPendingRow: () => void;
  beginEdit: (row: number, column: number, initialText?: string, selectAll?: boolean) => void;
  commitEdit: (options?: CommitOptions) => Promise<void>;
  cancelEdit: () => void;
  editorKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  editorBlur: (event: ReactFocusEvent<HTMLTextAreaElement>) => void;
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, " ")
    .replace(/#[^\r\n]*/g, " ");
}

function inferTableFromSql(sourceSql: string | undefined, fallbackDb?: string): string | null {
  if (!sourceSql) return null;
  const cleaned = stripSqlComments(sourceSql).trim();
  if (!/^select\b/i.test(cleaned)) return null;
  if ((cleaned.match(/\bselect\b/gi) ?? []).length > 1) return null;
  if (/\b(join|union)\b/i.test(cleaned)) return null;
  const fromMatch = cleaned.match(
    /\bfrom\s+(`(?:[^`]|``)+`|[A-Za-z0-9_$]+)(?:\s*\.\s*(`(?:[^`]|``)+`|[A-Za-z0-9_$]+))?(?=\s|$|;|,|\bwhere\b|\border\b|\bgroup\b|\bhaving\b|\blimit\b)/i,
  );
  if (!fromMatch) return null;
  const afterFrom = cleaned.slice((fromMatch.index ?? 0) + fromMatch[0].length).trimStart();
  if (afterFrom.startsWith(",")) return null;
  const unquote = (part: string) =>
    part.startsWith("`") && part.endsWith("`") ? part.slice(1, -1).replace(/``/g, "`") : part;
  if (fromMatch[2]) {
    return `${quoteIdent(unquote(fromMatch[1]))}.${quoteIdent(unquote(fromMatch[2]))}`;
  }
  const tableName = unquote(fromMatch[1]);
  return fallbackDb ? `${quoteIdent(fallbackDb)}.${quoteIdent(tableName)}` : quoteIdent(tableName);
}

function resolveTargetTable(database?: string, table?: string, sourceSql?: string): string {
  if (database && table) return `${quoteIdent(database)}.${quoteIdent(table)}`;
  if (table) return quoteIdent(table);
  return inferTableFromSql(sourceSql, database) ?? "`table_name`";
}

function buildInsertSql(
  targetTable: string,
  columns: ResultColumn[],
  row: Cell[],
): string {
  const colList = columns.map((col) => quoteIdent(col.name)).join(", ");
  const valList = columns.map((col, idx) => formatSqlValue(row[idx] ?? null, col)).join(", ");
  return `INSERT INTO ${targetTable} (${colList}) VALUES (${valList});`;
}

function buildUpdateSql(
  targetTable: string,
  columns: ResultColumn[],
  row: Cell[],
  primaryKeys?: string[],
): string {
  const pkSet = new Set(primaryKeys ?? []);
  const pkIndices =
    pkSet.size > 0
      ? columns.map((col, idx) => (pkSet.has(col.name) ? idx : -1)).filter((idx) => idx >= 0)
      : [];
  const hasFullPk = pkSet.size > 0 && pkIndices.length === pkSet.size;
  const whereIndices = hasFullPk ? pkIndices : columns.map((_, idx) => idx);
  const setIndices =
    hasFullPk && columns.length > pkIndices.length
      ? columns.map((_, idx) => (pkSet.has(columns[idx].name) ? -1 : idx)).filter((idx) => idx >= 0)
      : columns.map((_, idx) => idx);

  const setClause = setIndices
    .map((idx) => `${quoteIdent(columns[idx].name)} = ${formatSqlValue(row[idx] ?? null, columns[idx])}`)
    .join(", ");
  const whereClause = whereIndices
    .map((idx) => {
      const val = row[idx] ?? null;
      return val === null
        ? `${quoteIdent(columns[idx].name)} IS NULL`
        : `${quoteIdent(columns[idx].name)} = ${formatSqlValue(val, columns[idx])}`;
    })
    .join(" AND ");
  return `UPDATE ${targetTable} SET ${setClause} WHERE ${whereClause};`;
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

function getRowIndicesFromDomSelection(tbody: HTMLTableSectionElement | null): number[] {
  if (!tbody) return [];
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return [];
  const rows = Array.from(tbody.querySelectorAll<HTMLTableRowElement>("tr[data-row-index]"));
  const matched = new Set<number>();
  for (let r = 0; r < selection.rangeCount; r++) {
    const range = selection.getRangeAt(r);
    for (const tr of rows) {
      if (!range.intersectsNode(tr)) continue;
      const trRange = document.createRange();
      trRange.selectNodeContents(tr);
      if (
        range.compareBoundaryPoints(Range.END_TO_START, trRange) >= 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, trRange) <= 0
      ) {
        continue;
      }
      const idx = Number(tr.dataset.rowIndex);
      if (Number.isInteger(idx)) matched.add(idx);
    }
  }
  return Array.from(matched).sort((a, b) => a - b);
}

function cellText(cell: Cell | undefined): string {
  return cell === undefined || cell === null ? "" : String(cell);
}

function previewText(cell: Cell | undefined): string {
  return cell === undefined ? "" : cell === null ? "NULL" : String(cell);
}

/** Binary cells stand in for bytes with a preview, which cannot be typed back as text. */
function isBinaryPreview(cell: Cell | undefined): boolean {
  return typeof cell === "string" && (cell.startsWith("[BLOB ") || cell === "<unreadable>");
}

interface EditorProps {
  value: string;
  saving: boolean;
  /** Replaces the whole value on focus; otherwise the caret goes to the end. */
  selectAll: boolean;
  onChange: (text: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur: (event: ReactFocusEvent<HTMLTextAreaElement>) => void;
}

function CellEditor({ value, saving, selectAll, onChange, onKeyDown, onBlur }: EditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);

  // Grows with the text so every line stays visible, and takes focus once on mount.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const border = element.offsetHeight - element.clientHeight;
    element.style.height = "0px";
    element.style.height = `${element.scrollHeight + border}px`;
    if (!focused.current) {
      focused.current = true;
      element.focus();
      if (selectAll) element.select();
      else element.setSelectionRange(value.length, value.length);
    }
  }, [value]);

  return (
    <textarea
      ref={ref}
      className="cell-editor"
      rows={1}
      value={value}
      readOnly={saving}
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    />
  );
}

interface RowProps {
  /** `undefined` occurs only in the pending row, for a cell that has not been typed yet. */
  cells: (Cell | undefined)[];
  numericFlags: boolean[];
  /** Per-cell read-only flags of this row. */
  readOnlyFlags: boolean[];
  dataIndex: number;
  displayNumber: number | string;
  isPending: boolean;
  isRowSelected: boolean;
  selectedColumn: number | null;
  /** Editor state while a cell of this row is being edited (decoupled from selection). */
  edit: { column: number; text: string; saving: boolean; selectAll: boolean } | null;
  canEdit: boolean;
  readOnlyTitle: string;
  onSelect: (event: MouseEvent, row: number, column: number) => void;
  onContextMenu: (event: MouseEvent, row: number, column: number) => void;
  onDoubleClick: (row: number, column: number) => void;
  onEditChange: (text: string) => void;
  onEditorKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onEditorBlur: (event: ReactFocusEvent<HTMLTextAreaElement>) => void;
}

const GridRow = memo(function GridRow({
  cells,
  numericFlags,
  readOnlyFlags,
  dataIndex,
  displayNumber,
  isPending,
  isRowSelected,
  selectedColumn,
  edit,
  canEdit,
  readOnlyTitle,
  onSelect,
  onContextMenu,
  onDoubleClick,
  onEditChange,
  onEditorKeyDown,
  onEditorBlur,
}: RowProps) {
  const rowClass = [isRowSelected ? "row-selected" : "", isPending ? "row-pending" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <tr data-row-index={dataIndex} className={rowClass || undefined}>
      <td
        className="row-number"
        onMouseDown={(event) => {
          if (event.shiftKey) event.preventDefault();
        }}
        onClick={(event) => onSelect(event, dataIndex, 0)}
        onContextMenu={(event) => onContextMenu(event, dataIndex, 0)}
      >
        {displayNumber}
      </td>
      {cells.map((value, columnIndex) => {
        const isSelected = selectedColumn === columnIndex;
        const readOnly = readOnlyFlags[columnIndex];
        const isEditing = edit !== null && edit.column === columnIndex;
        const className = [
          numericFlags[columnIndex] ? "numeric" : "",
          isSelected ? "selected" : "",
          readOnly ? "readonly" : "",
          isEditing ? "editing" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <td
            key={columnIndex}
            className={className || undefined}
            title={canEdit && readOnly ? readOnlyTitle : undefined}
            onMouseDown={(event) => {
              // A double-click opens the editor, so keep the browser from selecting a word first.
              if (event.shiftKey || (canEdit && !readOnly && event.detail === 2)) {
                event.preventDefault();
              }
            }}
            onClick={(event) => onSelect(event, dataIndex, columnIndex)}
            onDoubleClick={
              canEdit && !readOnly ? () => onDoubleClick(dataIndex, columnIndex) : undefined
            }
            onContextMenu={(event) => onContextMenu(event, dataIndex, columnIndex)}
          >
            {isEditing && edit ? (
              <CellEditor
                value={edit.text}
                saving={edit.saving}
                selectAll={edit.selectAll}
                onChange={onEditChange}
                onKeyDown={onEditorKeyDown}
                onBlur={onEditorBlur}
              />
            ) : value === undefined ? (
              ""
            ) : value === null ? (
              <span className="null">NULL</span>
            ) : (
              String(value)
            )}
          </td>
        );
      })}
    </tr>
  );
});

export default function ResultGrid({
  columns,
  rows,
  offset = 0,
  database,
  table,
  sourceSql,
  primaryKeys,
  onRefresh,
  editable = false,
  readOnlyColumns,
  newRowRequest = 0,
  onUpdateCell,
  onInsertRow,
  onDeleteRows,
}: Props) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set());
  const [copied, setCopied] = useState(false);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    row: number;
    column: number;
    targetRows: number[];
    selectedText: string;
  } | null>(null);
  const [page, setPage] = useState(0);
  const [editing, setEditingState] = useState<{ row: number; column: number } | null>(null);
  const [editText, setEditText] = useState("");
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<DbError | null>(null);
  /** Values typed into the pending row, keyed by column index; `null` is an explicit NULL. */
  const [pendingValues, setPendingValues] = useState<Map<number, string | null> | null>(null);
  const pendingValuesRef = useRef<Map<number, string | null> | null>(pendingValues);
  pendingValuesRef.current = pendingValues;
  /** Rows the delete confirmation is open for. */
  const [deleteRequest, setDeleteRequest] = useState<number[] | null>(null);
  const [mutationSeq, setMutationSeq] = useState(0);
  const toastTimerRef = useRef<number | null>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRowRef = useRef<number | null>(null);
  const selectedRowsRef = useRef(selectedRows);
  selectedRowsRef.current = selectedRows;
  /** The open editor, cleared synchronously so a late blur event cannot commit a closed cell. */
  const editingRef = useRef(editing);
  /** Set synchronously when an edit is being saved, before the `saving` state has rendered. */
  const busyRef = useRef(false);
  const selectAllRef = useRef(false);
  /** Set before a grid edit, so the row updates it causes leave the selection alone. */
  const keepSelectionRef = useRef(false);
  const lastNewRowRequest = useRef(newRowRequest);

  const canEdit = editable && onUpdateCell !== undefined;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const readOnlyFlags = useMemo(() => {
    const names = new Set(readOnlyColumns ?? []);
    return columns.map((column) => names.has(column.name));
  }, [columns, readOnlyColumns]);
  const editableColumns = useMemo(
    () => columns.map((_, index) => index).filter((index) => !readOnlyFlags[index]),
    [columns, readOnlyFlags],
  );
  // Read-only per cell: the column as a whole, or a binary value that is only shown as a preview.
  const rowReadOnlyFlags = useMemo(
    () =>
      rows.map((cells) =>
        cells.map((cell, index) => readOnlyFlags[index] || isBinaryPreview(cell)),
      ),
    [rows, readOnlyFlags],
  );
  const numericFlags = useMemo(
    () => columns.map((column) => NUMERIC_TYPE.test(column.typeName)),
    [columns],
  );

  useEffect(() => {
    setPage(0);
    setMenu(null);
    if (keepSelectionRef.current) return;
    editingRef.current = null;
    setSelected(null);
    setSelectedRows(new Set());
    anchorRowRef.current = null;
    setEditingState(null);
    setEditText("");
    setEditError(null);
  }, [rows, columns, offset]);

  // Declared after the rows effect on purpose: when a finished edit brings new rows, both
  // effects run in one commit and the selection must outlive it.
  useEffect(() => {
    keepSelectionRef.current = false;
  }, [mutationSeq]);

  // The pending row belongs to the page it was opened on.
  useEffect(() => {
    pendingValuesRef.current = null;
    setPendingValues(null);
    setDeleteRequest(null);
  }, [offset]);

  useEffect(() => {
    setCopied(false);
  }, [selected]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((message: string) => {
    setCopyToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setCopyToast(null);
      toastTimerRef.current = null;
    }, 1200);
  }, []);

  const handleSelectCell = useCallback((event: MouseEvent, row: number, column: number) => {
    // Keyboard editing works from the grid itself, so a click keeps the focus there.
    if (canEditRef.current) scrollRef.current?.focus({ preventScroll: true });
    const toggle = event.ctrlKey || event.metaKey;
    const range = event.shiftKey;

    if (range) {
      const anchor = anchorRowRef.current ?? row;
      const start = Math.min(anchor, row);
      const end = Math.max(anchor, row);
      const next = toggle ? new Set(selectedRowsRef.current) : new Set<number>();
      for (let i = start; i <= end; i++) next.add(i);
      setSelectedRows(next);
      setSelected({ row, column });
      return;
    }

    if (toggle) {
      const next = new Set(selectedRowsRef.current);
      if (next.has(row)) {
        next.delete(row);
      } else {
        next.add(row);
      }
      anchorRowRef.current = row;
      setSelectedRows(next);
      setSelected({ row, column });
      return;
    }

    // Preserve multi-row drag text selection instead of collapsing it on mouseup click.
    const domRows = getRowIndicesFromDomSelection(tbodyRef.current);
    if (domRows.length >= 2) {
      return;
    }

    anchorRowRef.current = row;
    setSelectedRows(new Set([row]));
    setSelected({ row, column });
  }, []);

  const handleCellContextMenu = useCallback((event: MouseEvent, row: number, column: number) => {
    event.preventDefault();
    event.stopPropagation();

    const selection = window.getSelection();
    const selectedText = selection && !selection.isCollapsed ? selection.toString() : "";
    const domRows = getRowIndicesFromDomSelection(tbodyRef.current);
    const currentSelectedRows = selectedRowsRef.current;

    let targetRows: number[];
    if (domRows.length >= 2) {
      targetRows = domRows;
    } else if (currentSelectedRows.size >= 2 && currentSelectedRows.has(row)) {
      targetRows = Array.from(currentSelectedRows).sort((a, b) => a - b);
    } else {
      targetRows = [row];
      anchorRowRef.current = row;
      setSelectedRows(new Set([row]));
      setSelected({ row, column });
    }

    setMenu({ x: event.clientX, y: event.clientY, row, column, targetRows, selectedText });
  }, []);

  const pageCount = Math.max(1, Math.ceil(rows.length / GRID_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const startIndex = currentPage * GRID_PAGE_SIZE;
  const visibleRows = rows.slice(startIndex, startIndex + GRID_PAGE_SIZE);

  const focusGrid = () => scrollRef.current?.focus({ preventScroll: true });

  /** Returns the focus to the grid unless it already moved on, e.g. to a toolbar button. */
  const refocusGrid = () => {
    const active = document.activeElement;
    if (active === document.body || active?.tagName === "TEXTAREA") focusGrid();
  };

  const cellAt = (row: number, column: number): Cell | undefined =>
    row === PENDING_ROW ? pendingValues?.get(column) : rows[row]?.[column];

  const isCellReadOnly = (column: number, cell: Cell | undefined) =>
    readOnlyFlags[column] || isBinaryPreview(cell);

  const closeEditor = () => {
    editingRef.current = null;
    setEditingState(null);
    setEditText("");
  };

  const beginEdit = (row: number, column: number, initialText?: string, selectAll = false) => {
    if (!canEdit || busyRef.current) return;
    const cell = cellAt(row, column);
    if (isCellReadOnly(column, cell)) return;
    setEditError(null);
    selectAllRef.current = selectAll;
    editingRef.current = { row, column };
    setEditingState({ row, column });
    setEditText(initialText ?? cellText(cell));
    setSelected({ row, column });
  };

  const cancelEdit = () => {
    closeEditor();
    focusGrid();
  };

  const scrollCellIntoView = (row: number, column: number) => {
    tbodyRef.current
      ?.querySelector<HTMLTableCellElement>(
        `tr[data-row-index="${row}"] td:nth-child(${column + 2})`,
      )
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const selectCell = (row: number, column: number) => {
    setSelected({ row, column });
    setSelectedRows(new Set([row]));
    anchorRowRef.current = row;
    scrollCellIntoView(row, column);
  };

  const moveSelection = (deltaRow: number, deltaColumn: number) => {
    const lastRow = rows.length - 1;
    if (lastRow < 0 && !pendingValues) return;
    const minRow = pendingValues ? PENDING_ROW : 0;
    const row = selected ? selected.row : minRow;
    const column = selected ? selected.column : 0;
    selectCell(
      Math.min(Math.max(row + deltaRow, minRow), lastRow),
      Math.min(Math.max(column + deltaColumn, 0), columns.length - 1),
    );
  };

  /** Moves on after a commit: along the row, wrapping to the previous or next row. */
  const moveFrom = (row: number, column: number, backward: boolean) => {
    if (row === PENDING_ROW) {
      // Inside the pending row only the editable columns are visited.
      const next = editableColumns.filter((index) => (backward ? index < column : index > column));
      if (next.length === 0) return null;
      const target = backward ? next[next.length - 1] : next[0];
      selectCell(PENDING_ROW, target);
      return { row: PENDING_ROW, column: target };
    }
    const step = backward ? -1 : 1;
    let nextRow = row;
    let nextColumn = column + step;
    if (nextColumn < 0) {
      nextColumn = columns.length - 1;
      nextRow = row - 1;
    } else if (nextColumn >= columns.length) {
      nextColumn = 0;
      nextRow = row + 1;
    }
    const minRow = pendingValues ? PENDING_ROW : 0;
    // Already at the edge of the grid: the selection stays where it is.
    if (nextRow < minRow || nextRow > rows.length - 1) return null;
    selectCell(nextRow, nextColumn);
    return { row: nextRow, column: nextColumn };
  };

  /** Opens the editor on a cell reached by Tab; read-only cells are only selected. */
  const moveToEditor = (target: { row: number; column: number } | null) => {
    if (target && !isCellReadOnly(target.column, cellAt(target.row, target.column))) {
      beginEdit(target.row, target.column, undefined, true);
    }
  };

  const startSaving = (keepSelection: boolean) => {
    busyRef.current = true;
    keepSelectionRef.current = keepSelection;
    setSaving(true);
  };

  const finishSaving = () => {
    busyRef.current = false;
    setSaving(false);
    setMutationSeq((seq) => seq + 1);
  };

  const insertPendingRow = async (values: Map<number, string | null>) => {
    if (!onInsertRow || busyRef.current) return;
    if (values.size === 0) {
      setEditError({ message: t("grid.edit.insertEmpty"), code: null });
      return;
    }
    startSaving(true);
    try {
      const result = await onInsertRow(Array.from(values, ([column, value]) => ({ column, value })));
      if (result.ok) {
        setEditError(null);
        pendingValuesRef.current = null;
        setPendingValues(null);
        editingRef.current = null;
        setEditingState(null);
        setEditText("");
        setSelected(null);
        setSelectedRows(new Set());
        anchorRowRef.current = null;
        refocusGrid();
        const id = result.outcome.lastInsertId;
        showToast(id ? t("grid.edit.insertedWithId", { id }) : t("grid.edit.inserted"));
      } else {
        setEditError(result.error);
      }
    } finally {
      finishSaving();
    }
  };

  const commitEdit = async (options: CommitOptions = {}) => {
    const current = editingRef.current;
    if (!current || busyRef.current) return;
    const { row, column } = current;
    // Tab keeps the flow going: the cell it moves to opens in the editor.
    const settle = () => {
      if (options.advance) moveToEditor(moveFrom(row, column, options.backward === true));
      else if (!options.fromBlur) refocusGrid();
    };

    const text = editText;
    const lastEditable = editableColumns[editableColumns.length - 1];
    const shouldInsertPending =
      row === PENDING_ROW &&
      (options.insert || (options.advance && !options.backward && column === lastEditable));

    // An editor that still shows the stored value commits nothing, whether it was never
    // typed in or changed back to the original text.
    if (text === cellText(cellAt(row, column))) {
      closeEditor();
      if (shouldInsertPending) {
        await insertPendingRow(pendingValuesRef.current ?? new Map());
      } else {
        settle();
      }
      return;
    }

    if (row === PENDING_ROW) {
      const next = new Map(pendingValuesRef.current);
      // An emptied cell counts as not typed; NULL is set from the context menu instead.
      if (text === "") next.delete(column);
      else next.set(column, text);
      pendingValuesRef.current = next;
      setPendingValues(next);
      closeEditor();
      if (shouldInsertPending) {
        await insertPendingRow(next);
      } else {
        settle();
      }
      return;
    }

    if (!onUpdateCell) return;
    startSaving(true);
    let result: MutationResult;
    try {
      result = await onUpdateCell(row, column, text);
    } catch (error) {
      result = { ok: false, error: { message: String(error), code: null } };
    } finally {
      // Before moving on: the editor of the next cell must not be refused as "still saving".
      finishSaving();
    }
    if (result.ok) {
      setEditError(null);
      closeEditor();
      settle();
      // The key matched nothing: the row was deleted or its key changed since it was read.
      if (result.outcome.rowsAffected === 0) showToast(t("grid.edit.rowMissing"));
    } else {
      // Keep the editor visible and re-anchor selection on it so the value can be corrected.
      setEditError(result.error);
      setSelected({ row, column });
      setSelectedRows(new Set([row]));
      anchorRowRef.current = row;
    }
  };

  const setCellNull = async (row: number, column: number) => {
    const cell = cellAt(row, column);
    if (!onUpdateCell || cell === null || isCellReadOnly(column, cell) || busyRef.current) return;
    if (row === PENDING_ROW) {
      const next = new Map(pendingValuesRef.current).set(column, null);
      pendingValuesRef.current = next;
      setPendingValues(next);
      return;
    }
    startSaving(true);
    let result: MutationResult;
    try {
      result = await onUpdateCell(row, column, null);
    } catch (error) {
      result = { ok: false, error: { message: String(error), code: null } };
    } finally {
      finishSaving();
    }
    if (result.ok) {
      setEditError(null);
      if (result.outcome.rowsAffected === 0) showToast(t("grid.edit.rowMissing"));
    } else {
      setEditError(result.error);
    }
  };

  const cancelPendingRow = () => {
    closeEditor();
    pendingValuesRef.current = null;
    setPendingValues(null);
    setEditError(null);
    focusGrid();
  };

  const startPendingRow = () => {
    if (!onInsertRow || busyRef.current || editableColumns.length === 0) return;
    setEditError(null);
    setPage(0);
    scrollRef.current?.scrollTo({ top: 0 });
    if (!pendingValuesRef.current) {
      const empty = new Map<number, string | null>();
      pendingValuesRef.current = empty;
      setPendingValues(empty);
    }
    beginEdit(PENDING_ROW, editableColumns[0]);
  };

  const confirmDelete = async (): Promise<MutationResult> => {
    if (!onDeleteRows || !deleteRequest) {
      return { ok: false, error: { message: "", code: null } };
    }
    if (busyRef.current) {
      return { ok: false, error: { message: t("common.executing"), code: null } };
    }
    startSaving(false);
    try {
      const result = await onDeleteRows(deleteRequest);
      if (result.ok) {
        setEditError(null);
        setDeleteRequest(null);
        setSelected(null);
        setSelectedRows(new Set());
        anchorRowRef.current = null;
        showToast(t("grid.edit.deleted", { count: result.outcome.rowsAffected }));
      }
      return result;
    } finally {
      finishSaving();
    }
  };

  const handleGridKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!canEdit || editingRef.current || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.nativeEvent.isComposing) return;
    const step: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    if (step[event.key]) {
      event.preventDefault();
      moveSelection(...step[event.key]);
      return;
    }
    if (!selected) return;
    if (event.key === "Enter" || event.key === "F2") {
      event.preventDefault();
      beginEdit(selected.row, selected.column, undefined, true);
    } else if (event.key === "Tab") {
      // Tab walks along the row instead of leaving the grid for the next control.
      event.preventDefault();
      const next = moveFrom(selected.row, selected.column, event.shiftKey);
      moveToEditor(next);
      // Past the last cell of the pending row, Tab inserts it just as it does while editing.
      if (!next && selected.row === PENDING_ROW && !event.shiftKey && pendingValues?.size) {
        void insertPendingRow(pendingValues);
      }
    } else if (event.key.length === 1) {
      // Typing over a selected cell starts the editor with that character.
      event.preventDefault();
      beginEdit(selected.row, selected.column, event.key);
    }
  };

  const live: LiveState = {
    startPendingRow,
    beginEdit,
    commitEdit,
    cancelEdit,
    editorKeyDown: (event) => {
      // Enter and Escape belong to an IME while it is composing.
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelEdit();
      } else if (event.key === "Enter" && !event.shiftKey) {
        // Shift+Enter keeps its newline, for multi-line text.
        event.preventDefault();
        event.stopPropagation();
        if (event.ctrlKey || event.metaKey) {
          void commitEdit(editing?.row === PENDING_ROW ? { insert: true } : { advance: true });
        } else {
          void commitEdit();
        }
      } else if (event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        void commitEdit({ advance: true, backward: event.shiftKey });
      }
    },
    editorBlur: (event) => {
      // Editing continues when the window itself loses focus (Alt+Tab, a dialog).
      if (!editingRef.current || busyRef.current || event.relatedTarget === null) return;
      void commitEdit({ fromBlur: true });
    },
  };
  const liveRef = useRef(live);
  liveRef.current = live;

  useEffect(() => {
    if (newRowRequest === lastNewRowRequest.current) return;
    lastNewRowRequest.current = newRowRequest;
    liveRef.current.startPendingRow();
  }, [newRowRequest]);

  // The rows keep these callbacks, so a keystroke in the editor re-renders nothing but the
  // row being edited.
  const handleDoubleClick = useCallback(
    (row: number, column: number) => liveRef.current.beginEdit(row, column),
    [],
  );
  const handleEditChange = useCallback((text: string) => setEditText(text), []);
  const handleEditorKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => liveRef.current.editorKeyDown(event),
    [],
  );
  const handleEditorBlur = useCallback(
    (event: ReactFocusEvent<HTMLTextAreaElement>) => liveRef.current.editorBlur(event),
    [],
  );

  if (columns.length === 0) {
    return <div className="empty-state">{t("grid.noColumns")}</div>;
  }

  const selectedCell = selected ? cellAt(selected.row, selected.column) : null;
  const menuCell = menu ? cellAt(menu.row, menu.column) : undefined;
  const menuTargetRows = menu
    ? menu.targetRows.map((idx) => rows[idx]).filter((r): r is Cell[] => Array.isArray(r))
    : [];
  const menuRowCount = menuTargetRows.length;
  const menuOnPending = menu?.row === PENDING_ROW;
  const menuCellReadOnly = menu ? isCellReadOnly(menu.column, menuCell) : true;
  const deletableRows = menu ? menu.targetRows.filter((idx) => idx !== PENDING_ROW) : [];
  const targetTable = resolveTargetTable(database, table, sourceSql);
  const pendingCells = pendingValues
    ? columns.map((_, index) => pendingValues.get(index))
    : undefined;
  const readOnlyTitle = t("grid.edit.readOnlyCell");
  const editFor = (row: number) =>
    editing?.row === row
      ? { column: editing.column, text: editText, saving, selectAll: selectAllRef.current }
      : null;
  const menuHeight = 155 + (onRefresh ? 35 : 0) + (canEdit ? 95 : 0);

  return (
    <div className="grid-area">
      <div
        className={`grid-scroll${canEdit ? " editable" : ""}`}
        ref={scrollRef}
        tabIndex={canEdit ? -1 : undefined}
        onKeyDown={canEdit ? handleGridKeyDown : undefined}
      >
        <table className="grid data-grid">
          <thead>
            <tr>
              <th className="row-number" />
              {columns.map((column, index) => (
                <th key={index} title={column.typeName}>
                  {column.name}
                  <span className="column-type">{column.typeName}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={tbodyRef}>
            {pendingCells && (
              <GridRow
                key="pending"
                cells={pendingCells}
                numericFlags={numericFlags}
                readOnlyFlags={readOnlyFlags}
                dataIndex={PENDING_ROW}
                displayNumber="+"
                isPending
                isRowSelected={selected?.row === PENDING_ROW}
                selectedColumn={selected?.row === PENDING_ROW ? selected.column : null}
                edit={editFor(PENDING_ROW)}
                canEdit={canEdit}
                readOnlyTitle={readOnlyTitle}
                onSelect={handleSelectCell}
                onContextMenu={handleCellContextMenu}
                onDoubleClick={handleDoubleClick}
                onEditChange={handleEditChange}
                onEditorKeyDown={handleEditorKeyDown}
                onEditorBlur={handleEditorBlur}
              />
            )}
            {visibleRows.map((row, rowIndex) => {
              const dataIndex = startIndex + rowIndex;
              return (
                <GridRow
                  key={dataIndex}
                  cells={row}
                  numericFlags={numericFlags}
                  readOnlyFlags={rowReadOnlyFlags[dataIndex]}
                  dataIndex={dataIndex}
                  displayNumber={offset + dataIndex + 1}
                  isPending={false}
                  isRowSelected={selectedRows.has(dataIndex)}
                  selectedColumn={selected?.row === dataIndex ? selected.column : null}
                  edit={editFor(dataIndex)}
                  canEdit={canEdit}
                  readOnlyTitle={readOnlyTitle}
                  onSelect={handleSelectCell}
                  onContextMenu={handleCellContextMenu}
                  onDoubleClick={handleDoubleClick}
                  onEditChange={handleEditChange}
                  onEditorKeyDown={handleEditorKeyDown}
                  onEditorBlur={handleEditorBlur}
                />
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && !pendingCells && <div className="empty-state">{t("grid.zeroRows")}</div>}
      </div>
      {rows.length > GRID_PAGE_SIZE && (
        <div className="grid-footer">
          <div className="pager">
            <button disabled={currentPage === 0} onClick={() => setPage(0)} aria-label={t("common.firstPage")}>
              «
            </button>
            <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
              {t("common.previousPage")}
            </button>
            <span>
              {t("grid.pageSummary", {
                page: currentPage + 1,
                pages: pageCount,
                pageSize: GRID_PAGE_SIZE,
                total: rows.length,
              })}
            </span>
            <button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>
              {t("common.nextPage")}
            </button>
            <button
              disabled={currentPage + 1 >= pageCount}
              onClick={() => setPage(pageCount - 1)}
              aria-label={t("common.lastPage")}
            >
              »
            </button>
          </div>
        </div>
      )}
      {pendingCells && onInsertRow && (
        <div className="grid-edit-bar pending">
          <span>{t("grid.edit.newRowHint")}</span>
          <span className="grid-edit-spacer" />
          <button
            type="button"
            className="primary"
            disabled={saving}
            onClick={() => {
              const values = pendingValuesRef.current;
              if (values) void insertPendingRow(values);
            }}
          >
            {t("grid.edit.insert")}
          </button>
          <button type="button" disabled={saving} onClick={cancelPendingRow}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {editError && (
        <div className="grid-edit-bar error" role="alert">
          <span>
            {editError.code && `[${editError.code}] `}
            {editError.message}
          </span>
          <span className="grid-edit-spacer" />
          <button type="button" aria-label={t("common.close")} onClick={() => setEditError(null)}>
            ×
          </button>
        </div>
      )}
      {selected && (
        <div className="cell-preview-wrap">
          <div className="cell-preview-bar">
            <span>
              {columns[selected.column]?.name}
              <span className="column-type">{columns[selected.column]?.typeName}</span>
            </span>
            <div className="cell-preview-actions">
              <button
                type="button"
                onClick={() => {
                  void writeClipboardText(previewText(selectedCell)).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1200);
                  });
                }}
              >
                {copied ? t("common.copied") : t("common.copy")}
              </button>
              <button type="button" aria-label={t("grid.closePreview")} onClick={() => setSelected(null)}>
                ×
              </button>
            </div>
          </div>
          <pre className="cell-preview">{previewText(selectedCell)}</pre>
        </div>
      )}
      {copyToast && <div className="grid-copy-toast">{copyToast}</div>}
      {menu && (
        <div
          className="context-menu-backdrop"
          onMouseDown={() => setMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(null);
          }}
        />
      )}
      {menu && (menuRowCount > 0 || menuOnPending) && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 230)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - menuHeight)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menu.selectedText && menuRowCount > 1 && (
            <button
              onClick={() => {
                const text = menu.selectedText;
                setMenu(null);
                void writeClipboardText(text).then(() => showToast(t("grid.copiedSelected")));
              }}
            >
              {t("grid.copySelected")}
            </button>
          )}
          <button
            onClick={() => {
              setMenu(null);
              void writeClipboardText(previewText(menuCell)).then(() =>
                showToast(t("grid.copiedCell")),
              );
            }}
          >
            {t("grid.copyCell")}
          </button>
          {menuRowCount > 0 && (
            <>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  const sqlText = menuTargetRows
                    .map((row) => buildInsertSql(targetTable, columns, row))
                    .join("\n");
                  setMenu(null);
                  void writeClipboardText(sqlText).then(() =>
                    showToast(
                      menuRowCount > 1
                        ? t("grid.copiedInsertMulti", { count: menuRowCount })
                        : t("grid.copiedInsert"),
                    ),
                  );
                }}
              >
                {menuRowCount > 1
                  ? t("grid.copyInsertMulti", { count: menuRowCount })
                  : t("grid.copyInsert")}
              </button>
              <button
                onClick={() => {
                  const sqlText = menuTargetRows
                    .map((row) => buildUpdateSql(targetTable, columns, row, primaryKeys))
                    .join("\n");
                  setMenu(null);
                  void writeClipboardText(sqlText).then(() =>
                    showToast(
                      menuRowCount > 1
                        ? t("grid.copiedUpdateMulti", { count: menuRowCount })
                        : t("grid.copiedUpdate"),
                    ),
                  );
                }}
              >
                {menuRowCount > 1
                  ? t("grid.copyUpdateMulti", { count: menuRowCount })
                  : t("grid.copyUpdate")}
              </button>
            </>
          )}
          {canEdit && (
            <>
              <div className="menu-divider" />
              {(menuRowCount === 1 || menuOnPending) && (
                <button
                  disabled={menuCellReadOnly || saving}
                  onClick={() => {
                    setMenu(null);
                    beginEdit(menu.row, menu.column);
                  }}
                >
                  {t("grid.edit.editCell")}
                </button>
              )}
              {(menuRowCount === 1 || menuOnPending) && (
                <button
                  disabled={menuCellReadOnly || menuCell === null || saving}
                  onClick={() => {
                    setMenu(null);
                    void setCellNull(menu.row, menu.column);
                  }}
                >
                  {t("grid.edit.setNull")}
                </button>
              )}
              {onDeleteRows && deletableRows.length > 0 && (
                <button
                  className="danger"
                  onClick={() => {
                    setMenu(null);
                    setDeleteRequest(deletableRows);
                  }}
                >
                  {deletableRows.length > 1
                    ? t("grid.edit.deleteRows", { count: deletableRows.length })
                    : t("grid.edit.deleteRow")}
                </button>
              )}
            </>
          )}
          {onRefresh && (
            <>
              <div className="menu-divider" />
              <button
                onClick={() => {
                  setMenu(null);
                  onRefresh();
                }}
              >
                {t("common.refresh")}
              </button>
            </>
          )}
        </div>
      )}
      {deleteRequest && onDeleteRows && (
        <DeleteRowsModal
          tableName={database && table ? `${database}.${table}` : (table ?? targetTable)}
          targetTable={targetTable}
          columns={columns}
          keyColumns={primaryKeys ?? []}
          rows={deleteRequest.map((idx) => rows[idx]).filter((r): r is Cell[] => Array.isArray(r))}
          onConfirm={confirmDelete}
          onClose={() => setDeleteRequest(null)}
        />
      )}
    </div>
  );
}
