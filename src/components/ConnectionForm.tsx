import { useState, type FormEvent } from "react";
import { toDbError } from "../api";
import type { ConnectParams, DbError, SslMode } from "../types";

interface Props {
  onConnected: (params: ConnectParams) => Promise<void>;
}

export default function ConnectionForm({ onConnected }: Props) {
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("3306");
  const [user, setUser] = useState("root");
  const [password, setPassword] = useState("");
  const [database, setDatabase] = useState("");
  const [sslMode, setSslMode] = useState<SslMode>("preferred");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<DbError | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const portNumber = Number(port);
    if (!host.trim()) return setError({ message: "请填写主机", code: null });
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return setError({ message: "端口必须是 1 到 65535 之间的整数", code: null });
    }

    setConnecting(true);
    setError(null);
    try {
      await onConnected({
        host,
        port: portNumber,
        user,
        password,
        database: database.trim() || null,
        sslMode,
      });
    } catch (reason) {
      setError(toDbError(reason));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="connect-backdrop">
      <form className="connect-card" onSubmit={handleSubmit}>
        <h1>openNavicat</h1>
        <p className="connect-hint">连接到 MySQL / MariaDB</p>

        <label>
          主机
          <input value={host} onChange={(e) => setHost(e.target.value)} autoFocus />
        </label>
        <label>
          端口
          <input
            value={port}
            onChange={(e) => setPort(e.target.value)}
            inputMode="numeric"
            className="port"
          />
        </label>
        <label>
          用户名
          <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
        </label>
        <label>
          密码
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label>
          <span>
            数据库 <span className="optional">（可选）</span>
          </span>
          <input
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder="留空则连接后选择"
          />
        </label>
        <label>
          SSL
          <select value={sslMode} onChange={(e) => setSslMode(e.target.value as SslMode)}>
            <option value="preferred">服务器支持时启用（默认）</option>
            <option value="disabled">禁用</option>
            <option value="required">必须启用</option>
          </select>
        </label>

        {error && (
          <div className="error-box">
            连接失败
            {error.code && <span className="error-code">[{error.code}]</span>}: {error.message}
          </div>
        )}

        <button type="submit" className="primary" disabled={connecting}>
          {connecting ? "连接中…" : "连接"}
        </button>
      </form>
    </div>
  );
}
