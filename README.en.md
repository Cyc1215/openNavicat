# openNavicat

[中文](README.md)

A lightweight MySQL / MariaDB desktop client built with Tauri 2, Rust, and React, with a UI and workflow inspired by Navicat.

## Features

- **Connection management**: Create, edit, delete, and test MySQL / MariaDB connections; configure SSL mode, optionally save passwords, persist profiles locally, and connect to multiple instances at the same time
- **Object browser**: Browse connections → databases → tables in the sidebar with keyword filtering, object metadata, context menus, and refresh actions; double-click to open a database or table
- **Table data & structure**: Browse table rows with pagination; inspect columns, indexes, and connection/server details; work in a multi-tab workspace with shrinking tabs and overflow scrolling
- **SQL editor**: CodeMirror-based SQL syntax highlighting, formatting, and schema/table/column completion; choose the target connection and database to run queries or batches, inspect multiple results and execution history, with up to 1,000 rows returned per query
- **SQL export & import**: Export a single table or a whole database (structure, data, or both) to `.sql` files with optional `DROP TABLE IF EXISTS`, progress reporting, and cancellation; import and execute local SQL scripts
- **Schema sync**: Compare source and target databases in a separate window, review table-level differences, select tables, and apply changes; destructive operations such as `DROP TABLE` require confirmation
- **Appearance settings**: Switch between dark and light themes and choose from multiple global font sizes; settings persist locally

## Tech Stack

- Desktop shell: Tauri 2 (system WebView2 on Windows)
- Frontend: React 19, TypeScript, Vite, CodeMirror 6, sql-formatter
- Backend: Rust, sqlx 0.9, Tokio

## Prerequisites

- Node.js and pnpm
- Rust toolchain (stable, supporting the Rust 2024 edition)
- Windows: Microsoft C++ Build Tools and the WebView2 Runtime (WebView2 is usually preinstalled on Windows 10/11)

## Development & Build

```bash
pnpm install
pnpm tauri dev
```

Run TypeScript checks and build frontend assets:

```bash
pnpm build
```

Build desktop bundles:

```bash
pnpm tauri build
```

On Windows, if downloading WiX from GitHub times out, use a mirror and target NSIS:

```powershell
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://gh-proxy.com/"
pnpm tauri build --bundles nsis
```

## Project Structure

- `src/`: React UI, API bridge, and shared types
  - `App.tsx`: Main window layout, connection state, and tool entry points
  - `components/`: Sidebar, SQL editor, result grid, SQL transfer, schema sync, and other components
  - `sync-main.tsx` / `StructureSyncWindow.tsx`: Entry point for the separate schema sync window
- `src-tauri/src/lib.rs`: Tauri command handlers and window management
- `src-tauri/src/db/`: MySQL pools, metadata and query execution, SQL import/export (`transfer.rs`), schema comparison/sync (`sync.rs`), and cell value conversion (`value.rs`)
- `src-tauri/tests/mysql_live.rs`: Live MySQL round-trip tests (ignored by default)

## Running Live Database Tests

Provide a test database URL before running the tests (use a disposable database, as tests may write or modify data):

```bash
OPEN_NAVICAT_TEST_MYSQL_URL=mysql://root:password@127.0.0.1:3306 cargo test --manifest-path src-tauri/Cargo.toml --test mysql_live
```

Windows PowerShell:

```powershell
$env:OPEN_NAVICAT_TEST_MYSQL_URL = "mysql://root:password@127.0.0.1:3306"
cargo test --manifest-path src-tauri/Cargo.toml --test mysql_live
```

## Data & Password Storage

Connection profiles and UI settings are stored in the WebView's `localStorage`. When password saving is enabled, passwords are stored locally alongside the profile. Avoid enabling saved passwords on shared or untrusted machines.
