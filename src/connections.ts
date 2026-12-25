import type { ConnectParams, ConnectionProfile } from "./types";

const STORAGE_KEY = "opennavicat.connections.v1";

export function newProfileId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function toConnectParams(profile: ConnectionProfile): ConnectParams {
  return {
    dbType: profile.dbType,
    host: profile.host.trim(),
    port: profile.port,
    user: profile.user.trim(),
    password: profile.password,
    database: profile.database?.trim() || null,
    sslMode: profile.sslMode,
  };
}

export function loadProfiles(): ConnectionProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .filter((item) => typeof item.id === "string" && typeof item.host === "string")
      .map((item) => ({
        id: String(item.id),
        dbType: item.dbType === "mariadb" ? "mariadb" : "mysql",
        name: typeof item.name === "string" && item.name ? item.name : String(item.host),
        host: String(item.host),
        port: typeof item.port === "number" ? item.port : 3306,
        user: typeof item.user === "string" ? item.user : "root",
        password: typeof item.password === "string" ? item.password : "",
        savePassword: item.savePassword !== false,
        database: typeof item.database === "string" && item.database ? item.database : null,
        sslMode:
          item.sslMode === "disabled" || item.sslMode === "required"
            ? item.sslMode
            : "preferred",
      }));
  } catch {
    return [];
  }
}

export function persistProfiles(profiles: ConnectionProfile[]): void {
  const serializable = profiles.map((profile) => ({
    ...profile,
    password: profile.savePassword ? profile.password : "",
  }));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
  } catch {
    // Storage can be unavailable or full; active sessions still keep working.
  }
}
