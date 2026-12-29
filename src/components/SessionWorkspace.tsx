import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { api, toDbError } from "../api";
import { formatLocaleNumber, t as translateGlobal, useI18n } from "../i18n";
import type {
  Cell,
  CellChange,
  ColumnInfo,
  DbError,
  DbType,
  FilterCondition,
  FilterOp,
  IndexInfo,
  MutationResult,
  QueryResult,
  RowKey,
  SessionInfo,
  SqlBatchRow,
  TableInfo,
  TableMeta,
  TablePage,
} from "../types";
import ColumnsTable from "./ColumnsTable";
import IndexTable from "./IndexTable";
import ResultGrid, { type PendingValue } from "./ResultGrid";
import SqlEditor from "./SqlEditor";

type TableTab = "data" | "structure" | "index";

interface SqlTabItem {
  id: number;
  kind: "sql";
  profileId: string;
  database: string;
  title: string;
  initialSql: string;
  /** Pending request to replace the editor content, e.g. from the AI chat window. */
  sqlRequest: SqlRequest | null;
}

type TabItem =
  | SqlTabItem
  | {
      id: number;
      kind: "table";
      profileId: string;
      title: string;
      database: string;
      table: string;
      initialTableTab: TableTab;
      tableTabRequest: { tab: TableTab; nonce: number } | null;
    };

export interface ConnectedSessionEntry {
  profileId: string;
  name: string;
  dbType: DbType;
  session: SessionInfo;
  selectedDatabase: string;
  refreshToken: number;
}

export interface SqlRequest {
  sql: string;
  run: boolean;
  /** Connection and database the SQL was written for; the tab is aligned to them. */
  profileId: string;
  database: string;
  nonce: number;
}

export type ViewRequest =
  | { kind: "sql"; profileId: string; database?: string; nonce: number; sql?: string }
  | { kind: "objects"; profileId: string; database: string; nonce: number }
  | {
      kind: "table";
      profileId: string;
      database: string;
      table: string;
      tab?: TableTab;
      nonce: number;
    };

export type TableMutation =
  | {
      kind: "rename";
      profileId: string;
      database: string;
      table: string;
      newName: string;
      nonce: number;
    }
  | { kind: "drop"; profileId: string; database: string; table: string; nonce: number }
  | { kind: "dropDatabase"; profileId: string; database: string; nonce: number }
  | { kind: "disconnect"; profileId: string; nonce: number };

const CONNECTION_COLORS = [
  "#5a9cff",
  "#56d68a",
  "#f5b942",
  "#c678dd",
  "#ff7b72",
  "#4ec9b0",
];

function connectionColor(profileId: string): string {
  let hash = 0;
  for (let i = 0; i < profileId.length; i++) {
    hash = (hash * 31 + profileId.charCodeAt(i)) | 0;
  }
  return CONNECTION_COLORS[Math.abs(hash) % CONNECTION_COLORS.length];
}

const OBJECTS_TAB_ID = "objects";
const DRAG_THRESHOLD_PX = 5;
const AUTO_SCROLL_EDGE_PX = 28;
const AUTO_SCROLL_MAX_STEP = 12;

type ResultSetItem = {
  id: number;
  sql: string;
  result: QueryResult;
};

type DragReorderState = {
  dragId: number;
  fromIndex: number;
  targetIndex: number;
  shifts: number[];
};

function reorderItems<T extends { id: number }>(
  items: T[],
  fromId: number,
  targetIndex: number,
): T[] {
  const fromIndex = items.findIndex((item) => item.id === fromId);
  if (fromIndex === -1) return items;
  const bounded = Math.max(0, Math.min(items.length - 1, targetIndex));
  if (bounded === fromIndex) return items;
  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(bounded, 0, moved);
  return next;
}

function calcTargetIndex(origRects: DOMRect[], fromIndex: number, pointerX: number): number {
  if (origRects.length === 0) return fromIndex;
  const fromCenter = origRects[fromIndex].left + origRects[fromIndex].width / 2;
  if (pointerX >= fromCenter) {
    let target = fromIndex;
    for (let i = fromIndex + 1; i < origRects.length; i++) {
      const mid = origRects[i].left + origRects[i].width / 2;
      if (pointerX > mid) target = i;
      else break;
    }
    return target;
  }
  let target = fromIndex;
  for (let i = fromIndex - 1; i >= 0; i--) {
    const mid = origRects[i].left + origRects[i].width / 2;
    if (pointerX < mid) target = i;
    else break;
  }
  return target;
}

function computeShifts(origRects: DOMRect[], fromIndex: number, targetIndex: number): number[] {
  const count = origRects.length;
  const shifts = new Array<number>(count).fill(0);
  if (count < 2 || fromIndex === targetIndex) return shifts;
  const gap = Math.max(0, origRects[1].left - origRects[0].right);
  const draggedSpan = origRects[fromIndex].width + gap;
  if (targetIndex > fromIndex) {
    for (let i = fromIndex + 1; i <= targetIndex; i++) {
      shifts[i] = -draggedSpan;
    }
    shifts[fromIndex] = origRects[targetIndex].right - origRects[fromIndex].right;
  } else {
    for (let i = targetIndex; i < fromIndex; i++) {
      shifts[i] = draggedSpan;
    }
    shifts[fromIndex] = origRects[targetIndex].left - origRects[fromIndex].left;
  }
  return shifts;
}

function createDragGhost(sourceEl: HTMLElement, rect: DOMRect): HTMLElement {
  const ghost = sourceEl.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-tab-id");
  ghost.removeAttribute("data-reorder-id");
  ghost.removeAttribute("title");
  ghost.querySelector(".tab-close")?.remove();

  const computed = window.getComputedStyle(sourceEl);
  ghost.classList.add("tab-drag-ghost");
  ghost.style.width = `${rect.width}px`;
  ghost.style.height = `${rect.height}px`;
  ghost.style.left = "0px";
  ghost.style.top = "0px";
  ghost.style.display = computed.display;
  ghost.style.alignItems = computed.alignItems;
  ghost.style.justifyContent = computed.justifyContent;
  ghost.style.gap = computed.gap;
  ghost.style.padding = computed.padding;
  ghost.style.font = computed.font;
  ghost.style.lineHeight = computed.lineHeight;
  ghost.style.borderRadius = computed.borderRadius;
  ghost.style.whiteSpace = computed.whiteSpace;
  ghost.style.boxSizing = "border-box";
  document.body.appendChild(ghost);
  return ghost;
}

