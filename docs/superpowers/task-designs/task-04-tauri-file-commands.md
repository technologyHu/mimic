# Task 04：Tauri 本机命令、技能包文件操作和会话产物存储详细设计

## 目标

建立 Tauri Rust 侧文件系统能力，把前端生成的结构化技能包写入本地目录。该任务是从“内存中的技能包对象”走向“用户可以打开和手动安装的真实目录”的关键。

## 范围

包含：

- `apps/desktop-host` Rust crate。
- Tauri 应用配置。
- `save_skill_package` 命令。
- Python core 命令边界，用于后续启动 `analyze-video`、`plan-capabilities` 和 `generate-skill`；本任务只要求 fake Python CLI 测试。
- `write_skill_package` 文件写入函数。
- Rust 文件系统测试。
- 会话产物目录管理。
- 本机采集命令接口定义。

不包含：

- 打开 Finder。
- Codex / Claude Code 安装。
- 删除会话。
- 压缩包导出。
- 录屏实现细节可分任务完成，但接口必须在本任务设计中定义。

## 前置依赖和输出产物

前置依赖：

- Task 01 已建立前端工程。
- Task 02 已定义 `SkillPackage`、`SessionArtifacts`、`VideoSource` 等跨语言数据结构。

输出产物：

- `apps/desktop-host/` 工程骨架、Tauri 配置和命令注册。
- 会话产物目录创建、视频导入、技能包写入和路径安全校验。
- 本机命令接口草案：录制、停止、导入视频、读取/写入产物、保存技能包。
- Python core 进程调用边界，包括命令路径、参数、退出码、stdout/stderr 和报告文件读取；真实 Python CLI 由 Task 07/09/10 分阶段实现。
- Rust 临时目录测试，覆盖路径逃逸、重复写入和缺失目录。

交接给后续任务：

- Task 05 调用 `import_video`、`start_recording_session`、`stop_recording_session` 等命令。
- Task 07 从会话目录读取 `source-video.mov`、`context-events.jsonl`、关键帧和 OCR 产物。
- Task 07/09/10 复用 Python 进程边界，并在真实 Python CLI 成功后读取对应 artifacts/report。
- Task 13 扩展安装和删除命令。

## 技术和编程语言选型

- **Tauri 2**：作为桌面应用外壳。理由是能保留 Web UI 开发效率，同时通过 Rust 安全访问本机文件系统和 macOS 能力。
- **Rust**：本机命令、文件写入和后续权限能力使用 Rust。理由是类型安全、错误处理清晰、适合桌面系统边界。
- **serde**：用于前端到 Rust 命令的数据序列化。
- **tempfile**：用于 Rust 测试中创建临时目录，避免污染用户文件系统。

## 模块边界

- `apps/desktop-host/src/skill_package.rs` 负责纯文件系统逻辑，可脱离 Tauri 测试。
- `apps/desktop-host/src/agent_orchestrator.rs` 负责启动 Python CLI、限制参数、读取 `generation-report.json` 并转换错误；本任务测试使用 fake CLI。
- `apps/desktop-host/src/commands.rs` 负责 Tauri 命令适配，把字符串路径和序列化对象转给核心函数。
- `apps/desktop-host/src/main.rs` 只注册命令和插件。

## 本机模块架构图

```mermaid
flowchart TB
  Commands["commands.rs"]
  Skill["skill_package.rs"]
  Agent["agent_orchestrator.rs"]
  Screen["macos/screen_capture.rs"]
  AX["macos/accessibility.rs"]
  Browser["macos/browser_url.rs"]
  Files["macos/file_events.rs"]
  Clipboard["macos/clipboard.rs"]
  Store["sessions/<session-id>/"]
  Python["fake/real Python CLI"]

  Commands --> Skill --> Store
  Commands --> Agent --> Python
  Commands --> Screen --> Store
  Commands --> AX --> Store
  Commands --> Browser --> Store
  Commands --> Files --> Store
  Commands --> Clipboard --> Store
```

## 数据契约

Rust 侧 `SkillPackage` 与 TypeScript `SkillPackage` 保持结构兼容：

- `name: String`
- `files: Vec<SkillFile>`
- `SkillFile.path: String`
- `SkillFile.content: String`

写入规则：

- 以 `base_dir/package.name` 作为根目录。
- 对每个文件自动创建父目录。
- 文件路径应来自包内相对路径。

## 测试策略

- Rust 集成测试创建临时目录。
- 写入包含 `SKILL.md` 和嵌套引用文件的包。
- 断言目标文件存在。

## 详细实施设计

### Rust crate 结构

`apps/desktop-host` 拆成 library 和 binary：

