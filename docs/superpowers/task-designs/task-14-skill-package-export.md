# Task 14：技能包导出详细设计

## 当前实现状态

已完成可测试切片。Rust host 负责从受管 session 中定位技能包、校验路径边界、生成受管导出归档，并过滤常见敏感/临时文件；UI 已有真实导出入口、确认面板、状态反馈和“打开导出目录”动作，因此本切片未改 UI。

当前导出命令：

- `export_skill_package(sessionId, packageName)`：写出受管 `tar.gz` 归档并返回路径。
- `open_export_archive_directory(sessionId, packageName)`：只根据 session/package 重新解析受管归档位置，不接受前端传入任意路径。

归档格式：

- 文件名：`<sessionId>-<packageName>.tar.gz`。
- 位置：Tauri app data 的 `exports/` 目录。
- 内容：
  - `<packageName>/...`：技能包文件。
  - `_mimic-export/manifest.json`：导出元数据。
  - `_mimic-export/generation-report.json`：如果存在，包含生成报告。
  - `_mimic-export/verification.json`：如果存在，包含验证报告。

## 设计目标

技能包导出是“安装”之外的迁移路径：用户可以把生成后的技能包和必要审计信息带到另一台机器、另一个 Codex/Claude Code 环境，或交给人审阅。导出必须是可迁移产物，同时不能让 UI 借导出命令写入任意文件位置。

## 边界与职责

Rust host：

- 只接受 `sessionId` 和 `packageName`。
- 使用 `managed_skill_dir_from_session` 在受管 `sessions/<sessionId>/generated/<packageName>` 或 `sessions/<sessionId>/skill-package/<packageName>` 中定位包。
- 使用 `managed_export_archive_path` 生成受管归档路径。
- 拒绝不安全 session/package 名称、session 逃逸、symlink session、symlink package entry、非普通文件 entry。
- 创建 `tar.gz`，按稳定顺序写入文件，便于测试和可重复检查。
- 过滤不应迁移的本地噪声和敏感/临时文件。

TS/UI：

- 展示确认文案，提醒用户检查敏感 URL、剪贴板内容、文件路径或凭据引用。
- 调用 `export_skill_package`，只传 `sessionId` 和 `packageName`。
- 展示成功/失败状态。
- 调用 `open_export_archive_directory` 时仍只传 `sessionId` 和 `packageName`，不把 archive path 当作可执行文件系统输入传回 Rust。

## 安全规则

路径安全：

- `sessionId` 使用安全名称校验，禁止 `/`、`\`、`.`、`..` 等逃逸。
- `packageName` 使用技能包名称校验，只允许小写字母、数字和内部连字符。
- 受管 roots 和导出 root 都会 canonicalize，并用 child-path 校验保证目标在 root 内。
- 已存在 symlink 会被拒绝，归档读取文件时使用 no-follow 打开并做同文件校验。

导出过滤：

- 忽略 `.DS_Store`、`__MACOSX`。
- 忽略 `.git`、`node_modules`、`target`、`.cache`。
- 忽略 `.env`、`.env.local`、`.env.development`、`.env.production`。
- 忽略 `tmp`、`temp`、`.tmp` 目录，以及 `*.tmp`、`*.temp`、`*~` 文件。

这些过滤规则是防线，不替代验证报告或用户确认。技能包正文仍可能包含用户写入的敏感文本，因此 UI 的确认提示保留。

## 数据流

```mermaid
sequenceDiagram
  participant UI
  participant Commands as Tauri commands
  participant Package as skill_package.rs
  participant FS as Managed app data

  UI->>Commands: export_skill_package(sessionId, packageName)
  Commands->>Package: export_skill_package(sessionsRoot, exportsRoot, sessionId, packageName)
  Package->>FS: locate managed skill directory
  Package->>FS: create exports root
  Package->>FS: write <sessionId>-<packageName>.tar.gz
  Package-->>Commands: archive path
  Commands-->>UI: archive path for display only
```

## 测试覆盖

Rust integration tests in `apps/desktop-host/tests/task04.rs` cover:

- successful `tar.gz` export from a generated managed skill package;
- export includes migration metadata plus generation and verification reports;
- unsafe session/package names cannot escape managed roots;
- symlink entries are rejected and no partial archive remains;
- sensitive and temporary files are excluded from the archive;
- managed export path generation uses only safe session/package names.

UI unit tests already cover:

- export confirmation;
- `export_skill_package` invocation with session/package only;
- success feedback;
- opening export directory without passing arbitrary path/directory from UI.

## Remaining Risk

The exporter filters common secret/temp filenames, but it does not scan file contents for credentials. That remains a verification/user-review responsibility. If future tasks add content redaction, it should run before export and write an explicit report into `_mimic-export/`.
