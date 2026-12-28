/**
 * Cross-window bridge between the main window and the "ai-chat" window.
 *
 * The AI window owns the conversation; the main window owns connections and
 * the SQL editor. Tauri events carry the three things that must cross over:
 * the connection context, SQL to insert into the active editor, and a request
 * to open the settings dialog.
 */

import { emitTo, listen, type EventCallback, type UnlistenFn } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import type { DbType } from "../types";

/** Must match the label in `lib.rs` and `capabilities/default.json`. */
export const AI_CHAT_WINDOW = "ai-chat";
export const MAIN_WINDOW = "main";

export const AI_EVENTS = {
  /** AI window -> main: listener registered, please send the context. */
  ready: "ai:ready",
  /** main -> AI window: current connections and the active database. */
  context: "ai:context",
  /** AI window -> main: put SQL into the active SQL tab (and optionally run it). */
  applySql: "ai:apply-sql",
  /** AI window -> main: open the settings dialog on the AI tab. */
  openSettings: "ai:open-settings",
} as const;

export interface AiChatConnection {
  profileId: string;
  name: string;
  dbType: DbType;
  sessionId: string;
  databases: string[];
}

export interface AiChatContext {
  connections: AiChatConnection[];
  activeProfileId: string | null;
  database: string;
}

export interface AiApplySqlPayload {
  sql: string;
  run: boolean;
  /** Connection and database the SQL was generated for; the tab is aligned to them. */
  profileId: string;
  database: string;
}

// ---- main window side -------------------------------------------------------

/**
 * Keeps the AI window informed about connections and serves its requests.
 * `onApplySql` receives a fresh object each time; the caller adds a nonce.
 */
export function useAiChatBridge({
  context,
  onApplySql,
  onOpenSettings,
}: {
  context: AiChatContext;
  onApplySql: (payload: AiApplySqlPayload) => void;
  onOpenSettings: () => void;
}) {
  const contextRef = useRef(context);
  contextRef.current = context;
  const handlersRef = useRef({ onApplySql, onOpenSettings });
  handlersRef.current = { onApplySql, onOpenSettings };

  // Push on every change; emitting while the AI window is closed is a no-op.
  const contextKey = JSON.stringify(context);
  useEffect(() => {
    void emitTo(AI_CHAT_WINDOW, AI_EVENTS.context, contextRef.current).catch(() => undefined);
  }, [contextKey]);

  useEffect(() => {
    const unlisteners: UnlistenFn[] = [];
    let disposed = false;
    const keep = (unlisten: UnlistenFn) => {
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    };
    void (async () => {
      try {
        keep(
          await listen(AI_EVENTS.ready, () => {
            void emitTo(AI_CHAT_WINDOW, AI_EVENTS.context, contextRef.current).catch(
              () => undefined,
            );
          }),
        );
        keep(
          await listen(AI_EVENTS.applySql, (event) => {
            const payload = event.payload as Partial<AiApplySqlPayload> | undefined;
            if (
              typeof payload?.sql === "string" &&
              payload.sql.trim() &&
              typeof payload.profileId === "string" &&
              typeof payload.database === "string"
            ) {
              handlersRef.current.onApplySql({
                sql: payload.sql,
                run: payload.run === true,
                profileId: payload.profileId,
                database: payload.database,
              });
            }
          }),
        );
        keep(await listen(AI_EVENTS.openSettings, () => handlersRef.current.onOpenSettings()));
      } catch {
        // Without event permissions the AI window cannot drive the main window;
        // everything else keeps working.
      }
    })();
    return () => {
      disposed = true;
      unlisteners.splice(0).forEach((unlisten) => unlisten());
    };
  }, []);
}

// ---- AI window side ----------------------------------------------------------

export function emitReady(): Promise<void> {
  return emitTo(MAIN_WINDOW, AI_EVENTS.ready);
}

export function emitApplySql(payload: AiApplySqlPayload): Promise<void> {
  return emitTo(MAIN_WINDOW, AI_EVENTS.applySql, payload);
}

export function emitOpenSettings(): Promise<void> {
  return emitTo(MAIN_WINDOW, AI_EVENTS.openSettings);
}

export function listenForContext(handler: (context: AiChatContext) => void): Promise<UnlistenFn> {
  const callback: EventCallback<AiChatContext> = (event) => handler(event.payload);
  return listen(AI_EVENTS.context, callback);
}
