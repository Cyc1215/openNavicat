import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { api, toDbError } from "./api";
import { loadProfiles, persistProfiles, toConnectParams } from "./connections";
import { useI18n } from "./i18n";
import ConnectionForm from "./components/ConnectionForm";
import ConnectionInfo from "./components/ConnectionInfo";
import SettingsModal, { type SettingsTab } from "./components/SettingsModal";
import SqlTransferModal from "./components/SqlTransferModal";
import DatabaseModal from "./components/DatabaseModal";
import ObjectActionModal, { type ObjectAction } from "./components/ObjectActionModal";
import SessionWorkspace, {
  templateSql,
  type ConnectedSessionEntry,
  type SqlRequest,
  type TableMutation,
  type ViewRequest,
} from "./components/SessionWorkspace";
import AboutModal from "./components/AboutModal";
import UpdateModal from "./components/UpdateModal";
import Sidebar, { emptyTreeState, type ConnectionTreeState } from "./components/Sidebar";
import { useAiChatBridge, type AiChatContext } from "./ai/bridge";
import { applySettings, loadSettings, persistSettings, type AppSettings } from "./settings";
import type {
  ConnectionProfile,
  DbError,
  DbType,
  SessionInfo,
  TableInfo,
  UpdateCheckOutcome,
} from "./types";
import "./App.css";

const SYSTEM_DATABASES = ["information_schema", "mysql", "performance_schema", "sys"];

function pickDefaultDatabase(databases: string[]): string {
  return databases.find((database) => !SYSTEM_DATABASES.includes(database)) ?? databases[0] ?? "";
}

