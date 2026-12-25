import { useEffect, useState, type FormEvent } from "react";
import { api, toDbError } from "../api";
import { newProfileId, toConnectParams } from "../connections";
import { useI18n } from "../i18n";
import type { ConnectionProfile, DbError, DbType, SslMode } from "../types";

interface Props {
  initial: ConnectionProfile | null;
  defaultDbType?: DbType;
  onClose: () => void;
  onSubmit: (profile: ConnectionProfile) => Promise<void>;
}

export default function ConnectionForm({ initial, defaultDbType = "mysql", onClose, onSubmit }: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"general" | "ssl">("general");
  const [dbType, setDbType] = useState<DbType>(initial?.dbType ?? defaultDbType);
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "localhost");
  const [port, setPort] = useState(String(initial?.port ?? 3306));
  const [user, setUser] = useState(initial?.user ?? "root");
  const [password, setPassword] = useState(initial?.password ?? "");
  const [savePassword, setSavePassword] = useState(initial?.savePassword ?? true);
  const [database, setDatabase] = useState(initial?.database ?? "");
  const [sslMode, setSslMode] = useState<SslMode>(initial?.sslMode ?? "preferred");
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [error, setError] = useState<DbError | null>(null);
  const [testOk, setTestOk] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  function buildProfile(): ConnectionProfile | null {
    const portNumber = Number(port);
    if (!host.trim()) {
      setError({ message: t("connForm.errorHostRequired"), code: null });
      setTab("general");
      return null;
    }
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      setError({ message: t("connForm.errorPortInvalid"), code: null });
      setTab("general");
      return null;
    }
    if (!user.trim()) {
      setError({ message: t("connForm.errorUserRequired"), code: null });
      setTab("general");
      return null;
    }
    return {
      id: initial?.id ?? newProfileId(),
      dbType: initial ? initial.dbType : dbType,
      name: name.trim() || host.trim(),
      host: host.trim(),
      port: portNumber,
      user: user.trim(),
      password,
      savePassword,
      database: database.trim() || null,
      sslMode,
    };
  }

  async function handleTest() {
    const profile = buildProfile();
    if (!profile) return;
    setBusy("test");
    setError(null);
    setTestOk(null);
    try {
      const message = await api.testConnection(toConnectParams(profile));
      setTestOk(message);
    } catch (reason) {
      setError(toDbError(reason));
    } finally {
      setBusy(null);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const profile = buildProfile();
    if (!profile || busy) return;
    setBusy("save");
    setError(null);
    try {
      await onSubmit(profile);
      onClose();
    } catch (reason) {
      setError(toDbError(reason));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="conn-modal" onSubmit={handleSubmit}>
        <div className="modal-title">
          <span>
            {initial
              ? dbType === "mariadb"
                ? t("connForm.titleEditMariadb")
                : t("connForm.titleEdit")
              : dbType === "mariadb"
                ? t("connForm.titleNewMariadb")
                : t("connForm.titleNew")}
          </span>
          <button type="button" className="modal-x" onClick={onClose} disabled={busy !== null} aria-label={t("common.close")}>
            ×
          </button>
        </div>

        <div className="modal-tabs">
          <button type="button" className={tab === "general" ? "active" : ""} onClick={() => setTab("general")}>
            {t("connForm.tab.general")}
          </button>
          <button type="button" className={tab === "ssl" ? "active" : ""} onClick={() => setTab("ssl")}>
            {t("connForm.tab.ssl")}
          </button>
        </div>

        <div className="modal-body">
          {tab === "general" ? (
            <>
              <div className="conn-illustration" aria-hidden="true">
                <span className="navicat-mark">N</span>
                <span className="conn-line" />
                <span className={`db-cylinder${dbType === "mariadb" ? " mariadb" : ""}`} />
              </div>
              <div className="form-grid">
                <label htmlFor="conn-db-type">{t("connForm.dbType")}</label>
                <select
                  id="conn-db-type"
                  value={dbType}
                  disabled={initial !== null}
                  onChange={(e) => setDbType(e.target.value as DbType)}
                >
                  <option value="mysql">MySQL</option>
                  <option value="mariadb">MariaDB</option>
                </select>
                <label htmlFor="conn-name">{t("connForm.name")}</label>
                <input
                  id="conn-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={host || t("connForm.namePlaceholder")}
                  autoFocus
                />
                <label htmlFor="conn-host">{t("connForm.host")}</label>
                <input id="conn-host" value={host} onChange={(e) => setHost(e.target.value)} />
                <label htmlFor="conn-port">{t("connForm.port")}</label>
                <input id="conn-port" className="port-input" value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
                <label htmlFor="conn-user">{t("connForm.user")}</label>
                <input id="conn-user" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
                <label htmlFor="conn-password">{t("connForm.password")}</label>
                <div className="password-field">
                  <input
                    id="conn-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                  <label className="save-password">
                    <input
                      type="checkbox"
                      checked={savePassword}
                      onChange={(e) => setSavePassword(e.target.checked)}
                    />
                    {t("connForm.savePassword")}
                  </label>
                </div>
                <label htmlFor="conn-database">
                  {t("connForm.database")} <span className="optional">{t("connForm.optional")}</span>:
                </label>
                <input
                  id="conn-database"
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder={t("connForm.databasePlaceholder")}
                />
              </div>
            </>
          ) : (
            <div className="ssl-panel">
              <label htmlFor="conn-ssl">{t("connForm.sslMode")}</label>
              <select id="conn-ssl" value={sslMode} onChange={(e) => setSslMode(e.target.value as SslMode)}>
                <option value="preferred">{t("connForm.sslPreferred")}</option>
                <option value="disabled">{t("connForm.sslDisabled")}</option>
                <option value="required">{t("connForm.sslRequired")}</option>
              </select>
              <p>{t("connForm.sslHint")}</p>
            </div>
          )}

          {error && (
            <div className="error-box modal-error">
              {error.code && <span className="error-code">[{error.code}]</span>}
              {error.message}
            </div>
          )}
          {testOk && !error && <div className="test-ok">{testOk}</div>}
        </div>

        <div className="modal-footer">
          <button type="button" className="secondary-button test-button" onClick={handleTest} disabled={busy !== null}>
            {busy === "test" ? t("connForm.testing") : t("connForm.test")}
          </button>
          <div className="footer-right">
            <button type="submit" className="primary" disabled={busy !== null}>
              {busy === "save" ? t("connForm.connecting") : t("common.ok")}
            </button>
            <button type="button" className="secondary-button" onClick={onClose} disabled={busy !== null}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