- `lib.rs` 暴露可测试模块。
- `main.rs` 只启动 Tauri。

这样文件系统逻辑可以通过 `cargo test` 独立测试，不需要启动桌面窗口。

### macOS 本机模块接口

本任务需要建立模块边界，真实实现可分批补齐：

```rust
pub mod macos {
    pub mod screen_capture;
    pub mod accessibility;
    pub mod browser_url;
    pub mod file_events;
    pub mod clipboard;
}
```

命令接口：

```rust
#[tauri::command]
pub async fn list_capture_targets() -> Result<Vec<CaptureTarget>, String>;

#[tauri::command]
pub async fn start_recording(input: StartRecordingInput) -> Result<StartRecordingResult, String>;

#[tauri::command]
pub async fn stop_recording(session_id: String) -> Result<StopRecordingResult, String>;

#[tauri::command]
pub async fn check_permissions() -> Result<PermissionReport, String>;

#[tauri::command]
pub async fn generate_skill(input: GenerateSkillInput) -> Result<GenerateSkillResult, String>;
```

Python 编排层调用接口：

```rust
pub struct GenerateSkillInput {
    pub session_dir: String,
    pub output_dir: String,
    pub report_path: String,
}

pub struct GenerateSkillResult {
    pub skill_package_dir: String,
    pub report_path: String,
    pub files: Vec<SkillFileSummary>,
}
```

Python core 命令不接收任意 shell 字符串；Rust 侧只拼装固定命令和固定参数，避免命令注入。Task 04 只验证进程边界，真实 `python -m mimic_core analyze-video`、`plan-capabilities` 和 `generate-skill` 在 Task 07/09/10 接入。

### 文件写入流程

`write_skill_package(base_dir, package)`：

1. 计算根目录：`base_dir / package.name`。
2. 创建根目录。
3. 遍历 `package.files`。
4. 为每个文件创建父目录。
5. 写入内容。
6. 返回根目录路径。

### Tauri 命令边界

`save_skill_package`：

- 接收字符串路径和序列化技能包。
- 调用纯 Rust 文件函数。
- 成功返回字符串路径。
- 失败返回字符串错误。

命令层不处理 UI 文案，UI 根据错误字符串展示用户消息。

`generate_skill`：

- 接收会话目录、输出目录和报告路径。
- 使用参数数组启动 Python CLI，不经过 shell。
- 成功时读取 `generation-report.json` 并返回技能包摘要；Task 04 使用 fake 报告验证读取逻辑。
- 失败时返回 Python stderr 和报告中的用户可读错误。
- 不负责决定是否允许安装；安装确认仍由 Task 12 和 Task 13 处理。

### 路径安全要求

实施时应增加路径净化：

- 拒绝绝对路径文件。
- 拒绝包含 `..` 的文件路径。
- 拒绝空路径。

如果首版代码计划未写该校验，执行时应优先补测试再实现。

### Python 进程安全要求

- 调用 Python 时必须使用固定可执行路径策略和参数数组，不通过 shell 拼接命令。
- `session_dir`、`output_dir` 和 `report_path` 必须落在 Mimic 会话目录或允许的临时目录下。
- Python CLI 失败时读取 stderr 和 `generation-report.json`，优先向用户展示报告中的用户可读错误。
- 不允许前端传入任意 Python 代码、模块名或 shell 参数。

### Tauri 配置

`tauri.conf.json`：

- 产品名：Mimic。
- 窗口尺寸：桌面工具宽屏。
- devUrl 指向 Vite。
- frontendDist 指向构建产物。

### 后续扩展

- 打开目录命令。
- 导出 zip。
- ScreenCaptureKit 录屏实现。
- Accessibility API 事件采集。
- 浏览器 URL 采集桥接。
- FSEvents 和剪贴板采集。
- Python runtime 检测和依赖打包策略。

## 风险和约束

- 必须防止未来接受 `../` 这类路径穿越；首版计划中未实现路径净化，实施时应优先补充校验。
- Tauri 配置和 Rust 依赖可能需要网络下载。
- Python 运行环境和依赖版本需要在安装包中固定或在启动时检测。
- 前端调用 Tauri 命令的 UI 接入不在本任务完成，可在后续任务补齐。
- Task 04 不验证真实 Agent 生成质量，只验证 Rust 到 Python 进程边界。

## 完成标准

- `cd apps/desktop-host && cargo test` 通过。
- Rust 能把技能包写入临时目录。
- Tauri 命令 `save_skill_package` 已注册。
- Tauri 命令 `generate_skill` 已定义，并可通过 fake Python CLI 测试进程调用边界、退出码处理和报告读取。
