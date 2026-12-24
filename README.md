# openNavicat

[English](README.en.md)

一个使用 Tauri 2、Rust 和 React 构建的轻量级 MySQL / MariaDB 桌面客户端，界面与交互参考 Navicat。

## 功能特性

- **连接管理**：新建、编辑、删除和测试 MySQL / MariaDB 连接；支持 SSL 模式、可选保存密码、本地持久化，以及同时连接多个实例
- **对象浏览**：按“连接 → 数据库 → 表”展开侧边栏，支持关键字过滤、视图/表信息展示、右键菜单和刷新；双击打开数据库或表
- **表数据与结构**：分页浏览表数据，支持按字段条件筛选（多条件 AND/OR）；查看字段、索引和服务器/连接信息；多标签页工作区支持标签收缩与溢出滚动
- **SQL 编辑器**：基于 CodeMirror 的 SQL 语法高亮、格式化、库表字段自动补全；支持选择连接和数据库执行查询或批量语句、查看多条结果与执行历史，查询返回全部结果行
- **SQL 导入导出**：导出单表或整个数据库的结构、数据或结构+数据到 `.sql` 文件，支持可选 `DROP TABLE IF EXISTS`、进度显示和中止；导入并执行本地 SQL 脚本
- **结构同步**：在独立窗口中比较源库与目标库的表结构差异，按表选择并执行同步；包含 `DROP TABLE` 等高风险操作前会要求确认
- **外观设置**：支持深色/亮色主题和多档全局字号，设置自动保存在本地

## 技术栈

- 桌面框架：Tauri 2（Windows 使用系统 WebView2）
- 前端：React 19、TypeScript、Vite、CodeMirror 6、sql-formatter
- 后端：Rust、sqlx 0.9、Tokio

## 环境要求

- Node.js 与 pnpm
- Rust 工具链（稳定版，支持 Rust 2024 edition）
- Windows：Microsoft C++ 生成工具与 WebView2 Runtime（Windows 10/11 通常已内置 WebView2）

## 开发与打包

```bash
pnpm install
pnpm tauri dev
```

构建前端类型检查与静态资源：

```bash
pnpm build
```

打包桌面安装包：

```bash
pnpm tauri build
```

Windows 打包如遇 GitHub 下载 WiX 工具超时，可设置镜像并指定 NSIS 目标：

```powershell
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://gh-proxy.com/"
pnpm tauri build --bundles nsis
```

## 项目结构

- `src/`：React 前端界面、API 封装与类型定义
  - `App.tsx`：主窗口布局、连接状态与工具入口
  - `components/`：侧边栏、SQL 编辑器、结果表格、导入导出和结构同步等组件
  - `sync-main.tsx` / `StructureSyncWindow.tsx`：独立结构同步窗口入口
- `src-tauri/src/lib.rs`：Tauri 命令注册与窗口管理
- `src-tauri/src/db/`：MySQL 连接池、元数据与查询执行、SQL 导入导出（`transfer.rs`）、结构对比同步（`sync.rs`）及结果值转换（`value.rs`）
- `src-tauri/tests/mysql_live.rs`：真实 MySQL 往返测试（默认跳过）

## 运行真实数据库测试

设置测试连接串后执行（请使用测试库，测试可能写入或修改其中的数据）：

```bash
OPEN_NAVICAT_TEST_MYSQL_URL=mysql://root:password@127.0.0.1:3306 cargo test --manifest-path src-tauri/Cargo.toml --test mysql_live
```

Windows PowerShell：

```powershell
$env:OPEN_NAVICAT_TEST_MYSQL_URL = "mysql://root:password@127.0.0.1:3306"
cargo test --manifest-path src-tauri/Cargo.toml --test mysql_live
```

## 数据与密码说明

连接配置、界面设置保存在 WebView 的 `localStorage` 中；勾选“保存密码”时密码也会保存在本地配置中。请勿在共享或不可信的电脑上启用密码保存。