function useTabReorder({
  containerRef,
  itemCount,
  ignoreSelector,
  onReorder,
}: {
  containerRef: RefObject<HTMLElement | null>;
  itemCount: number;
  ignoreSelector?: string;
  onReorder: (fromId: number, targetIndex: number) => void;
}) {
  const [dragState, setDragState] = useState<DragReorderState | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
      }
    };
  }, []);

  const consumeSuppressedClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    return true;
  }, []);

  const startDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, dragId: number, fromIndex: number) => {
      if (event.button !== 0 || itemCount < 2) return;
      if (ignoreSelector && (event.target as HTMLElement).closest(ignoreSelector)) return;
      const container = containerRef.current;
      const sourceEl = event.currentTarget;
      if (!container) return;

      cleanupRef.current?.();

      const startX = event.clientX;
      const startScrollLeft = container.scrollLeft;
      let active = false;
      let lastClientX = startX;
      let currentTargetIndex = fromIndex;
      let origRects: DOMRect[] = [];
      let startRect: DOMRect | null = null;
      let ghostEl: HTMLElement | null = null;
      let rafId: number | null = null;

      const positionGhost = (clientX: number) => {
        if (!ghostEl || !startRect) return;
        const containerRect = container.getBoundingClientRect();
        const rawX = startRect.left + (clientX - startX);
        const minX = containerRect.left - 6;
        const maxX = Math.max(minX, containerRect.right - startRect.width + 6);
        const clampedX = Math.min(maxX, Math.max(minX, rawX));
        const topY = startRect.top - 2;
        ghostEl.style.transform = `translate3d(${clampedX}px, ${topY}px, 0) scale(1.03)`;
      };

      const updateTarget = (clientX: number) => {
        if (origRects.length === 0) return;
        const scrollDelta = container.scrollLeft - startScrollLeft;
        const pointerX = clientX + scrollDelta;
        const nextTarget = calcTargetIndex(origRects, fromIndex, pointerX);
        if (nextTarget !== currentTargetIndex) {
          currentTargetIndex = nextTarget;
          setDragState({
            dragId,
            fromIndex,
            targetIndex: nextTarget,
            shifts: computeShifts(origRects, fromIndex, nextTarget),
          });
        }
      };

      const stopAutoScroll = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      };

      const tickAutoScroll = () => {
        rafId = null;
        if (!active) return;
        const rect = container.getBoundingClientRect();
        let delta = 0;
        if (lastClientX < rect.left + AUTO_SCROLL_EDGE_PX) {
          delta = -Math.min(
            AUTO_SCROLL_MAX_STEP,
            Math.ceil((rect.left + AUTO_SCROLL_EDGE_PX - lastClientX) / 3),
          );
        } else if (lastClientX > rect.right - AUTO_SCROLL_EDGE_PX) {
          delta = Math.min(
            AUTO_SCROLL_MAX_STEP,
            Math.ceil((lastClientX - (rect.right - AUTO_SCROLL_EDGE_PX)) / 3),
          );
        }
        if (delta !== 0) {
          const before = container.scrollLeft;
          container.scrollLeft += delta;
          if (container.scrollLeft !== before) {
            updateTarget(lastClientX);
          }
          rafId = window.requestAnimationFrame(tickAutoScroll);
        }
      };

      const scheduleAutoScroll = () => {
        if (rafId === null && active) {
          rafId = window.requestAnimationFrame(tickAutoScroll);
        }
      };

      const markSuppressClick = () => {
        suppressClickRef.current = true;
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
        }
        suppressTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false;
          suppressTimerRef.current = null;
        }, 0);
      };

      const cleanup = () => {
        stopAutoScroll();
        ghostEl?.remove();
        ghostEl = null;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyDown);
        container.classList.remove("is-tab-reordering");
        document.body.classList.remove("is-tab-dragging");
        cleanupRef.current = null;
      };

      const onMove = (ev: PointerEvent) => {
        lastClientX = ev.clientX;
        if (!active) {
          if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX) return;
          const els = Array.from(container.querySelectorAll<HTMLElement>("[data-reorder-id]"));
          origRects = els.map((el) => el.getBoundingClientRect());
          if (fromIndex < 0 || fromIndex >= origRects.length) {
            cleanup();
            return;
          }
          startRect = origRects[fromIndex];
          active = true;
          container.classList.add("is-tab-reordering");
          document.body.classList.add("is-tab-dragging");
          window.getSelection()?.removeAllRanges();
          ghostEl = createDragGhost(sourceEl, startRect);
          positionGhost(ev.clientX);
          const scrollDelta = container.scrollLeft - startScrollLeft;
          currentTargetIndex = calcTargetIndex(origRects, fromIndex, ev.clientX + scrollDelta);
          setDragState({
            dragId,
            fromIndex,
            targetIndex: currentTargetIndex,
            shifts: computeShifts(origRects, fromIndex, currentTargetIndex),
          });
        } else {
          ev.preventDefault();
          positionGhost(ev.clientX);
          updateTarget(ev.clientX);
        }
        scheduleAutoScroll();
      };

      const finish = (commit: boolean) => {
        const wasActive = active;
        const targetIndex = currentTargetIndex;
        cleanup();
        if (wasActive) {
          setDragState(null);
          markSuppressClick();
          if (commit && targetIndex !== fromIndex) {
            onReorderRef.current(dragId, targetIndex);
          }
        }
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") finish(false);
      };

      cleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown);
    },
    [containerRef, ignoreSelector, itemCount],
  );

  const getItemDragClass = useCallback(
    (itemId: number) => {
      if (!dragState) return "";
      return dragState.dragId === itemId ? "tab-drag-placeholder" : "";
    },
    [dragState],
  );

  const getItemDragStyle = useCallback(
    (index: number) => {
      if (!dragState) return undefined;
      const shift = dragState.shifts[index] ?? 0;
      return shift === 0 ? undefined : { transform: `translate3d(${shift}px, 0, 0)` };
    },
    [dragState],
  );

  return { startDrag, consumeSuppressedClick, getItemDragClass, getItemDragStyle };
}

type Load<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; data: T }
  | { status: "error"; error: DbError };

const IDLE: Load<never> = { status: "idle" };
const PAGE_SIZE = 100;
const FILTER_OPS: FilterOp[] = [
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "LIKE",
  "NOT LIKE",
  "IS NULL",
  "IS NOT NULL",
];

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

export function templateSql(database: string, table: string): string {
  return `SELECT *\nFROM ${quoteIdent(database)}.${quoteIdent(table)}\nLIMIT 100;`;
}

function formatTotal(total: number | string): string {
  return typeof total === "string" ? total : formatLocaleNumber(total);
}

function pageCount(total: number | string): number {
  return Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
}

/** Whether `extra` marks a generated column. `DEFAULT_GENERATED` alone only describes the default. */
function isGeneratedColumn(extra: string): boolean {
  return /^(VIRTUAL|STORED|PERSISTENT)\b|\bGENERATED\b/i.test(
    extra.replace(/\bDEFAULT_GENERATED\b/gi, ""),
  );
}

/** Primary key types that cannot be matched safely from grid display text. */
function isUnsupportedKeyType(columnType: string): boolean {
  return /^(bit|binary|varbinary|tinyblob|blob|mediumblob|longblob|geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection|vector)\b/i.test(
    columnType.trim(),
  );
}

function describeResult(result: QueryResult | TablePage): string {
  if ("totalRows" in result) {
    return translateGlobal("workspace.elapsedAndTotal", {
      ms: result.elapsedMs,
      total: formatTotal(result.totalRows),
    });
  }
  const parts = [translateGlobal("workspace.elapsedMs", { ms: result.elapsedMs })];
  if (result.rowsAffected !== null) {
    parts.push(
      translateGlobal("workspace.rowsAffected", {
        count: formatLocaleNumber(result.rowsAffected),
      }),
    );
    if (result.lastInsertId) {
      parts.push(translateGlobal("workspace.lastInsertId", { id: result.lastInsertId }));
    }
  } else {
    parts.push(
      translateGlobal("workspace.rowsFetched", {
        count: formatLocaleNumber(result.rows.length),
      }),
    );
  }
  return parts.join(" · ");
}

function Status<T>({ load, describe }: { load: Load<T>; describe: (data: T) => string }) {
  const { t } = useI18n();
  switch (load.status) {
    case "idle":
      return <div className="status-line">{t("common.ready")}</div>;
    case "loading":
      return <div className="status-line">{t("common.loading")}</div>;
    case "error":
      return (
        <div className="error-box">
          {load.error.code && <span className="error-code">[{load.error.code}]</span>}
          {load.error.message}
        </div>
      );
    case "done":
      return <div className="status-line">{describe(load.data)}</div>;
  }
}

interface Props {
  hidden?: boolean;
  sessions: ConnectedSessionEntry[];
  activeProfileId: string;
  activeDatabase: string;
  viewRequest: ViewRequest | null;
  tableMutation: TableMutation | null;
  sqlRequest: SqlRequest | null;
  onSelectedDatabaseChange: (profileId: string, database: string) => void;
  onActiveConnectionChange: (profileId: string) => void;
  onActiveTableChange: (
    table: { connectionId: string; database: string; table: string } | null,
  ) => void;
  onRefreshTables: (profileId: string, database: string) => void;
  onRenameTable: (profileId: string, database: string, table: string, isView: boolean) => void;
  onDuplicateTable: (profileId: string, database: string, table: string) => void;
  onEmptyTable: (profileId: string, database: string, table: string) => void;
  onTruncateTable: (profileId: string, database: string, table: string) => void;
  onDropTable: (profileId: string, database: string, table: string, isView: boolean) => void;
}

