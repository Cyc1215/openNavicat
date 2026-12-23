import { useEffect, useState, type FormEvent } from "react";
import { api, toDbError } from "../api";
import { newProfileId, toConnectParams } from "../connections";
import type { ConnectionProfile, DbError, SslMode } from "../types";

interface Props {
  initial: ConnectionProfile | null;
  onClose: () => void;
  onSubmit: (profile: ConnectionProfile) => Promise<void>;
}

export default function ConnectionForm({ initial, onClose, onSubmit }: Props) {
  const [tab, setTab] = useState<"general" | "ssl">("general");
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
      setError({ message: "请填写主机", code: null });
      setTab("general");
      return null;
    }
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      setError({ message: "端口必须是 1 到 65535 之间的整数", code: null });
      setTab("general");
      return null;
    }
    if (!user.trim()) {
      setError({ message: "请填写用户名", code: null });
      setTab("general");
      return null;
    }
    return {
      id: initial?.id ?? newProfileId(),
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
          <span>{initial ? "编辑连接 (MySQL)" : "新建连接 (MySQL)"}</span>
          <button type="button" className="modal-x" onClick={onClose} disabled={busy !== null} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="modal-tabs">
          <button type="button" className={tab === "general" ? "active" : ""} onClick={() => setTab("general")}>
            常规
          </button>
          <button type="button" className={tab === "ssl" ? "active" : ""} onClick={() => setTab("ssl")}>
            SSL
          </button>
        </div>

        <div className="modal-body">
          {tab === "general" ? (
            <>
              <div className="conn-illustration" aria-hidden="true">
                <span className="navicat-mark">N</span>
                <span className="conn-line" />
                <span className="db-cylinder" />
              </div>
              <div className="form-grid">
                <label htmlFor="conn-name">连接名:</label>
                <input
                  id="conn-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={host || "默认使用主机名"}
                  autoFocus
                />
                <label htmlFor="conn-host">主机:</label>
                <input id="conn-host" value={host} onChange={(e) => setHost(e.target.value)} />
                <label htmlFor="conn-port">端口:</label>
                <input id="conn-port" className="port-input" value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
                <label htmlFor="conn-user">用户名:</label>
                <input id="conn-user" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
                <label htmlFor="conn-password">密码:</label>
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
                    保存密码
                  </label>
                </div>
                <label htmlFor="conn-database">
                  数据库 <span className="optional">(可选)</span>:
                </label>
                <input
                  id="conn-database"
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder="留空则显示所有有权限的数据库"
                />
              </div>
            </>
          ) : (
            <div className="ssl-panel">
              <label htmlFor="conn-ssl">SSL 模式</label>
              <select id="conn-ssl" value={sslMode} onChange={(e) => setSslMode(e.target.value as SslMode)}>
                <option value="preferred">优先使用 SSL（服务器支持时启用）</option>
                <option value="disabled">禁用 SSL</option>
                <option value="required">必须使用 SSL</option>
              </select>
              <p>本地开发环境通常选择“优先使用 SSL”或“禁用 SSL”。</p>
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
            {busy === "test" ? "测试中…" : "测试连接"}
          </button>
          <div className="footer-right">
            <button type="submit" className="primary" disabled={busy !== null}>
              {busy === "save" ? "连接中…" : "确定"}
            </button>
            <button type="button" className="secondary-button" onClick={onClose} disabled={busy !== null}>
              取消
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