export default function App() {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<ConnectionProfile[]>(loadProfiles);
  const [trees, setTrees] = useState<Record<string, ConnectionTreeState>>({});
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const [selectedDatabases, setSelectedDatabases] = useState<Record<string, string>>({});
  const [viewRequest, setViewRequest] = useState<ViewRequest | null>(null);
  const [activeTable, setActiveTable] = useState<{
    connectionId: string;
    database: string;
    table: string;
  } | null>(null);
  const [refreshTokens, setRefreshTokens] = useState<Record<string, number>>({});
  const [modal, setModal] = useState<{ initial: ConnectionProfile | null; dbType?: DbType } | null>(null);
  const [connectMenuOpen, setConnectMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [autoUpdateResult, setAutoUpdateResult] = useState<UpdateCheckOutcome | null>(null);
  const [showConnectionInfo, setShowConnectionInfo] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [sqlTransfer, setSqlTransfer] = useState<{
    mode: "export" | "import";
    profileId: string;
    sessionId: string;
    database: string;
    table: string | null;
  } | null>(null);
  const [dbModal, setDbModal] = useState<{
    mode: "create" | "edit";
    profileId: string;
    sessionId: string;
    database?: string;
  } | null>(null);
  const [objectAction, setObjectAction] = useState<{
    profileId: string;
    sessionId: string;
    action: ObjectAction;
  } | null>(null);
  const [tableMutation, setTableMutation] = useState<TableMutation | null>(null);
  const [sqlRequest, setSqlRequest] = useState<SqlRequest | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(280);

  function startSidebarDrag(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(520, Math.max(200, startWidth + ev.clientX - startX));
      setSidebarWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const treesRef = useRef(trees);
  const profilesRef = useRef(profiles);
  const nonceRef = useRef(1);
  const autoCheckRanRef = useRef(false);
  const updateOpenRef = useRef(updateOpen);
  updateOpenRef.current = updateOpen;
  const connectMenuRef = useRef<HTMLDivElement>(null);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  const helpMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoCheckRanRef.current || !settings.autoCheckUpdate) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled || autoCheckRanRef.current) return;
      autoCheckRanRef.current = true;
      api
        .checkUpdate("auto")
        .then((outcome) => {
          if (!cancelled && outcome.available && !updateOpenRef.current) {
            setAutoUpdateResult(outcome);
            setUpdateOpen(true);
          }
        })
        .catch(() => {
          // Silent failure for background startup update checks.
        });
    }, 2000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    profilesRef.current = profiles;
    persistProfiles(profiles);
  }, [profiles]);

  useEffect(() => {
    applySettings(settings);
    persistSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (!connectMenuOpen && !toolsMenuOpen && !helpMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (!connectMenuRef.current?.contains(target)) setConnectMenuOpen(false);
      if (!toolsMenuRef.current?.contains(target)) setToolsMenuOpen(false);
      if (!helpMenuRef.current?.contains(target)) setHelpMenuOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setConnectMenuOpen(false);
        setToolsMenuOpen(false);
        setHelpMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [connectMenuOpen, toolsMenuOpen, helpMenuOpen]);

  const updateTrees = useCallback(
    (updater: (prev: Record<string, ConnectionTreeState>) => Record<string, ConnectionTreeState>) => {
      const next = updater(treesRef.current);
      treesRef.current = next;
      setTrees(next);
    },
    [],
  );

  const patchTree = useCallback(
    (profileId: string, patch: Partial<ConnectionTreeState> | ((tree: ConnectionTreeState) => ConnectionTreeState)) => {
      updateTrees((prev) => {
        const current = prev[profileId] ?? emptyTreeState();
        const next = typeof patch === "function" ? patch(current) : { ...current, ...patch };
        return { ...prev, [profileId]: next };
      });
    },
    [updateTrees],
  );

  const loadTables = useCallback(
    async (profileId: string, database: string, sessionId: string) => {
      patchTree(profileId, (tree) =>
        tree.session?.sessionId === sessionId
          ? {
              ...tree,
              tablesByDatabase: {
                ...tree.tablesByDatabase,
                [database]: {
                  status: "loading",
                  data: tree.tablesByDatabase[database]?.data ?? [],
                },
              },
            }
          : tree,
      );
      try {
        const tables: TableInfo[] = await api.listTables(sessionId, database);
        patchTree(profileId, (tree) =>
          tree.session?.sessionId === sessionId
            ? {
                ...tree,
                tablesByDatabase: { ...tree.tablesByDatabase, [database]: { status: "done", data: tables } },
              }
            : tree,
        );
      } catch (reason) {
        const error: DbError = toDbError(reason);
        patchTree(profileId, (tree) =>
          tree.session?.sessionId === sessionId
            ? {
                ...tree,
                tablesByDatabase: {
                  ...tree.tablesByDatabase,
                  [database]: { status: "error", data: [], message: error.message },
                },
              }
            : tree,
        );
      }
    },
    [patchTree],
  );

  const connectSession = useCallback(
    async (profile: ConnectionProfile, forceReconnect = false): Promise<SessionInfo> => {
      const current = treesRef.current[profile.id] ?? emptyTreeState();
      const oldSession = current.session;

      if (oldSession && !forceReconnect) {
        patchTree(profile.id, { expanded: true, error: null });
        setActiveConnectionId(profile.id);
        const db = selectedDatabases[profile.id] || oldSession.currentDatabase || pickDefaultDatabase(oldSession.databases);
        if (db) setSelectedDatabases((prev) => ({ ...prev, [profile.id]: db }));
        return oldSession;
      }

      patchTree(profile.id, { connecting: true, error: null, expanded: true });
      try {
        const info = await api.connect(toConnectParams(profile));
        if (oldSession) await api.disconnect(oldSession.sessionId).catch(() => undefined);

        const previousDb = selectedDatabases[profile.id];
        const defaultDb =
          (previousDb && info.databases.includes(previousDb) ? previousDb : null) ||
          info.currentDatabase ||
          pickDefaultDatabase(info.databases);

        setSelectedDatabases((prev) => ({ ...prev, [profile.id]: defaultDb }));
        patchTree(profile.id, (tree) => ({
          ...tree,
          session: info,
          expanded: true,
          connecting: false,
          error: null,
          tablesByDatabase: {},
        }));
        setActiveConnectionId(profile.id);
        return info;
      } catch (reason) {
        const error = toDbError(reason);
        patchTree(profile.id, { connecting: false, error });
        throw reason;
      }
    },
    [loadTables, patchTree, selectedDatabases],
  );

  async function handleModalSubmit(profile: ConnectionProfile) {
    const existing = treesRef.current[profile.id]?.session;
    await connectSession(profile, Boolean(existing));
    setShowConnectionInfo(false);
    setProfiles((prev) =>
      prev.some((item) => item.id === profile.id)
        ? prev.map((item) => (item.id === profile.id ? profile : item))
        : [...prev, profile],
    );
  }

  const handleSelectConnection = useCallback((profileId: string) => {
    setActiveConnectionId(profileId);
    setShowConnectionInfo(true);
    setActiveTable((prev) => (prev && prev.connectionId !== profileId ? null : prev));
  }, []);

  const handleOpenConnection = useCallback(
    (profile: ConnectionProfile) => {
      setActiveConnectionId(profile.id);
      setShowConnectionInfo(false);
      void connectSession(profile).catch(() => undefined);
    },
    [connectSession],
  );

  const handleToggleConnection = useCallback(
    (profile: ConnectionProfile) => {
      const tree = treesRef.current[profile.id] ?? emptyTreeState();
      if (tree.session && tree.expanded) {
        patchTree(profile.id, { expanded: false });
      } else {
        handleOpenConnection(profile);
      }
    },
    [handleOpenConnection, patchTree],
  );

  const handleDisconnect = useCallback(
    async (profileId: string) => {
      const session = treesRef.current[profileId]?.session;
      if (!session) return;
      await api.disconnect(session.sessionId).catch(() => undefined);
      nonceRef.current += 1;
      setTableMutation({ kind: "disconnect", profileId, nonce: nonceRef.current });
      setViewRequest((prev) => (prev?.profileId === profileId ? null : prev));
      setSqlRequest((prev) => (prev?.profileId === profileId ? null : prev));
      patchTree(profileId, emptyTreeState());
      setActiveConnectionId((prev) => {
        if (prev !== profileId) return prev;
        const fallback = profilesRef.current.find(
          (item) => item.id !== profileId && Boolean(treesRef.current[item.id]?.session),
        );
        return fallback?.id ?? prev;
      });
      setActiveTable((prev) => (prev?.connectionId === profileId ? null : prev));
    },
    [patchTree],
  );

  function handleDelete(profileId: string) {
    const profile = profilesRef.current.find((item) => item.id === profileId);
    if (!profile) return;
    if (!window.confirm(t("app.confirmDeleteConnection", { name: profile.name }))) return;
    const session = treesRef.current[profileId]?.session;
    if (session) void api.disconnect(session.sessionId).catch(() => undefined);

    nonceRef.current += 1;
    setTableMutation({ kind: "disconnect", profileId, nonce: nonceRef.current });
    setViewRequest((prev) => (prev?.profileId === profileId ? null : prev));
    setSqlRequest((prev) => (prev?.profileId === profileId ? null : prev));
    setProfiles((prev) => prev.filter((item) => item.id !== profileId));
    updateTrees((prev) => {
      const next = { ...prev };
      delete next[profileId];
      return next;
    });
    setSelectedDatabases((prev) => {
      const next = { ...prev };
      delete next[profileId];
      return next;
    });
    if (activeConnectionId === profileId) {
      const fallback = profilesRef.current.find(
        (item) => item.id !== profileId && Boolean(treesRef.current[item.id]?.session),
      );
      setActiveConnectionId(fallback?.id ?? null);
    }
    setActiveTable((prev) => (prev?.connectionId === profileId ? null : prev));
  }

  function handleToggleDatabase(profile: ConnectionProfile, database: string) {
    const tree = treesRef.current[profile.id] ?? emptyTreeState();
    if (!tree.session) return;
    const expanding = !tree.expandedDatabases[database];
    patchTree(profile.id, (current) => ({
      ...current,
      expandedDatabases: { ...current.expandedDatabases, [database]: expanding },
    }));
    if (expanding && !tree.tablesByDatabase[database]) {
      void loadTables(profile.id, database, tree.session.sessionId);
    }
  }

  function handleSelectDatabase(profile: ConnectionProfile, database: string) {
    if (!treesRef.current[profile.id]?.session) return;
    setActiveConnectionId(profile.id);
    setShowConnectionInfo(false);
    setSelectedDatabases((prev) => ({ ...prev, [profile.id]: database }));
  }

  function handleOpenDatabase(profile: ConnectionProfile, database: string) {
    const tree = treesRef.current[profile.id] ?? emptyTreeState();
    if (!tree.session) return;
    patchTree(profile.id, (current) => ({
      ...current,
      expandedDatabases: { ...current.expandedDatabases, [database]: true },
    }));
    setActiveConnectionId(profile.id);
    setShowConnectionInfo(false);
    setSelectedDatabases((prev) => ({ ...prev, [profile.id]: database }));
    nonceRef.current += 1;
    setViewRequest({ kind: "objects", profileId: profile.id, database, nonce: nonceRef.current });
    setActiveTable(null);
    if (!tree.tablesByDatabase[database]) {
      void loadTables(profile.id, database, tree.session.sessionId);
    }
  }

  function handleOpenTable(
    profileId: string,
    database: string,
    table: string,
    tab: "data" | "structure" = "data",
  ) {
    const session = treesRef.current[profileId]?.session;
    if (!session) return;
    nonceRef.current += 1;
    const request: ViewRequest = {
      kind: "table",
      profileId,
      database,
      table,
      tab,
      nonce: nonceRef.current,
    };
    setActiveConnectionId(profileId);
    setSelectedDatabases((prev) => ({ ...prev, [profileId]: database }));
    setViewRequest(request);
    setShowConnectionInfo(false);
    setActiveTable({ connectionId: profileId, database, table });
    patchTree(profileId, (tree) => ({
      ...tree,
      expandedDatabases: { ...tree.expandedDatabases, [database]: true },
    }));
  }

  function handleQueryTable(profileId: string, database: string, table: string) {
    if (!treesRef.current[profileId]?.session) return;
    nonceRef.current += 1;
    setActiveConnectionId(profileId);
    setSelectedDatabases((prev) => ({ ...prev, [profileId]: database }));
    setViewRequest({
      kind: "sql",
      profileId,
      database,
      sql: templateSql(database, table),
      nonce: nonceRef.current,
    });
    setShowConnectionInfo(false);
    setActiveTable({ connectionId: profileId, database, table });
    patchTree(profileId, (tree) => ({
      ...tree,
      expandedDatabases: { ...tree.expandedDatabases, [database]: true },
    }));
  }

  function handleNewDatabaseQuery(profileId: string, database: string) {
    if (!treesRef.current[profileId]?.session) return;
    nonceRef.current += 1;
    setActiveConnectionId(profileId);
    setSelectedDatabases((prev) => ({ ...prev, [profileId]: database }));
    setViewRequest({ kind: "sql", profileId, database, nonce: nonceRef.current });
    setShowConnectionInfo(false);
    setActiveTable(null);
    patchTree(profileId, (tree) => ({
      ...tree,
      expandedDatabases: { ...tree.expandedDatabases, [database]: true },
    }));
  }

  function handleNewQuery() {
    if (!activeConnectionId || !activeSession) {
      setModal({ initial: null });
      return;
    }
    nonceRef.current += 1;
    const nonce = nonceRef.current;
    setShowConnectionInfo(false);
    setViewRequest({
      kind: "sql",
      profileId: activeConnectionId,
      database: selectedDatabase,
      nonce,
    });
    setActiveTable((prev) => (prev?.connectionId === activeConnectionId ? null : prev));
  }

  function handleAiApplySql(payload: { sql: string; run: boolean; profileId: string; database: string }) {
    if (!hasAnySession) return;
    nonceRef.current += 1;
    setShowConnectionInfo(false);
    setSqlRequest({ ...payload, nonce: nonceRef.current });
  }

  const refreshDatabases = useCallback(
    async (profileId: string, sessionId: string, options?: { select?: string; removed?: string }) => {
      try {
        const databases = await api.listDatabases(sessionId);
        patchTree(profileId, (tree) => {
          if (tree.session?.sessionId !== sessionId) return tree;
          const expandedDatabases = { ...tree.expandedDatabases };
          const tablesByDatabase = { ...tree.tablesByDatabase };
          if (options?.removed) {
            delete expandedDatabases[options.removed];
            delete tablesByDatabase[options.removed];
          }
          return {
            ...tree,
            session: { ...tree.session, databases },
            expandedDatabases,
            tablesByDatabase,
          };
        });
        setSelectedDatabases((prev) => {
          const current = prev[profileId];
          if (options?.select && databases.includes(options.select)) {
            return { ...prev, [profileId]: options.select };
          }
          if (options?.removed && current === options.removed) {
            return { ...prev, [profileId]: pickDefaultDatabase(databases) };
          }
          if (!current || !databases.includes(current)) {
            return { ...prev, [profileId]: pickDefaultDatabase(databases) };
          }
          return prev;
        });
      } catch (reason) {
        window.alert(t("app.alertRefreshDatabasesFailed", { message: toDbError(reason).message }));
      }
    },
    [patchTree],
  );

  const openTableAction = useCallback((profileId: string, action: ObjectAction) => {
    const sessionId = treesRef.current[profileId]?.session?.sessionId;
    if (!sessionId) return;
    setObjectAction({ profileId, sessionId, action });
  }, []);

  const handleObjectActionDone = useCallback(
    (
      profileId: string,
      sessionId: string,
      result: { action: ObjectAction; newName?: string },
    ) => {
      const { action, newName } = result;
      if (action.kind === "dropDatabase") {
        nonceRef.current += 1;
        setTableMutation({
          kind: "dropDatabase",
          profileId,
          database: action.database,
          nonce: nonceRef.current,
        });
        setViewRequest((prev) =>
          prev?.profileId === profileId &&
          "database" in prev &&
          prev.database === action.database
            ? null
            : prev,
        );
        setActiveTable((prev) =>
          prev?.connectionId === profileId && prev.database === action.database ? null : prev,
        );
        void refreshDatabases(profileId, sessionId, { removed: action.database });
        return;
      }

      if (action.kind === "renameTable" && newName) {
        nonceRef.current += 1;
        setTableMutation({
          kind: "rename",
          profileId,
          database: action.database,
          table: action.table,
          newName,
          nonce: nonceRef.current,
        });
        setActiveTable((prev) =>
          prev?.connectionId === profileId &&
          prev.database === action.database &&
          prev.table === action.table
            ? { ...prev, table: newName }
            : prev,
        );
      } else if (action.kind === "dropTable") {
        nonceRef.current += 1;
        setTableMutation({
          kind: "drop",
          profileId,
          database: action.database,
          table: action.table,
          nonce: nonceRef.current,
        });
        setViewRequest((prev) =>
          prev?.kind === "table" &&
          prev.profileId === profileId &&
          prev.database === action.database &&
          prev.table === action.table
            ? null
            : prev,
        );
        setActiveTable((prev) =>
          prev?.connectionId === profileId &&
          prev.database === action.database &&
          prev.table === action.table
            ? null
            : prev,
        );
      }

      void loadTables(profileId, action.database, sessionId);
      setRefreshTokens((prev) => ({
        ...prev,
        [profileId]: (prev[profileId] ?? 0) + 1,
      }));
    },
    [loadTables, refreshDatabases],
  );

  const handleActiveConnectionChange = useCallback((profileId: string) => {
    setActiveConnectionId((prev) => (prev === profileId ? prev : profileId));
  }, []);

  const handleActiveTableChange = useCallback(
    (table: { connectionId: string; database: string; table: string } | null) => {
      setActiveTable((prev) => {
        if (prev === null && table === null) return prev;
        if (
          prev &&
          table &&
          prev.connectionId === table.connectionId &&
          prev.database === table.database &&
          prev.table === table.table
        ) {
          return prev;
        }
        return table;
      });
    },
    [],
  );

  const activeProfile = profiles.find((profile) => profile.id === activeConnectionId) ?? null;
  const activeTree = activeConnectionId ? trees[activeConnectionId] : undefined;
  const activeSession = activeTree?.session ?? null;
  const selectedDatabase = activeConnectionId
    ? selectedDatabases[activeConnectionId] || activeSession?.currentDatabase || pickDefaultDatabase(activeSession?.databases ?? [])
    : "";
  const connectedSessions: ConnectedSessionEntry[] = profiles.flatMap((profile) => {
    const session = trees[profile.id]?.session;
    if (!session) return [];
    return [
      {
        profileId: profile.id,
        name: profile.name,
        dbType: session.serverKind ?? profile.dbType,
        session,
        selectedDatabase:
          selectedDatabases[profile.id] ||
          session.currentDatabase ||
          pickDefaultDatabase(session.databases),
        refreshToken: refreshTokens[profile.id] ?? 0,
      },
    ];
  });
  const connectedCount = connectedSessions.length;
  const hasAnySession = connectedCount > 0;
  const showWorkspace = hasAnySession && Boolean(activeSession && activeProfile && !showConnectionInfo);

  const aiChatContext: AiChatContext = {
    connections: connectedSessions.map((entry) => ({
      profileId: entry.profileId,
      name: entry.name,
      dbType: entry.dbType,
      sessionId: entry.session.sessionId,
      databases: entry.session.databases,
    })),
    activeProfileId: activeProfile?.id ?? connectedSessions[0]?.profileId ?? null,
    database:
      activeSession && activeProfile
        ? selectedDatabase
        : (connectedSessions[0]?.selectedDatabase ?? ""),
  };
  useAiChatBridge({
    context: aiChatContext,
    onApplySql: handleAiApplySql,
    onOpenSettings: () => {
      setSettingsTab("ai");
      setSettingsOpen(true);
    },
  });

  return (
    <div className="app">
      <header className="ribbon">
        <div className="connect-menu-wrap" ref={connectMenuRef}>
          <button
            className={`ribbon-button${connectMenuOpen ? " active" : ""}`}
            onClick={() => setConnectMenuOpen((open) => !open)}
          >
            <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
              <ellipse cx="11.5" cy="6.5" rx="6.2" ry="2.6" />
              <path d="M5.3 6.5v10.5c0 1.44 2.78 2.6 6.2 2.6 1.25 0 2.42-.15 3.4-.42" />
              <path d="M17.7 6.5v4.5" />
              <path d="M5.3 11.75c0 1.44 2.78 2.6 6.2 2.6 1.38 0 2.65-.18 3.68-.5" />
              <circle cx="17.5" cy="17.5" r="3.4" className="badge-circle" />
              <path d="M16 17.5h3M17.5 16v3" className="badge-plus" />
            </svg>
            <span className="ribbon-label">
              {t("app.ribbon.connect")} <span className="caret">▾</span>
            </span>
          </button>
          {connectMenuOpen && (
            <div className="dropdown-menu">
              <button
                onClick={() => {
                  setConnectMenuOpen(false);
                  setModal({ initial: null, dbType: "mysql" });
                }}
              >
                <span className="menu-db-dot" /> MySQL...
              </button>
              <button
                onClick={() => {
                  setConnectMenuOpen(false);
                  setModal({ initial: null, dbType: "mariadb" });
                }}
              >
                <span className="menu-db-dot mariadb" /> MariaDB...
              </button>
            </div>
          )}
        </div>

        <button
          className="ribbon-button"
          onClick={handleNewQuery}
          title={activeSession ? t("app.ribbon.newQueryTitle") : t("app.ribbon.newQueryDisabledTitle")}
        >
          <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15.8 5.2a2.6 2.6 0 0 0-4.4 1.6L9.8 17.4a2.6 2.6 0 0 1-2.6 2.2 2 2 0 0 1-1.3-.5" />
            <path d="M7.8 11.4h6.8" />
          </svg>
          <span className="ribbon-label">{t("app.ribbon.newQuery")}</span>
        </button>

        <button
          className="ribbon-button"
          disabled={!activeSession || !selectedDatabase || !activeProfile}
          onClick={() => {
            if (!activeSession || !activeConnectionId || !selectedDatabase) return;
            void loadTables(activeConnectionId, selectedDatabase, activeSession.sessionId);
            setRefreshTokens((prev) => ({
              ...prev,
              [activeConnectionId]: (prev[activeConnectionId] ?? 0) + 1,
            }));
          }}
          title={t("app.ribbon.refreshTitle")}
        >
          <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M19 12a7 7 0 1 1-2.05-4.95L19 9.1" />
            <path d="M19 4.7v4.4h-4.4" />
          </svg>
          <span className="ribbon-label">{t("app.ribbon.refresh")}</span>
        </button>

        {settings.ai.enabled && (
          <button
            className="ribbon-button"
            onClick={() =>
              void api.openAiChatWindow().catch((reason) => window.alert(toDbError(reason).message))
            }
            title={t("app.ribbon.aiQueryTitle")}
          >
            <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M11 4l1.6 4.4L17 10l-4.4 1.6L11 16l-1.6-4.4L5 10l4.4-1.6z" />
              <path d="M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
            </svg>
            <span className="ribbon-label">{t("app.ribbon.aiQuery")}</span>
          </button>
        )}

        <div className="connect-menu-wrap" ref={toolsMenuRef}>
          <button
            className={`ribbon-button${toolsMenuOpen ? " active" : ""}`}
            title={profiles.length === 0 ? t("app.ribbon.toolsDisabledTitle") : t("app.ribbon.toolsTitle")}
            onClick={() => setToolsMenuOpen((open) => !open)}
          >
            <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15.3 6.2a4.3 4.3 0 0 0-5.4 5.4l-5.1 5.1a1.6 1.6 0 1 0 2.3 2.3l5.1-5.1a4.3 4.3 0 0 0 5.4-5.4L15 11.1l-2.1-2.1z" />
            </svg>
            <span className="ribbon-label">
              {t("app.ribbon.tools")} <span className="caret">▾</span>
            </span>
          </button>
          {toolsMenuOpen && (
            <div className="dropdown-menu">
              <button
                disabled={profiles.length === 0}
                onClick={() => {
                  setToolsMenuOpen(false);
                  void api
                    .openStructureSyncWindow()
                    .catch((reason) => window.alert(toDbError(reason).message));
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M14.5 6.5a4 4 0 0 0-5.2 5.2L4 17l3 3 5.3-5.3a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.4-2.4z" />
                </svg>
                {t("app.ribbon.structureSync")}
              </button>
            </div>
          )}
        </div>

        <div className="ribbon-divider" />

        <button
          className={`ribbon-button${settingsOpen ? " active" : ""}`}
          onClick={() => {
            setSettingsTab("general");
            setSettingsOpen(true);
          }}
          title={t("app.ribbon.settingsTitle")}
        >
          <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
            <g transform="translate(12 12) scale(0.76) translate(-12 -12)" strokeWidth="2.1">
              <circle cx="12" cy="12" r="3.4" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.6.65 1 1.26 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z" />
            </g>
          </svg>
          <span className="ribbon-label">{t("app.ribbon.settings")}</span>
        </button>

        <div className="connect-menu-wrap" ref={helpMenuRef}>
          <button
            className={`ribbon-button${helpMenuOpen ? " active" : ""}`}
            onClick={() => setHelpMenuOpen((open) => !open)}
          >
            <svg className="ribbon-svg" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="7.6" />
              <path d="M9.7 9.6a2.35 2.35 0 0 1 4.6.65c0 1.55-2.3 1.95-2.3 3.35" />
              <path d="M12 16.4h.01" />
            </svg>
            <span className="ribbon-label">
              {t("app.ribbon.help")} <span className="caret">▾</span>
            </span>
          </button>
          {helpMenuOpen && (
            <div className="dropdown-menu">
              <button
                onClick={() => {
                  setHelpMenuOpen(false);
                  setAutoUpdateResult(null);
                  setUpdateOpen(true);
                }}
              >
                {t("app.ribbon.checkUpdate")}
              </button>
              <button
                onClick={() => {
                  setHelpMenuOpen(false);
                  setAboutOpen(true);
                }}
              >
                {t("app.ribbon.about")}
              </button>
            </div>
          )}
        </div>

        {activeSession && activeProfile ? (
          <div className="active-target">
            <span className="status-dot" />
            <span className="target-name" title={activeProfile.name}>{activeProfile.name}</span>
            <span className="target-detail" title={activeSession.serverVersion}>{activeSession.serverVersion}</span>
            <span
              className="target-detail"
              title={`${activeProfile.user}@${activeProfile.host}:${activeProfile.port}`}
            >
              {activeProfile.user}@{activeProfile.host}:{activeProfile.port}
            </span>
            <button className="ghost" onClick={() => setShowConnectionInfo(true)}>
              {t("app.ribbon.info")}
            </button>
            <button className="ghost" onClick={() => void handleDisconnect(activeProfile.id)}>
              {t("app.ribbon.disconnect")}
            </button>
          </div>
        ) : (
          <div className="active-target muted">
            <span className="active-target-hint">{t("app.ribbon.multiHint")}</span>
          </div>
        )}
      </header>

      <div className="main">
        <Sidebar
          width={sidebarWidth}
          profiles={profiles}
          trees={trees}
          activeTable={activeTable}
          activeDatabase={
            activeConnectionId && selectedDatabase
              ? { connectionId: activeConnectionId, database: selectedDatabase }
              : null
          }
          onNewConnection={(dbType = "mysql") => setModal({ initial: null, dbType })}
          onSelectConnection={handleSelectConnection}
          onOpenConnection={handleOpenConnection}
          onToggleConnection={handleToggleConnection}
          onDisconnect={(id) => void handleDisconnect(id)}
          onEdit={(profile) => setModal({ initial: profile })}
          onDelete={handleDelete}
          onSelectDatabase={handleSelectDatabase}
          onOpenDatabase={handleOpenDatabase}
          onToggleDatabase={handleToggleDatabase}
          onRefreshTables={(profile, database) => {
            const session = treesRef.current[profile.id]?.session;
            if (session) void loadTables(profile.id, database, session.sessionId);
            setRefreshTokens((prev) => ({
              ...prev,
              [profile.id]: (prev[profile.id] ?? 0) + 1,
            }));
          }}
          onOpenTable={handleOpenTable}
          onQueryTable={handleQueryTable}
          onNewDatabaseQuery={handleNewDatabaseQuery}
          onRunSqlFile={(profileId, database) => {
            const sessionId = treesRef.current[profileId]?.session?.sessionId;
            if (sessionId) setSqlTransfer({ mode: "import", profileId, sessionId, database, table: null });
          }}
          onDumpSql={(profileId, database, table) => {
            const sessionId = treesRef.current[profileId]?.session?.sessionId;
            if (sessionId) {
              setSqlTransfer({ mode: "export", profileId, sessionId, database, table: table ?? null });
            }
          }}
          onCreateDatabase={(profileId) => {
            const sessionId = treesRef.current[profileId]?.session?.sessionId;
            if (sessionId) setDbModal({ mode: "create", profileId, sessionId });
          }}
          onEditDatabase={(profileId, database) => {
            const sessionId = treesRef.current[profileId]?.session?.sessionId;
            if (sessionId) setDbModal({ mode: "edit", profileId, sessionId, database });
          }}
          onDropDatabase={(profileId, database) =>
            openTableAction(profileId, { kind: "dropDatabase", database })
          }
          onRenameTable={(profileId, database, table, isView) =>
            openTableAction(profileId, { kind: "renameTable", database, table, isView })
          }
          onDuplicateTable={(profileId, database, table) =>
            openTableAction(profileId, { kind: "duplicateTable", database, table })
          }
          onEmptyTable={(profileId, database, table) =>
            openTableAction(profileId, { kind: "emptyTable", database, table })
          }
          onTruncateTable={(profileId, database, table) =>
            openTableAction(profileId, { kind: "truncateTable", database, table })
          }
          onDropTable={(profileId, database, table, isView) =>
            openTableAction(profileId, { kind: "dropTable", database, table, isView })
          }
        />
        <div
          className="sidebar-splitter"
          role="separator"
          aria-orientation="vertical"
          title={t("app.splitter.sidebarTitle")}
          onPointerDown={startSidebarDrag}
          onDoubleClick={() => setSidebarWidth(280)}
        />

        {hasAnySession && (
          <SessionWorkspace
            hidden={!showWorkspace}
            sessions={connectedSessions}
            activeProfileId={activeProfile?.id ?? connectedSessions[0].profileId}
            activeDatabase={
              activeSession && activeProfile
                ? selectedDatabase
                : connectedSessions[0].selectedDatabase
            }
            viewRequest={viewRequest}
            tableMutation={tableMutation}
            sqlRequest={sqlRequest}
            onActiveConnectionChange={handleActiveConnectionChange}
            onSelectedDatabaseChange={(profileId, database) => {
              setSelectedDatabases((prev) => ({ ...prev, [profileId]: database }));
              patchTree(profileId, (tree) => ({
                ...tree,
                expandedDatabases: { ...tree.expandedDatabases, [database]: true },
              }));
              const session = treesRef.current[profileId]?.session;
              const cached = treesRef.current[profileId]?.tablesByDatabase[database];
              if (session && !cached) void loadTables(profileId, database, session.sessionId);
            }}
            onActiveTableChange={handleActiveTableChange}
            onRefreshTables={(profileId, database) => {
              const session = treesRef.current[profileId]?.session;
              if (session && database) {
                void loadTables(profileId, database, session.sessionId);
                setRefreshTokens((prev) => ({
                  ...prev,
                  [profileId]: (prev[profileId] ?? 0) + 1,
                }));
              }
            }}
            onRenameTable={(profileId, database, table, isView) =>
              openTableAction(profileId, { kind: "renameTable", database, table, isView })
            }
            onDuplicateTable={(profileId, database, table) =>
              openTableAction(profileId, { kind: "duplicateTable", database, table })
            }
            onEmptyTable={(profileId, database, table) =>
              openTableAction(profileId, { kind: "emptyTable", database, table })
            }
            onTruncateTable={(profileId, database, table) =>
              openTableAction(profileId, { kind: "truncateTable", database, table })
            }
            onDropTable={(profileId, database, table, isView) =>
              openTableAction(profileId, { kind: "dropTable", database, table, isView })
            }
          />
        )}
        {!showWorkspace && activeProfile ? (
          <ConnectionInfo
            profile={activeProfile}
            tree={activeTree ?? emptyTreeState()}
            selectedDatabase={selectedDatabase}
            onConnect={() => {
              void connectSession(activeProfile).catch(() => undefined);
            }}
            onOpenWorkspace={() => {
              handleNewQuery();
            }}
            onDisconnect={() => void handleDisconnect(activeProfile.id)}
            onEdit={() => setModal({ initial: activeProfile })}
            onNewConnection={() => setModal({ initial: null, dbType: activeProfile.dbType })}
          />
        ) : !showWorkspace ? (
          <main className="welcome-pane">
            <div className="welcome-card">
              <h2>{t("app.welcome.title")}</h2>
              <p>{t("app.welcome.desc")}</p>
              {profiles.length > 0 && (
                <div className="quick-list">
                  {profiles.map((profile) => {
                    const online = Boolean(trees[profile.id]?.session);
                    return (
                      <div className="quick-item" key={profile.id}>
                        <div className="quick-info">
                          <span className={online ? "status-dot" : "status-dot offline"} />
                          <strong>{profile.name}</strong>
                          <span className="muted">
                            {profile.user}@{profile.host}:{profile.port}
                          </span>
                        </div>
                        <div className="quick-actions">
                          <button className="secondary-button" onClick={() => setModal({ initial: profile })}>
                            {t("common.edit")}
                          </button>
                          <button
                            className="primary"
                            onClick={() => {
                              if (online) {
                                setActiveConnectionId(profile.id);
                                setShowConnectionInfo(true);
                              } else {
                                handleOpenConnection(profile);
                              }
                            }}
                          >
                            {online ? t("app.welcome.switch") : t("common.connect")}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="welcome-actions">
                <button className="primary" onClick={() => setModal({ initial: null, dbType: "mysql" })}>
                  {t("app.welcome.newConnection")}
                </button>
                <button className="secondary-button" onClick={() => setModal({ initial: null, dbType: "mariadb" })}>
                  {t("app.welcome.newMariadbConnection")}
                </button>
              </div>
            </div>
          </main>
        ) : null}
      </div>

      <footer className="statusbar">
        <span>{t("app.status.connectedCount", { count: connectedCount })}</span>
        <span>{t("app.status.savedCount", { count: profiles.length })}</span>
        {activeSession && <span>{t("app.status.serverVersion", { version: activeSession.serverVersion })}</span>}
        {activeSession && activeSession.currentDatabase && (
          <span>{t("app.status.defaultDb", { database: activeSession.currentDatabase })}</span>
        )}
      </footer>

      {modal && (
        <ConnectionForm
          initial={modal.initial}
          defaultDbType={modal.dbType}
          onClose={() => setModal(null)}
          onSubmit={handleModalSubmit}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          initialTab={settingsTab}
          onChange={setSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} />}

      {updateOpen && (
        <UpdateModal
          initialResult={autoUpdateResult}
          onClose={() => {
            setUpdateOpen(false);
            setAutoUpdateResult(null);
          }}
        />
      )}

      {sqlTransfer && (
        <SqlTransferModal
          mode={sqlTransfer.mode}
          sessionId={sqlTransfer.sessionId}
          database={sqlTransfer.database}
          table={sqlTransfer.table}
          onClose={() => setSqlTransfer(null)}
          onImportFinished={() => {
            void loadTables(sqlTransfer.profileId, sqlTransfer.database, sqlTransfer.sessionId);
            setRefreshTokens((prev) => ({
              ...prev,
              [sqlTransfer.profileId]: (prev[sqlTransfer.profileId] ?? 0) + 1,
            }));
          }}
        />
      )}

      {dbModal && (
        <DatabaseModal
          mode={dbModal.mode}
          sessionId={dbModal.sessionId}
          initialDatabase={dbModal.database}
          onClose={() => setDbModal(null)}
          onSuccess={(database) => {
            void refreshDatabases(dbModal.profileId, dbModal.sessionId, {
              select: dbModal.mode === "create" ? database : undefined,
            });
          }}
        />
      )}

      {objectAction && (
        <ObjectActionModal
          sessionId={objectAction.sessionId}
          action={objectAction.action}
          onClose={() => setObjectAction(null)}
          onDone={(result) =>
            handleObjectActionDone(objectAction.profileId, objectAction.sessionId, result)
          }
        />
      )}
    </div>
  );
}