export default function SessionWorkspace({
  hidden = false,
  sessions,
  activeProfileId,
  activeDatabase,
  viewRequest,
  tableMutation,
  sqlRequest,
  onSelectedDatabaseChange,
  onActiveConnectionChange,
  onActiveTableChange,
  onRefreshTables,
  onRenameTable,
  onDuplicateTable,
  onEmptyTable,
  onTruncateTable,
  onDropTable,
}: Props) {
  const { t } = useI18n();
  const nextIdRef = useRef(2);
  const sessionMap = new Map(sessions.map((entry) => [entry.profileId, entry]));
  const connectedProfiles = sessions.map((entry) => ({
    id: entry.profileId,
    name: entry.name,
  }));
  const objectsEntry = sessionMap.get(activeProfileId) ?? sessions[0] ?? null;
  const objectsDatabase =
    objectsEntry?.profileId === activeProfileId
      ? activeDatabase
      : (objectsEntry?.selectedDatabase ?? "");

  function makeSqlTab(profileId: string, database: string, sqlText: string): SqlTabItem {
    nextIdRef.current += 1;
    return {
      id: nextIdRef.current,
      kind: "sql",
      profileId,
      database,
      title: "",
      initialSql: sqlText,
      sqlRequest: null,
    };
  }

  function makeTableTab(
    profileId: string,
    database: string,
    table: string,
    subTab?: TableTab,
  ): TabItem {
    nextIdRef.current += 1;
    return {
      id: nextIdRef.current,
      kind: "table",
      profileId,
      title: `${database}.${table}`,
      database,
      table,
      initialTableTab: subTab ?? "data",
      tableTabRequest: null,
    };
  }

  const [{ tabs, activeTabId }, setTabState] = useState<{
    tabs: TabItem[];
    activeTabId: number | typeof OBJECTS_TAB_ID | null;
  }>(() => {
    const initialRequest =
      viewRequest && sessionMap.has(viewRequest.profileId) ? viewRequest : null;
    const initialProfileId = initialRequest?.profileId ?? activeProfileId;
    const initialDb =
      initialRequest && "database" in initialRequest && initialRequest.database
        ? initialRequest.database
        : (sessionMap.get(initialProfileId)?.selectedDatabase ?? activeDatabase);
    if (initialRequest?.kind === "table") {
      const first: TabItem = {
        id: 1,
        kind: "table",
        profileId: initialProfileId,
        title: `${initialRequest.database}.${initialRequest.table}`,
        database: initialRequest.database,
        table: initialRequest.table,
        initialTableTab: initialRequest.tab ?? "data",
        tableTabRequest: null,
      };
      return { tabs: [first], activeTabId: first.id };
    }
    if (initialRequest?.kind === "sql") {
      const first: TabItem = {
        id: 1,
        kind: "sql",
        profileId: initialProfileId,
        database: initialDb,
        title: "",
        initialSql: initialRequest.sql ?? "",
        sqlRequest: null,
      };
      return { tabs: [first], activeTabId: first.id };
    }
    return { tabs: [], activeTabId: OBJECTS_TAB_ID };
  });

  const lastRequestNonce = useRef(viewRequest?.nonce ?? 0);
  const lastMutationNonce = useRef(tableMutation?.nonce ?? 0);
  const lastSqlRequestNonce = useRef(sqlRequest?.nonce ?? 0);

  useEffect(() => {
    if (!sqlRequest || sqlRequest.nonce === lastSqlRequestNonce.current) return;
    lastSqlRequestNonce.current = sqlRequest.nonce;
    const { profileId, database: requestDatabase } = sqlRequest;

    setTabState((prev) => {
      const active = prev.tabs.find((tab) => tab.id === prev.activeTabId);
      const target =
        active?.kind === "sql" ? active : makeSqlTab(profileId, requestDatabase, "");
      // The SQL is only valid where it was generated, so re-point the tab there.
      const next: SqlTabItem = { ...target, profileId, database: requestDatabase, sqlRequest };
      return active === target
        ? { ...prev, tabs: prev.tabs.map((tab) => (tab.id === target.id ? next : tab)) }
        : { tabs: [...prev.tabs, next], activeTabId: next.id };
    });
    const entry = sessions.find((item) => item.profileId === profileId);
    if (entry && entry.selectedDatabase !== requestDatabase) {
      onSelectedDatabaseChange(profileId, requestDatabase);
    }
  }, [sqlRequest, sessions, onSelectedDatabaseChange]);

  useEffect(() => {
    if (!tableMutation || tableMutation.nonce === lastMutationNonce.current) return;
    lastMutationNonce.current = tableMutation.nonce;

    setTabState((prev) => {
      if (tableMutation.kind === "rename") {
        return {
          ...prev,
          tabs: prev.tabs.map((tab) =>
            tab.kind === "table" &&
            tab.profileId === tableMutation.profileId &&
            tab.database === tableMutation.database &&
            tab.table === tableMutation.table
              ? {
                  ...tab,
                  table: tableMutation.newName,
                  title: `${tab.database}.${tableMutation.newName}`,
                }
              : tab,
          ),
        };
      }
      const shouldClose = (tab: TabItem) => {
        if (tab.profileId !== tableMutation.profileId) return false;
        if (tableMutation.kind === "disconnect") return true;
        if (tab.kind !== "table") return false;
        if (tableMutation.kind === "dropDatabase") {
          return tab.database === tableMutation.database;
        }
        return tab.database === tableMutation.database && tab.table === tableMutation.table;
      };
      const remaining = prev.tabs.filter((tab) => !shouldClose(tab));
      if (remaining.length === prev.tabs.length) return prev;
      const activeStillExists =
        prev.activeTabId === OBJECTS_TAB_ID || remaining.some((tab) => tab.id === prev.activeTabId);
      return {
        tabs: remaining,
        activeTabId: activeStillExists
          ? prev.activeTabId
          : remaining.length > 0
            ? remaining[remaining.length - 1].id
            : OBJECTS_TAB_ID,
      };
    });
  }, [tableMutation]);

  useEffect(() => {
    if (!viewRequest || viewRequest.nonce === lastRequestNonce.current) return;
    lastRequestNonce.current = viewRequest.nonce;

    if (viewRequest.kind === "sql") {
      const db =
        viewRequest.database ?? sessionMap.get(viewRequest.profileId)?.selectedDatabase ?? "";
      const created = makeSqlTab(viewRequest.profileId, db, viewRequest.sql ?? "");
      setTabState((prev) => ({ tabs: [...prev.tabs, created], activeTabId: created.id }));
      return;
    }

    if (viewRequest.kind === "objects") {
      setTabState((prev) => ({ ...prev, activeTabId: OBJECTS_TAB_ID }));
      return;
    }

    const candidate = makeTableTab(
      viewRequest.profileId,
      viewRequest.database,
      viewRequest.table,
      viewRequest.tab,
    );
    setTabState((prev) => {
      const existing = prev.tabs.find(
        (tab) =>
          tab.kind === "table" &&
          tab.profileId === viewRequest.profileId &&
          tab.database === viewRequest.database &&
          tab.table === viewRequest.table,
      );
      if (existing && existing.kind === "table") {
        const requestNonce = viewRequest.nonce;
        const subTab = viewRequest.tab;
        return {
          tabs: prev.tabs.map((tab) =>
            tab.id === existing.id && tab.kind === "table"
              ? {
                  ...tab,
                  tableTabRequest: subTab
                    ? { tab: subTab, nonce: requestNonce }
                    : tab.tableTabRequest,
                }
              : tab,
          ),
          activeTabId: existing.id,
        };
      }
      return { tabs: [...prev.tabs, candidate], activeTabId: candidate.id };
    });
  }, [viewRequest]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const objectsActive = activeTabId === OBJECTS_TAB_ID;
  const distinctConnections = new Set(tabs.map((tab) => tab.profileId)).size;
  const showConnectionBadge = distinctConnections > 1;
  const showConnectionDot = distinctConnections > 1 || sessions.length > 1;

  const lastSyncedTabRef = useRef<string | null>(null);

  useEffect(() => {
    const tabKey = objectsActive
      ? OBJECTS_TAB_ID
      : activeTab
        ? `${activeTab.id}:${activeTab.profileId}:${activeTab.kind === "table" ? `${activeTab.database}.${activeTab.table}` : ""}`
        : "none";
    if (lastSyncedTabRef.current === tabKey) return;
    lastSyncedTabRef.current = tabKey;
    if (hidden) return;
    if (!objectsActive && activeTab) {
      onActiveConnectionChange(activeTab.profileId);
      onActiveTableChange(
        activeTab.kind === "table"
          ? {
              connectionId: activeTab.profileId,
              database: activeTab.database,
              table: activeTab.table,
            }
          : null,
      );
    } else if (objectsActive) {
      onActiveTableChange(null);
    }
  }, [activeTab, objectsActive, hidden, onActiveConnectionChange, onActiveTableChange]);

  function addEmptySqlTab() {
    if (!objectsEntry) return;
    const created = makeSqlTab(objectsEntry.profileId, objectsDatabase, "");
    setTabState((prev) => ({ tabs: [...prev.tabs, created], activeTabId: created.id }));
  }

  function openTableFromObjects(database: string, table: string) {
    if (!objectsEntry) return;
    const targetProfileId = objectsEntry.profileId;
    setTabState((prev) => {
      const existing = prev.tabs.find(
        (tab) =>
          tab.kind === "table" &&
          tab.profileId === targetProfileId &&
          tab.database === database &&
          tab.table === table,
      );
      if (existing) return { ...prev, activeTabId: existing.id };
      const created = makeTableTab(targetProfileId, database, table);
      return { tabs: [...prev.tabs, created], activeTabId: created.id };
    });
  }

  function updateSqlTabTarget(tabId: number, patch: { profileId?: string; database?: string }) {
    setTabState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((tab) =>
        tab.id === tabId && tab.kind === "sql" ? { ...tab, ...patch } : tab,
      ),
    }));
  }

  function closeTab(tabId: number) {
    setTabState((prev) => {
      const closingIndex = prev.tabs.findIndex((tab) => tab.id === tabId);
      const remaining = prev.tabs.filter((tab) => tab.id !== tabId);
      if (remaining.length === 0) return { tabs: [], activeTabId: OBJECTS_TAB_ID };
      if (prev.activeTabId !== tabId) return { ...prev, tabs: remaining };
      const nextActive = remaining[Math.min(Math.max(closingIndex, 0), remaining.length - 1)];
      return { tabs: remaining, activeTabId: nextActive.id };
    });
  }

  function closeOtherTabs(tabId: number | typeof OBJECTS_TAB_ID) {
    setTabState((prev) => {
      if (tabId === OBJECTS_TAB_ID) return { tabs: [], activeTabId: OBJECTS_TAB_ID };
      const target = prev.tabs.find((tab) => tab.id === tabId);
      if (!target) return prev;
      return { tabs: [target], activeTabId: tabId };
    });
  }

  function closeAllTabs() {
    setTabState({ tabs: [], activeTabId: OBJECTS_TAB_ID });
  }

  const [tabMenu, setTabMenu] = useState<{
    x: number;
    y: number;
    tabId: number | typeof OBJECTS_TAB_ID;
  } | null>(null);

  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [tabMenu]);

  function openTabMenu(event: MouseEvent, tabId: number | typeof OBJECTS_TAB_ID) {
    event.preventDefault();
    event.stopPropagation();
    setTabMenu({ x: event.clientX, y: event.clientY, tabId });
  }

  const tabsScrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  function updateTabScrollState() {
    const el = tabsScrollRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    setCanScrollLeft(el.scrollLeft > 1);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }

  useEffect(() => {
    updateTabScrollState();
    const el = tabsScrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(updateTabScrollState);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabs.length]);

  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el || activeTabId === null || activeTabId === OBJECTS_TAB_ID) return;
    const item = el.querySelector<HTMLElement>(`[data-tab-id="${activeTabId}"]`);
    if (!item) return;
    const box = el.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    if (rect.left < box.left) {
      el.scrollBy({ left: rect.left - box.left - 8, behavior: "smooth" });
    } else if (rect.right > box.right) {
      el.scrollBy({ left: rect.right - box.right + 8, behavior: "smooth" });
    }
  }, [activeTabId, tabs.length]);

  function scrollTabs(direction: -1 | 1) {
    tabsScrollRef.current?.scrollBy({ left: direction * 260, behavior: "smooth" });
  }

  const mainTabReorder = useTabReorder({
    containerRef: tabsScrollRef,
    itemCount: tabs.length,
    ignoreSelector: ".tab-close",
    onReorder: (fromId, targetIndex) => {
      setTabState((prev) => {
        const nextTabs = reorderItems(prev.tabs, fromId, targetIndex);
        return nextTabs === prev.tabs ? prev : { ...prev, tabs: nextTabs };
      });
    },
  });

  return (
    <main className="content" style={hidden ? { display: "none" } : undefined}>
      <div className="tab-bar">
        <div
          className={`tab tab-objects${objectsActive ? " active" : ""}`}
          onClick={() => setTabState((prev) => ({ ...prev, activeTabId: OBJECTS_TAB_ID }))}
          onContextMenu={(e) => openTabMenu(e, OBJECTS_TAB_ID)}
        >
          <svg className="objects-tab-icon" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
            <path d="M2.5 6h11M6 6v7.5" />
          </svg>
          <span>{t("workspace.objectsTab")}</span>
        </div>
        {canScrollLeft && (
          <button
            type="button"
            className="tab-scroll-btn"
            title={t("workspace.scrollLeft")}
            aria-label={t("workspace.scrollLeft")}
            onClick={() => scrollTabs(-1)}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <path d="M10.5 3.5L6 8l4.5 4.5z" fill="currentColor" />
            </svg>
          </button>
        )}
        <div className="tabs-scroll" ref={tabsScrollRef} onScroll={updateTabScrollState}>
          {tabs.map((tab, index) => {
            const dragClass = mainTabReorder.getItemDragClass(tab.id);
            const connName = sessionMap.get(tab.profileId)?.name ?? "";
            const connColor = connectionColor(tab.profileId);
            const displayTitle = tab.kind === "sql" ? t("workspace.queryTab") : tab.title;
            const tooltipBase =
              tab.kind === "table"
                ? `${tab.database}.${tab.table}`
                : `${tab.database ? `${tab.database} · ` : ""}${displayTitle}`;
            const tooltip = connName ? `${connName} · ${tooltipBase}` : tooltipBase;
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                data-reorder-id={tab.id}
                className={`tab${tab.id === activeTab?.id ? " active" : ""}${dragClass ? ` ${dragClass}` : ""}`}
                style={mainTabReorder.getItemDragStyle(index)}
                title={tooltip}
                onPointerDown={(event) => mainTabReorder.startDrag(event, tab.id, index)}
                onClick={() => {
                  if (mainTabReorder.consumeSuppressedClick()) return;
                  setTabState((prev) => ({ ...prev, activeTabId: tab.id }));
                }}
                onContextMenu={(e) => openTabMenu(e, tab.id)}
              >
                {showConnectionDot && (
                  <span
                    className="tab-conn-dot"
                    style={{ background: connColor }}
                    aria-hidden="true"
                  />
                )}
                {showConnectionBadge && connName && (
                  <span className="tab-conn-badge">{connName}</span>
                )}
                {tab.kind === "sql" && <span className="tab-query-icon">ƒ</span>}
                {tab.kind === "table" && (
                  <svg className="objects-tab-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
                    <path d="M2.5 6h11M6 6v7.5" />
                  </svg>
                )}
                <span className="tab-title">{displayTitle}</span>
                <button
                  className="tab-close"
                  aria-label={t("workspace.closeTab")}
                  onClick={(event) => {
                    event.stopPropagation();
                    closeTab(tab.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
        {canScrollRight && (
          <button
            type="button"
            className="tab-scroll-btn"
            title={t("workspace.scrollRight")}
            aria-label={t("workspace.scrollRight")}
            onClick={() => scrollTabs(1)}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <path d="M5.5 3.5L10 8l-4.5 4.5z" fill="currentColor" />
            </svg>
          </button>
        )}
      </div>

      {!activeTab && !objectsActive && (
        <div className="tabs-empty">
          <p className="muted">{t("workspace.allTabsClosed")}</p>
          <button className="primary" onClick={addEmptySqlTab}>
            {t("workspace.newQuery")}
          </button>
        </div>
      )}

      {objectsEntry && (
        <div
          style={{
            display: objectsActive ? "flex" : "none",
            flexDirection: "column",
            flex: 1,
            minHeight: 0,
            minWidth: 0,
          }}
        >
          <ObjectsPane
            sessionId={objectsEntry.session.sessionId}
            database={objectsDatabase}
            refreshSignal={String(objectsEntry.refreshToken)}
            onOpenTable={openTableFromObjects}
            onRefresh={() => onRefreshTables(objectsEntry.profileId, objectsDatabase)}
            onRenameTable={(db, table, isView) =>
              onRenameTable(objectsEntry.profileId, db, table, isView)
            }
            onDuplicateTable={(db, table) =>
              onDuplicateTable(objectsEntry.profileId, db, table)
            }
            onEmptyTable={(db, table) => onEmptyTable(objectsEntry.profileId, db, table)}
            onTruncateTable={(db, table) =>
              onTruncateTable(objectsEntry.profileId, db, table)
            }
            onDropTable={(db, table, isView) =>
              onDropTable(objectsEntry.profileId, db, table, isView)
            }
          />
        </div>
      )}

      {tabs.map((tab) => {
        const entry = sessionMap.get(tab.profileId);
        if (!entry) return null;
        const visible = !objectsActive && tab.id === activeTab?.id;
        return (
          <div
            key={tab.id}
            style={{
              display: visible ? "flex" : "none",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              minWidth: 0,
            }}
          >
            {tab.kind === "sql" ? (
              <SqlTabPane
                dbType={entry.dbType}
                sessionId={entry.session.sessionId}
                initialSql={tab.initialSql}
                database={tab.database}
                databases={entry.session.databases}
                refreshSignal={String(entry.refreshToken)}
                onDatabaseChange={(database) => {
                  updateSqlTabTarget(tab.id, { database });
                  onSelectedDatabaseChange(tab.profileId, database);
                }}
                connections={connectedProfiles}
                connectionId={tab.profileId}
                onConnectionChange={(nextProfileId) => {
                  const target = sessionMap.get(nextProfileId);
                  if (!target) return;
                  updateSqlTabTarget(tab.id, {
                    profileId: nextProfileId,
                    database: target.selectedDatabase,
                  });
                  onActiveConnectionChange(nextProfileId);
                }}
                sqlRequest={tab.sqlRequest}
              />
            ) : (
              <TableTabPane
                sessionId={entry.session.sessionId}
                database={tab.database}
                table={tab.table}
                initialTableTab={tab.initialTableTab}
                tableTabRequest={tab.tableTabRequest}
                refreshSignal={String(entry.refreshToken)}
              />
            )}
          </div>
        );
      })}

      {tabMenu && (
        <div
          className="context-menu-backdrop"
          onMouseDown={() => setTabMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setTabMenu(null);
          }}
        />
      )}
      {tabMenu && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(tabMenu.x, window.innerWidth - 200)),
            top: Math.max(8, Math.min(tabMenu.y, window.innerHeight - 130)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {typeof tabMenu.tabId === "number" && (
            <button
              onClick={() => {
                closeTab(tabMenu.tabId as number);
                setTabMenu(null);
              }}
            >
              {t("workspace.tabMenu.close")}
            </button>
          )}
          <button
            onClick={() => {
              closeOtherTabs(tabMenu.tabId);
              setTabMenu(null);
            }}
          >
            {t("workspace.tabMenu.closeOthers")}
          </button>
          <button
            onClick={() => {
              closeAllTabs();
              setTabMenu(null);
            }}
          >
            {t("workspace.tabMenu.closeAll")}
          </button>
        </div>
      )}
    </main>
  );
}

function SqlTabPane({
  dbType,
  sessionId,
  initialSql,
  database,
  databases,
  refreshSignal,
  onDatabaseChange,
  connections,
  connectionId,
  onConnectionChange,
  sqlRequest,
}: {
  dbType: DbType;
  sessionId: string;
  initialSql: string;
  database: string;
  databases: string[];
  refreshSignal: string;
  onDatabaseChange: (database: string) => void;
  connections: { id: string; name: string }[];
  connectionId: string;
  onConnectionChange: (id: string) => void;
  sqlRequest: SqlRequest | null;
}) {
  const { t, formatNumber } = useI18n();
  const [schema, setSchema] = useState<Record<string, string[]>>({});
  const [sql, setSql] = useState(initialSql);

  const sqlRequestNonce = sqlRequest?.nonce;
  useEffect(() => {
    if (!sqlRequest?.sql) return;
    setSql(sqlRequest.sql);
    if (sqlRequest.run) void runSql(sqlRequest.sql);
  }, [sqlRequestNonce, sqlRequest]);

  useEffect(() => {
    if (!database) {
      setSchema({});
      return;
    }
    let cancelled = false;
    api
      .listDatabaseColumns(sessionId, database)
      .then((rows) => {
        if (cancelled) return;
        const map: Record<string, string[]> = {};
        for (const row of rows) {
          (map[row.tableName] ??= []).push(row.columnName);
        }
        setSchema(map);
      })
      .catch(() => {
        if (!cancelled) setSchema({});
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, database, refreshSignal]);
  const [sqlLoad, setSqlLoad] = useState<Load<QueryResult>>(IDLE);
  const [batchRows, setBatchRows] = useState<SqlBatchRow[]>([]);
  const [resultSets, setResultSets] = useState<ResultSetItem[]>([]);
  const [resultRunId, setResultRunId] = useState(0);
  const [visitedResultTabs, setVisitedResultTabs] = useState<number[]>([]);
  const [resultTab, setResultTab] = useState<"summary" | number>("summary");
  const resultTabsListRef = useRef<HTMLDivElement>(null);
  const resultTabReorder = useTabReorder({
    containerRef: resultTabsListRef,
    itemCount: resultSets.length,
    onReorder: (fromId, targetIndex) => {
      setResultSets((prev) => reorderItems(prev, fromId, targetIndex));
    },
  });
  const dataRequest = useRef(0);
  const runningRef = useRef(false);
  const paneRef = useRef<HTMLElement>(null);
  const [paneHeight, setPaneHeight] = useState(540);
  const [customHeight, setCustomHeight] = useState<number | null>(null);

  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    setPaneHeight(el.clientHeight);
    const observer = new ResizeObserver(() => setPaneHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const editorHeight = customHeight ?? Math.max(80, Math.round(paneHeight / 2));

  function startEditorDrag(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = editorHeight;
    const maxHeight = Math.max(80, paneHeight - 100);
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(maxHeight, Math.max(80, startHeight + ev.clientY - startY));
      setCustomHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function runSql(sqlOverride?: string) {
    if (runningRef.current) return;
    const targetSql = sqlOverride ?? sql;
    const statements = splitSqlStatements(targetSql);
    if (statements.length === 0) return;

    const total = statements.length;
    const request = ++dataRequest.current;
    runningRef.current = true;
    setBatchRows([]);
    setResultSets([]);
    setVisitedResultTabs([]);
    setResultRunId(request);
    setResultTab("summary");
    setSqlLoad({ status: "loading" });

    const collected: SqlBatchRow[] = [];
    const collectedResults: ResultSetItem[] = [];
    let totalAffected = 0;

    try {
      for (let index = 0; index < total; index++) {
        const stmtStart = performance.now();
        try {
          const result = await api.runSql(sessionId, statements[index], database || null);
          if (request !== dataRequest.current) return;
          if (result.columns.length > 0) {
            collectedResults.push({
              id: collectedResults.length,
              sql: statements[index],
              result,
            });
          }
          if (result.rowsAffected !== null) totalAffected += result.rowsAffected;
          collected.push({
            sql: statements[index],
            info:
              result.columns.length > 0
                ? t("workspace.batchReturned", { count: formatNumber(result.rows.length) })
                : t("workspace.batchAffected", { count: formatNumber(result.rowsAffected ?? 0) }),
            elapsedMs: result.elapsedMs,
            failed: false,
          });
        } catch (error) {
          if (request !== dataRequest.current) return;
          const dbError = toDbError(error);
          collected.push({
            sql: statements[index],
            info: `${dbError.code ? `[${dbError.code}] ` : ""}${dbError.message}`,
            elapsedMs: performance.now() - stmtStart,
            failed: true,
          });
          setBatchRows([...collected]);
          setResultSets([...collectedResults]);
          setResultTab("summary");
          const prefix =
            total > 1
              ? t("workspace.batchFailPrefix", { index: index + 1, total, done: index })
              : t("workspace.execFailed");
          setSqlLoad({
            status: "error",
            error: { message: `${prefix}: ${dbError.message}`, code: dbError.code },
          });
          return;
        }
        setBatchRows([...collected]);
        if (collectedResults.length > 0) {
          setResultSets([...collectedResults]);
        }
      }

      if (request !== dataRequest.current) return;
      if (collectedResults.length > 0) {
        setResultTab(collectedResults[0].id);
        setVisitedResultTabs(
          collectedResults.length <= 5
            ? collectedResults.map((item) => item.id)
            : [collectedResults[0].id],
        );
      }
      const lastRowsResult = collectedResults[collectedResults.length - 1]?.result ?? null;
      setSqlLoad({
        status: "done",
        data: lastRowsResult ?? {
          columns: [],
          rows: [],
          truncated: false,
          rowsAffected: totalAffected,
          lastInsertId: null,
          elapsedMs: 0,
        },
      });
    } finally {
      if (request === dataRequest.current) {
        runningRef.current = false;
      }
    }
  }

  const activeResultSet =
    typeof resultTab === "number"
      ? (resultSets.find((item) => item.id === resultTab) ?? null)
      : null;

  return (
    <section className="pane" ref={paneRef}>
      <div className="sql-pane-layout">
        <div className="sql-pane-main">
          <SqlEditor
            dbType={dbType}
            value={sql}
            running={sqlLoad.status === "loading"}
            connections={connections}
            connectionId={connectionId}
            onConnectionChange={onConnectionChange}
            databases={databases}
            database={database}
            onDatabaseChange={onDatabaseChange}
            onChange={setSql}
            onRun={runSql}
            height={editorHeight}
            schema={schema}
          />
          <div
            className="editor-splitter"
            role="separator"
            aria-orientation="horizontal"
            title={t("workspace.editorSplitterTitle")}
            onPointerDown={startEditorDrag}
            onDoubleClick={() => setCustomHeight(null)}
          />
          {batchRows.length > 0 && (
            <div className="batch-sub-tabs sub-tabs">
              <div className="batch-sub-tabs-list" ref={resultTabsListRef}>
                <button
                  className={resultTab === "summary" || !activeResultSet ? "active" : ""}
                  onClick={() => setResultTab("summary")}
                >
                  {t("workspace.summaryTab")}
                </button>
                {resultSets.map((item, idx) => {
                  const dragClass = resultTabReorder.getItemDragClass(item.id);
                  return (
                    <button
                      key={item.id}
                      data-reorder-id={item.id}
                      className={`${resultTab === item.id ? "active" : ""}${dragClass ? ` ${dragClass}` : ""}`.trim()}
                      style={resultTabReorder.getItemDragStyle(idx)}
                      title={item.sql}
                      onPointerDown={(event) => resultTabReorder.startDrag(event, item.id, idx)}
                      onClick={() => {
                        if (resultTabReorder.consumeSuppressedClick()) return;
                        setResultTab(item.id);
                        setVisitedResultTabs((prev) =>
                          prev.includes(item.id) ? prev : [...prev, item.id],
                        );
                      }}
                    >
                      {resultSets.length > 1
                        ? t("workspace.resultTabIndex", { index: item.id + 1 })
                        : t("workspace.resultTab")}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {batchRows.length > 0 ? (
            <>
              <div
                style={{
                  display: !activeResultSet ? "flex" : "none",
                  flexDirection: "column",
                  flex: 1,
                  minHeight: 0,
                  minWidth: 0,
                }}
              >
                <BatchSummaryTable rows={batchRows} />
              </div>
              {resultSets.map((item) => {
                if (!visitedResultTabs.includes(item.id) && resultTab !== item.id) return null;
                const visible = resultTab === item.id;
                return (
                  <div
                    key={`${resultRunId}-${item.id}`}
                    style={{
                      display: visible ? "flex" : "none",
                      flexDirection: "column",
                      flex: 1,
                      minHeight: 0,
                      minWidth: 0,
                    }}
                  >
                    <ResultGrid
                      columns={item.result.columns}
                      rows={item.result.rows}
                      database={database}
                      sourceSql={item.sql}
                    />
                  </div>
                );
              })}
            </>
          ) : (
            <div className="empty-state" style={{ flex: 1 }}>
              {sqlLoad.status === "loading" ? t("workspace.runningSql") : t("workspace.emptySqlHint")}
            </div>
          )}
          <div className="data-bottom-bar">
            <div className="status-line">
              {sqlLoad.status === "loading"
                ? t("workspace.running")
                : sqlLoad.status === "error"
                  ? t("workspace.runFailed")
                  : activeResultSet
                    ? batchRows.length > 1
                      ? `${t("workspace.ranStatements", { count: batchRows.length })} · ${
                          resultSets.length > 1
                            ? `${t("workspace.resultProgress", { index: activeResultSet.id + 1, total: resultSets.length })} · `
                            : ""
                        }${describeResult(activeResultSet.result)}`
                      : describeResult(activeResultSet.result)
                    : sqlLoad.status === "done"
                      ? batchRows.length > 1
                        ? `${t("workspace.ranStatements", { count: batchRows.length })} · ${describeResult(sqlLoad.data)}`
                        : describeResult(sqlLoad.data)
                      : t("common.ready")}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function formatSqlSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(3).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")}s`;
}

function BatchSummaryTable({ rows }: { rows: SqlBatchRow[] }) {
  const { t } = useI18n();
  return (
    <div className="grid-scroll">
      <table className="grid batch-summary-table">
        <colgroup>
          <col className="batch-col-sql" />
          <col className="batch-col-info" />
          <col className="batch-col-time" />
        </colgroup>
        <thead>
          <tr>
            <th>{t("workspace.batch.colSql")}</th>
            <th>{t("workspace.batch.colInfo")}</th>
            <th>{t("workspace.batch.colTime")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className={row.failed ? "batch-row-error" : undefined}>
              <td className="batch-sql-cell" title={row.sql}>
                {row.sql}
              </td>
              <td className="batch-info-cell" title={row.info}>
                {row.info}
              </td>
              <td>{formatSqlSeconds(row.elapsedMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TableTabPane({
  sessionId,
  database,
  table,
  initialTableTab,
  tableTabRequest,
  refreshSignal,
}: {
  sessionId: string;
  database: string;
  table: string;
  initialTableTab: TableTab;
  tableTabRequest: { tab: TableTab; nonce: number } | null;
  refreshSignal: string;
}) {
  const { t } = useI18n();
  const [tableTab, setTableTab] = useState<TableTab>(initialTableTab);
  const [page, setPage] = useState(0);
  const [dataLoad, setDataLoad] = useState<Load<TablePage>>(IDLE);
  const [structureLoad, setStructureLoad] = useState<Load<ColumnInfo[]>>(IDLE);
  const [indexLoad, setIndexLoad] = useState<Load<IndexInfo[]>>(IDLE);
  const [tableMeta, setTableMeta] = useState<TableMeta | null>(null);
  const [columnMeta, setColumnMeta] = useState<ColumnInfo[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterDrafts, setFilterDrafts] = useState<FilterCondition[]>([]);
  const [appliedFilters, setAppliedFilters] = useState<FilterCondition[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** Increments to ask the grid for a new pending row. */
  const [newRowRequest, setNewRowRequest] = useState(0);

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

  const lastRefreshSignal = useRef(refreshSignal);
  const dataRequest = useRef(0);
  const requestedNonce = tableTabRequest?.nonce;

  useEffect(() => {
    if (!tableTabRequest) return;
    setTableTab(tableTabRequest.tab);
    if (tableTabRequest.tab === "data") setPage(0);
  }, [requestedNonce, tableTabRequest]);

  useEffect(() => {
    if (refreshSignal === lastRefreshSignal.current) return;
    lastRefreshSignal.current = refreshSignal;
    setDataVersion((version) => version + 1);
  }, [refreshSignal]);

  useEffect(() => {
    let cancelled = false;
    api
      .getTableMeta(sessionId, database, table)
      .then((meta) => {
        if (!cancelled) setTableMeta(meta);
      })
      .catch(() => {
        if (!cancelled) setTableMeta(null);
      });
    api
      .listColumns(sessionId, database, table)
      .then((cols) => {
        if (!cancelled) setColumnMeta(cols);
      })
      .catch(() => {
        if (!cancelled) setColumnMeta([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, database, table, dataVersion]);

  const primaryKeyCols = useMemo(
    () => columnMeta.filter((col) => col.key === "PRI"),
    [columnMeta],
  );
  const primaryKeys = useMemo(
    () => primaryKeyCols.map((col) => col.name),
    [primaryKeyCols],
  );
  // The grid locates rows by primary key, so only base tables with safe key types can be edited.
  const editable =
    tableMeta?.kind === "BASE TABLE" &&
    primaryKeyCols.length > 0 &&
    primaryKeyCols.every((col) => !isUnsupportedKeyType(col.columnType));
  // Columns the server computes itself, and the key the grid needs to locate the row.
  const readOnlyColumns = useMemo(
    () =>
      columnMeta
        .filter((col) => col.key === "PRI" || isGeneratedColumn(col.extra))
        .map((col) => col.name),
    [columnMeta],
  );

  /** Fetches the current page. A silent fetch follows a grid edit and keeps the rows on screen. */
  const loadTablePage = useCallback(
    (silent: boolean): Promise<TablePage | null> => {
      const request = ++dataRequest.current;
      if (!silent) setDataLoad({ status: "loading" });
      return api
        .fetchTablePage(sessionId, database, table, page * PAGE_SIZE, PAGE_SIZE, appliedFilters)
        .then((result) => {
          if (request === dataRequest.current) setDataLoad({ status: "done", data: result });
          return result;
        })
        .catch((error: unknown) => {
          if (request === dataRequest.current && !silent) {
            setDataLoad({ status: "error", error: toDbError(error) });
          }
          return null;
        });
    },
    [sessionId, database, table, page, appliedFilters],
  );

  useEffect(() => {
    const request = ++dataRequest.current;

    if (tableTab === "data") {
      void loadTablePage(false);
      return;
    }

    if (tableTab === "structure") {
      setStructureLoad({ status: "loading" });
      api
        .listColumns(sessionId, database, table)
        .then((result) => {
          if (request === dataRequest.current) {
            setStructureLoad({ status: "done", data: result });
          }
        })
        .catch((error: unknown) => {
          if (request === dataRequest.current) {
            setStructureLoad({ status: "error", error: toDbError(error) });
          }
        });
      return;
    }

    setIndexLoad({ status: "loading" });
    api
      .listIndexes(sessionId, database, table)
      .then((result) => {
        if (request === dataRequest.current) {
          setIndexLoad({ status: "done", data: result });
        }
      })
      .catch((error: unknown) => {
        if (request === dataRequest.current) {
          setIndexLoad({ status: "error", error: toDbError(error) });
        }
      });
  }, [sessionId, database, table, tableTab, page, dataVersion, appliedFilters, loadTablePage]);

  const pages = dataLoad.status === "done" ? pageCount(dataLoad.data.totalRows) : 1;
  const resultColumnNames = dataLoad.status === "done" ? dataLoad.data.columns.map((c) => c.name) : [];

  /** Primary key values of one grid row; empty when a key column is missing from the page. */
  function rowKeysOf(row: Cell[] | undefined): RowKey[] {
    if (!row || dataLoad.status !== "done") return [];
    const keys: RowKey[] = [];
    for (const name of primaryKeys) {
      const index = dataLoad.data.columns.findIndex((column) => column.name === name);
      const value = index >= 0 ? row[index] : null;
      if (value === null || value === undefined) return [];
      if (typeof value === "string" && (value.startsWith("[BLOB ") || value === "<unreadable>")) {
        return [];
      }
      keys.push({ column: name, value: String(value) });
    }
    return keys;
  }

  function editFailure(message: string): MutationResult {
    return { ok: false, error: { message, code: null } };
  }

  async function updateCell(
    row: number,
    column: number,
    value: string | null,
  ): Promise<MutationResult> {
    const data = dataLoad.status === "done" ? dataLoad.data : null;
    if (!data) return editFailure(t("common.loadFailed"));
    const keys = rowKeysOf(data.rows[row]);
    if (keys.length === 0) return editFailure(t("grid.edit.rowNotLocated"));
    try {
      const outcome = await api.updateTableRow(
        sessionId,
        database,
        table,
        [{ column: data.columns[column].name, value }],
        keys,
      );
      // Show the typed value at once when the row matched; the reload below replaces it with
      // what the server stored.
      if (outcome.rowsAffected > 0) {
        const rows = data.rows.map((cells, index) =>
          index === row ? cells.map((cell, i) => (i === column ? value : cell)) : cells,
        );
        setDataLoad((prev) =>
          prev.status !== "done" || prev.data !== data
            ? prev
            : { status: "done", data: { ...data, rows } },
        );
      }
      await loadTablePage(true);
      return { ok: true, outcome };
    } catch (error) {
      return { ok: false, error: toDbError(error) };
    }
  }

  async function insertRow(values: PendingValue[]): Promise<MutationResult> {
    const data = dataLoad.status === "done" ? dataLoad.data : null;
    if (!data) return editFailure(t("common.loadFailed"));
    const changes: CellChange[] = values.map(({ column, value }) => ({
      column: data.columns[column]?.name ?? "",
      value,
    }));
    if (changes.some((change) => change.column === "")) {
      return editFailure(t("grid.edit.rowNotLocated"));
    }
    try {
      const outcome = await api.insertTableRow(sessionId, database, table, changes);
      await loadTablePage(true);
      return { ok: true, outcome };
    } catch (error) {
      return { ok: false, error: toDbError(error) };
    }
  }

  async function deleteRows(rowIndices: number[]): Promise<MutationResult> {
    const data = dataLoad.status === "done" ? dataLoad.data : null;
    if (!data) return editFailure(t("common.loadFailed"));
    const rows = rowIndices.map((index) => rowKeysOf(data.rows[index]));
    if (rows.length === 0 || rows.some((keys) => keys.length === 0)) {
      return editFailure(t("grid.edit.rowNotLocated"));
    }
    try {
      const outcome = await api.deleteTableRows(sessionId, database, table, rows);
      // Removing the last rows of the last page leaves that page empty.
      const remaining = Number(data.totalRows) - outcome.rowsAffected;
      if (page > 0 && page >= pageCount(remaining)) {
        setPage(pageCount(remaining) - 1);
      } else {
        await loadTablePage(true);
      }
      return { ok: true, outcome };
    } catch (error) {
      return { ok: false, error: toDbError(error) };
    }
  }

  function toggleFilterPanel() {
    if (!filterOpen && filterDrafts.length === 0) {
      setFilterDrafts([
        { column: resultColumnNames[0] ?? "", op: "=", value: "", logic: "AND" },
      ]);
    }
    setFilterOpen(!filterOpen);
  }

  function updateFilterDraft(index: number, patch: Partial<FilterCondition>) {
    setFilterDrafts((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  }

  function addFilterRow() {
    setFilterDrafts((prev) => [
      ...prev,
      { column: resultColumnNames[0] ?? "", op: "=", value: "", logic: "AND" },
    ]);
  }

  function applyFilters() {
    const next = filterDrafts
      .map((row, index) => ({
        ...row,
        column: row.column || resultColumnNames[0] || "",
        logic: index === 0 ? ("AND" as const) : row.logic,
      }))
      .filter((row) => row.column !== "");
    setPage(0);
    setAppliedFilters(next);
  }

  function clearFilters() {
    setFilterDrafts([]);
    setAppliedFilters([]);
    setPage(0);
  }

  return (
    <section
      className="pane"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <div className="pane-toolbar">
        <div className="sub-tabs">
          <button
            className={tableTab === "data" ? "active" : ""}
            onClick={() => setTableTab("data")}
          >
            {t("workspace.table.tabData")}
          </button>
          <button
            className={tableTab === "structure" ? "active" : ""}
            onClick={() => setTableTab("structure")}
          >
            {t("workspace.table.tabStructure")}
          </button>
          <button
            className={tableTab === "index" ? "active" : ""}
            onClick={() => setTableTab("index")}
          >
            {t("workspace.table.tabIndex")}
          </button>
        </div>
        {tableTab === "data" && (
          <>
            <button
              className={`filter-toggle${filterOpen || appliedFilters.length > 0 ? " active" : ""}`}
              onClick={toggleFilterPanel}
            >
              {t("workspace.table.filter")}
            </button>
            <button
              className="filter-toggle"
              disabled={!editable}
              title={editable ? undefined : t("grid.edit.notEditable")}
              onClick={() => setNewRowRequest((request) => request + 1)}
            >
              {t("workspace.table.newRow")}
            </button>
          </>
        )}
      </div>
      {tableTab === "data" && (
        <>
          {filterOpen && (
            <div className="filter-bar">
              {filterDrafts.map((row, index) => (
                <div className="filter-row" key={index}>
                  {index === 0 ? (
                    <span className="filter-logic-spacer" />
                  ) : (
                    <select
                      className="editor-select filter-logic-select"
                      value={row.logic}
                      onChange={(e) =>
                        updateFilterDraft(index, { logic: e.target.value as "AND" | "OR" })
                      }
                    >
                      <option value="AND">AND</option>
                      <option value="OR">OR</option>
                    </select>
                  )}
                  <select
                    className="editor-select filter-col-select"
                    value={row.column || resultColumnNames[0] || ""}
                    onChange={(e) => updateFilterDraft(index, { column: e.target.value })}
                  >
                    {resultColumnNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="editor-select"
                    value={row.op}
                    onChange={(e) => updateFilterDraft(index, { op: e.target.value as FilterOp })}
                  >
                    {FILTER_OPS.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                  {row.op !== "IS NULL" && row.op !== "IS NOT NULL" && (
                    <input
                      className="editor-select filter-value-input"
                      value={row.value}
                      placeholder={t("workspace.table.filterValuePlaceholder")}
                      onChange={(e) => updateFilterDraft(index, { value: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") applyFilters();
                      }}
                    />
                  )}
                  <button
                    className="filter-remove"
                    title={t("workspace.table.removeCondition")}
                    onClick={() =>
                      setFilterDrafts((prev) => prev.filter((_, i) => i !== index))
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
              <div className="filter-actions">
                <button onClick={addFilterRow}>{t("workspace.table.addCondition")}</button>
                <button className="filter-apply" onClick={applyFilters}>
                  {t("workspace.table.applyFilter")}
                </button>
                <button onClick={clearFilters}>{t("workspace.table.clearFilter")}</button>
              </div>
            </div>
          )}
          {dataLoad.status === "done" && (
            <ResultGrid
              columns={dataLoad.data.columns}
              rows={dataLoad.data.rows}
              offset={page * PAGE_SIZE}
              database={database}
              table={table}
              primaryKeys={primaryKeys}
              onRefresh={() => setDataVersion((version) => version + 1)}
              editable={editable}
              readOnlyColumns={readOnlyColumns}
              newRowRequest={newRowRequest}
              onUpdateCell={updateCell}
              onInsertRow={insertRow}
              onDeleteRows={deleteRows}
            />
          )}
          {dataLoad.status === "error" && (
            <Status load={dataLoad} describe={describeResult} />
          )}
          <div className="data-bottom-bar">
            <div className="status-line">
              {dataLoad.status === "loading"
                ? t("common.loading")
                : dataLoad.status === "done"
                  ? describeResult(dataLoad.data)
                  : dataLoad.status === "idle"
                    ? t("common.ready")
                    : t("common.loadFailed")}
            </div>
            {appliedFilters.length > 0 && dataLoad.status === "done" && (
              <div className="filter-sql" title={dataLoad.data.sql}>
                {dataLoad.data.sql}
              </div>
            )}
            {dataLoad.status === "done" && (
              <div className="pager">
                <button disabled={page === 0} onClick={() => setPage(0)} aria-label={t("common.firstPage")}>
                  «
                </button>
                <button disabled={page === 0} onClick={() => setPage(page - 1)}>
                  {t("common.previousPage")}
                </button>
                <span>{t("workspace.table.pageOf", { page: page + 1, pages })}</span>
                <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                  {t("common.nextPage")}
                </button>
                <button
                  disabled={page + 1 >= pages}
                  onClick={() => setPage(pages - 1)}
                  aria-label={t("common.lastPage")}
                >
                  »
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {tableTab === "structure" && (
        <>
          {structureLoad.status === "done" && <ColumnsTable columns={structureLoad.data} />}
          {structureLoad.status === "error" && (
            <Status
              load={structureLoad}
              describe={(columns: ColumnInfo[]) =>
                t("workspace.table.columnCount", { count: columns.length })
              }
            />
          )}
          <div className="data-bottom-bar">
            <div className="status-line">
              {structureLoad.status === "loading"
                ? t("common.loading")
                : structureLoad.status === "done"
                  ? t("workspace.table.columnCount", { count: structureLoad.data.length })
                  : structureLoad.status === "idle"
                    ? t("common.ready")
                    : t("common.loadFailed")}
            </div>
            {tableMeta?.comment && (
              <div className="status-line table-comment-right" title={tableMeta.comment}>
                {tableMeta.comment}
              </div>
            )}
          </div>
        </>
      )}
      {tableTab === "index" && (
        <>
          {indexLoad.status === "done" && <IndexTable indexes={indexLoad.data} />}
          {indexLoad.status === "error" && (
            <Status
              load={indexLoad}
              describe={(indexes: IndexInfo[]) =>
                t("workspace.table.indexCount", { count: indexes.length })
              }
            />
          )}
          <div className="data-bottom-bar">
            <div className="status-line">
              {indexLoad.status === "loading"
                ? t("common.loading")
                : indexLoad.status === "done"
                  ? t("workspace.table.indexCount", { count: indexLoad.data.length })
                  : indexLoad.status === "idle"
                    ? t("common.ready")
                    : t("common.loadFailed")}
            </div>
          </div>
        </>
      )}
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
      {menu && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 60)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              setDataVersion((version) => version + 1);
              setMenu(null);
            }}
          >
            {t("common.refresh")}
          </button>
        </div>
      )}
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  for (const unit of units) {
    if (value < 1024 || unit === "TB") {
      return `${value >= 10 || unit === "KB" ? Math.round(value) : value.toFixed(1)} ${unit}`;
    }
    value /= 1024;
  }
  return `${bytes} B`;
}

function ObjectsPane({
  sessionId,
  database,
  refreshSignal,
  onOpenTable,
  onRefresh,
  onRenameTable,
  onDuplicateTable,
  onEmptyTable,
  onTruncateTable,
  onDropTable,
}: {
  sessionId: string;
  database: string;
  refreshSignal: string;
  onOpenTable: (database: string, table: string) => void;
  onRefresh: () => void;
  onRenameTable: (database: string, table: string, isView: boolean) => void;
  onDuplicateTable: (database: string, table: string) => void;
  onEmptyTable: (database: string, table: string) => void;
  onTruncateTable: (database: string, table: string) => void;
  onDropTable: (database: string, table: string, isView: boolean) => void;
}) {
  const { t } = useI18n();
  const [load, setLoad] = useState<Load<TableInfo[]>>(IDLE);
  const [keyword, setKeyword] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; name: string; isView: boolean } | null>(null);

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
    setSelectedName(null);
  }, [database]);

  useEffect(() => {
    if (!database) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    api
      .listTables(sessionId, database)
      .then((data) => {
        if (!cancelled) setLoad({ status: "done", data });
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoad({ status: "error", error: toDbError(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, database, refreshSignal]);

  const all = load.status === "done" ? load.data : [];
  const kw = keyword.trim().toLowerCase();
  const filtered = kw
    ? all.filter(
        (table) =>
          table.name.toLowerCase().includes(kw) || (table.comment ?? "").toLowerCase().includes(kw),
      )
    : all;
  const selectedRow = filtered.find((table) => table.name === selectedName) ?? null;

  return (
    <section className="pane">
      <div className="pane-toolbar objects-toolbar">
        <div className="objects-actions">
          <button
            disabled={!selectedRow}
            onClick={() => selectedRow && onOpenTable(database, selectedRow.name)}
          >
            {t("workspace.objects.openTable")}
          </button>
          <button
            disabled={!selectedRow}
            onClick={() =>
              selectedRow && onRenameTable(database, selectedRow.name, selectedRow.kind === "VIEW")
            }
          >
            {t("common.rename")}
          </button>
          <button
            disabled={!selectedRow || selectedRow.kind === "VIEW"}
            onClick={() => selectedRow && onDuplicateTable(database, selectedRow.name)}
          >
            {t("common.duplicate")}
          </button>
          <button
            className="objects-danger-btn"
            disabled={!selectedRow || selectedRow.kind === "VIEW"}
            onClick={() => selectedRow && onEmptyTable(database, selectedRow.name)}
          >
            {t("common.empty")}
          </button>
          <button
            className="objects-danger-btn"
            disabled={!selectedRow || selectedRow.kind === "VIEW"}
            onClick={() => selectedRow && onTruncateTable(database, selectedRow.name)}
          >
            {t("common.truncate")}
          </button>
          <button
            className="objects-danger-btn"
            disabled={!selectedRow}
            onClick={() =>
              selectedRow && onDropTable(database, selectedRow.name, selectedRow.kind === "VIEW")
            }
          >
            {t("common.delete")}
          </button>
          <span className="muted objects-db-label">{database || t("workspace.objects.noDatabase")}</span>
        </div>
        <input
          className="objects-filter"
          placeholder={t("workspace.objects.filterPlaceholder")}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>
      {(load.status === "loading" || load.status === "error") && (
        <Status
          load={load}
          describe={(tables: TableInfo[]) => t("workspace.objects.count", { count: tables.length })}
        />
      )}
      {load.status === "done" && (
        <div className="grid-scroll">
          <table className="grid objects-table">
            <colgroup>
              <col className="obj-col-name" />
              <col className="obj-col-rows" />
              <col className="obj-col-size" />
              <col className="obj-col-engine" />
              <col className="obj-col-time" />
              <col className="obj-col-comment" />
            </colgroup>
            <thead>
              <tr>
                <th>{t("workspace.objects.colName")}</th>
                <th className="numeric">{t("workspace.objects.colRows")}</th>
                <th className="numeric">{t("workspace.objects.colSize")}</th>
                <th>{t("workspace.objects.colEngine")}</th>
                <th>{t("workspace.objects.colModified")}</th>
                <th>{t("workspace.objects.colComment")}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((table) => (
                <tr
                  key={table.name}
                  className={table.name === selectedName ? "row-selected" : undefined}
                  onClick={() => setSelectedName(table.name)}
                  onDoubleClick={() => onOpenTable(database, table.name)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedName(table.name);
                    setMenu({
                      x: e.clientX,
                      y: e.clientY,
                      name: table.name,
                      isView: table.kind === "VIEW",
                    });
                  }}
                  title={t("workspace.objects.dblClickHint")}
                >
                  <td>
                    <span className="objects-name-cell">
                      <svg
                        className={`tree-icon table-icon${table.kind === "VIEW" ? " view" : ""}`}
                        viewBox="0 0 16 16"
                        aria-hidden="true"
                      >
                        <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
                        <path d="M2.5 6h11M6 6v7.5" />
                      </svg>
                      <span className="objects-name-text" title={table.name}>
                        {table.name}
                      </span>
                    </span>
                  </td>
                  <td className="numeric">{table.tableRows ?? ""}</td>
                  <td className="numeric">{table.dataLength !== null ? formatBytes(table.dataLength) : ""}</td>
                  <td>{table.engine ?? ""}</td>
                  <td>{table.updateTime ?? ""}</td>
                  <td className="objects-comment" title={table.comment ?? ""}>
                    {table.comment ?? ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="empty-state">
              {kw ? t("workspace.objects.noMatch") : t("workspace.objects.empty")}
            </div>
          )}
        </div>
      )}
      {load.status === "done" && (
        <div className="data-bottom-bar">
          <div className="status-line">
            {t("workspace.objects.footer", {
              count: filtered.length,
              extra: kw ? t("workspace.objects.footerTotal", { total: all.length }) : "",
            })}
          </div>
        </div>
      )}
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
      {menu && (
        <div
          className="context-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 240)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              onOpenTable(database, menu.name);
              setMenu(null);
            }}
          >
            {t("workspace.objects.openTable")}
          </button>
          <button
            onClick={() => {
              onRefresh();
              setMenu(null);
            }}
          >
            {t("common.refresh")}
          </button>
          <div className="menu-divider" />
          <button
            onClick={() => {
              onRenameTable(database, menu.name, menu.isView);
              setMenu(null);
            }}
          >
            {t("common.renameEllipsis")}
          </button>
          {!menu.isView && (
            <>
              <button
                onClick={() => {
                  onDuplicateTable(database, menu.name);
                  setMenu(null);
                }}
              >
                {t("common.duplicateEllipsis")}
              </button>
              <button
                className="danger"
                onClick={() => {
                  onEmptyTable(database, menu.name);
                  setMenu(null);
                }}
              >
                {t("common.emptyEllipsis")}
              </button>
              <button
                className="danger"
                onClick={() => {
                  onTruncateTable(database, menu.name);
                  setMenu(null);
                }}
              >
                {t("common.truncateEllipsis")}
              </button>
            </>
          )}
          <button
            className="danger"
            onClick={() => {
              onDropTable(database, menu.name, menu.isView);
              setMenu(null);
            }}
          >
            {menu.isView ? t("sidebar.menu.dropView") : t("sidebar.menu.dropTable")}
          </button>
        </div>
      )}
    </section>
  );
}

function splitSqlStatements(sql: string): string[] {
  type Mode = "normal" | "single" | "double" | "backtick" | "line" | "block";
  let mode: Mode = "normal";
  const statements: string[] = [];
  let buf = "";
  let hasSql = false;

  function flush() {
    if (hasSql && buf.trim()) statements.push(buf.trim());
    buf = "";
    hasSql = false;
  }

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (mode === "line") {
      buf += ch;
      if (ch === "\n") mode = "normal";
      continue;
    }
    if (mode === "block") {
      buf += ch;
      if (ch === "*" && next === "/") {
        buf += "/";
        i++;
        mode = "normal";
      }
      continue;
    }
    if (mode === "single" || mode === "double" || mode === "backtick") {
      const quote = mode === "single" ? "'" : mode === "double" ? '"' : "`";
      buf += ch;
      if (ch === "\\" && mode !== "backtick" && next !== undefined) {
        buf += next;
        i++;
      } else if (ch === quote) {
        if (next === quote) {
          buf += next;
          i++;
        } else {
          mode = "normal";
        }
      }
      continue;
    }

    if (ch === ";") {
      flush();
      continue;
    }
    if (ch === "-" && next === "-" && (next === undefined || sql[i + 2] === undefined || /[\s]/.test(sql[i + 2]))) {
      buf += "--";
      i++;
      mode = "line";
      continue;
    }
    if (ch === "#") {
      buf += ch;
      mode = "line";
      continue;
    }
    if (ch === "/" && next === "*") {
      buf += "/*";
      i++;
      mode = "block";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      mode = ch === "'" ? "single" : ch === '"' ? "double" : "backtick";
      hasSql = true;
    } else if (!/\s/.test(ch)) {
      hasSql = true;
    }
    buf += ch;
  }
  flush();
  return statements;
}
