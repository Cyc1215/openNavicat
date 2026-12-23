# openNavicat

用 Rust + React 重写的数据库客户端骨架，目前支持 MySQL / MariaDB。

- 外壳：Tauri 2（Windows 上用系统自带的 WebView2 显示界面）
- 界面：React 19 + TypeScript + Vite
- 后端：Rust + sqlx 0.9

## 运行

需要 Rust、Node.js 和 pnpm。

```
pnpm install
pnpm tauri dev
```

打包：`pnpm tauri build`。

## 结构

- `src/`：界面。`api.ts` 封装对 Rust 命令的调用，`types.ts` 与 Rust 的结构体一一对应。
- `src-tauri/src/db/`：连接、元数据和语句执行（`mod.rs`），查询结果到 JSON 的转换（`value.rs`）。
- `src-tauri/tests/mysql_live.rs`：连真实数据库的往返测试，默认跳过，设置下面的环境变量后才会跑：

```
OPEN_NAVICAT_TEST_MYSQL_URL=mysql://root:密码@127.0.0.1:3306 cargo test --manifest-path src-tauri/Cargo.toml --test mysql_live
```

## 目前能做的

- 多连接管理：保存/编辑/删除连接配置（支持保存密码勾选与本地持久化）、测试连接、同时连接多个 MySQL / MariaDB 实例
- 左侧连接树按“连接 → 数据库 → 表”展开，支持多连接并行浏览与过滤
- 分页查看表数据，查看表结构
- 执行单条 SQL，最多返回 1000 行
