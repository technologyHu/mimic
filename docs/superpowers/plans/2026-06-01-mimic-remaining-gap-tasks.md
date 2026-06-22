# Mimic 剩余验收与增强计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` when implementing these tasks. 每个任务开始前先阅读 `specs/001-desktop-skill-generator/spec.md`、`docs/superpowers/plans/2026-05-29-mimic-desktop-skill-generator.md` 和相关 task design。步骤按任务编号执行，除非任务说明允许并行。

**目标：** 在 Task 01-24 已有可测试首版、Task 25 已具备验收准备的基础上，追踪 Mimic 从“真实 MVP 骨架”到“可签收 macOS 桌面技能生成器”的剩余人工验收、真实服务配置和增强项。

**Architecture:** 现有实现已经建立 React/Tauri/Python 的领域模型、UI、文件边界、Python Agent 编排边界、技能预览、真实 dry-run/fixture 验证、安装、导出、删除和历史回放。后续重点是实机验收和增强：React/TypeScript 负责 UI、用户确认、状态展示；Rust 负责 macOS 录屏、导入文件、权限、安全路径、allowlist 安装执行、沙盒验证和 Python 进程托管；Python core 负责视频分析 Agent、模型理解、能力发现/能力计划和技能生成，并基于 `openjiuwen` agent-core 完成大模型与 Agent 调用。

**Tech Stack:** Tauri 2、React、TypeScript、Vitest、Rust、tokio、serde、Python 3.11+、pydantic、pytest、`openjiuwen` agent-core develop 分支、macOS ScreenCaptureKit、Accessibility API、FSEvents、系统剪贴板 API、浏览器 URL 采集适配、ffmpeg/OCR adapter、多模态/视频理解模型、`DeepAgent` with Anthropic `skill-creator`。

---

## 当前实现判断

Task 01-24 已经覆盖真实 MVP 主干：工程脚手架、核心数据模型、会话 reducer、Tauri 命令、录制/上传 UI、真实录屏 runner、权限中心、模型配置 UI、上下文采集首版、Python host、video-analysis Agent 工具层、任务模型、能力计划、用户确认后的 allowlist 安装/adapter 生成、DeepAgent + `skill-creator` 技能生成、技能包预览、真实 dry-run/fixture 验证、确认流、导出、安装到 Codex/Claude Code、会话删除和多会话历史。

当前剩余工作主要是验收和增强，而不是从零实现：

- **真实 macOS 验收**：需要在具备 Screen Recording、Accessibility、样例视频、模型 key、Agent runtime 和安装目标的机器上执行完整 `.app` 或 dev app 流程，并把结果写入 QA 文档。
- **录屏增强**：display 录制和上传导入已有，窗口级 target、跨 macOS 版本差异、失败降级文案和长录制稳定性仍需扩展。
- **权限/采集增强**：Screen Recording / Accessibility 状态查询已接入；浏览器 URL、文件事件、剪贴板、终端历史和前台窗口采集是受限首版，仍需更多浏览器、目录授权、事件生命周期和隐私提示覆盖。
- **模型/Agent 真实服务**：Python core 已有 openjiuwen DeepAgent 契约和 deterministic fallback；真实 provider、API key、视频上传许可和长视频裁剪策略仍需实测和配置体验打磨。
- **能力获取执行**：能力计划、acquire preview、Rust allowlist 安装和 adapter 写入已落地；仍需更多 package manager allowlist、校验/回滚策略、失败恢复和 UI 记录入口。
- **技能生成产品化**：`--runtime deepagent` 和 `skill-creator` 定位已落地；仍需真实 skill roots 配置、模型配置 UI、日志可观测性和失败重试体验。
- **沙盒验证**：结构预检、fixture-only 和允许 dry-run 脚本已落地；仍需在不同 macOS 版本确认 `sandbox-exec`/网络隔离可用性，并补充更丰富验证策略。
- **导出/历史**：导出归档、多会话历史、重新验证/重新生成入口已落地；仍需真实历史数据迁移、归档内容审计和用户可读错误增强。

## 缺口到规格映射

| 缺口 | 关联规格 |
|---|---|
| 真实录屏和录制目标选择 | FR-001、FR-003、SC-001（Task 16 基本完成，剩余实机验收/增强） |
| 真实视频上传导入 | FR-003A、FR-027（Task 16 基本完成，剩余回归验收） |
| 真实权限状态和授权说明 | FR-004、FR-005、FR-006、FR-023、SC-005（首版已落地，剩余采集器增强） |
| 真实上下文采集 | FR-007、FR-008、FR-026、FR-028（首版已落地，剩余生命周期/覆盖面增强） |
| 多模态/视频理解模型调用 | FR-009、FR-025、FR-026、SC-002、SC-009（契约/fallback 已落地，剩余真实 provider 验收） |
| 能力发现、网络/生成路径和外部工具安装授权执行 | FR-006、FR-011、FR-012、FR-013、FR-029、FR-030、FR-033（首版已落地，剩余 allowlist/回滚增强） |
| DeepAgent 产品化 | FR-031、FR-035、SC-012（首版已落地，剩余真实 runtime 配置和日志体验） |
| 真实沙盒验证 | FR-018、FR-034、SC-007（首版已落地，剩余跨版本沙盒验收） |
| 技能包导出 | FR-019、SC-004（已落地，剩余归档内容审计） |
| 多会话历史和重新生成 | FR-022、FR-024、SC-008、SC-011（已落地，剩余真实历史数据回放验收） |

## 新任务顺序

```mermaid
flowchart LR
  T14["Task 14<br/>技能包导出"]
  T15["Task 15<br/>历史持久化和重新生成"]
  T16["Task 16<br/>真实录屏和上传导入<br/>基本完成/验收"]
  T17["Task 17<br/>真实权限中心"]
  T18["Task 18<br/>上下文采集器"]
  T19["Task 19<br/>Python core host 边界"]
  T20["Task 20<br/>video-analysis Agent 工具层"]
  T21["Task 21<br/>video-analysis Agent 理解/工作流"]
  T22["Task 22<br/>能力发现/获取/生成"]
  T23["Task 23<br/>DeepAgent 产品化"]
  T24["Task 24<br/>真实沙盒验证"]
  T25["Task 25<br/>端到端验收和打包"]

  T14 --> T15 --> T16 --> T17 --> T18 --> T19 --> T20 --> T21 --> T22 --> T23 --> T24 --> T25
```

## Task 14：技能包导出（完成首版）

**目标：** 实现 FR-019，生成可迁移的技能包归档。

**主要文件：**

- Modify: `apps/desktop-host/src/skill_package.rs`
- Modify: `apps/desktop-host/src/commands.rs`
- Modify: `apps/desktop-ui/src/App.tsx`
- Test: `apps/desktop-host/tests/task04.rs`
- Test: `tests/ut/app.test.tsx`

**实现要点：**

- 新增 `export_skill_package` command，输入 `session_id` 和 `package_name`。
- 只允许导出受管 session 下的技能目录。
- 生成 `.tar.gz` 到受管 exports 目录。
- 导出前确认敏感内容风险，导出后返回归档路径并允许打开所在目录。

**已实现能力：**

- Rust host 已支持受管技能包导出归档、路径边界校验、symlink 拒绝、临时/敏感文件过滤和 `_mimic-export/manifest.json`。
- 归档可包含生成报告和验证报告副本，便于离线审计。
- UI 已有真实导出入口、确认面板和状态反馈。

**剩余增强：**

- 使用真实技能包样例审计归档内容，确认不会包含不应分发的本地缓存或临时运行产物。

## Task 15：多会话历史持久化、重新验证和重新生成（完成首版）

**目标：** 让运行历史成为真实会话库，而不是当前 session 的展示。

**主要文件：**

- Create: `apps/desktop-ui/src/core/historyStore.ts`
- Modify: `apps/desktop-host/src/commands.rs`
- Modify: `apps/desktop-ui/src/components/RunHistory.tsx`
- Modify: `apps/desktop-ui/src/App.tsx`
- Test: `tests/ut/sessionStore.test.ts`
- Test: `tests/ut/app.test.tsx`

**实现要点：**

- 启动时扫描受管 `sessions/`，读取 `session.json` 和产物索引。
- 历史列表展示多条 session 的状态、目标、来源、主要产物。
- 打开历史 session 时加载 trace、task model、capability plan、skill package、verification 和 generation report。
- 支持基于历史 session 重新验证和重新生成。
- 删除后历史不再可见，产物目录不可从应用入口访问。

**已实现能力：**

- 启动/刷新时可扫描受管 `sessions/`，读取 `session.json` 和产物索引。
- 历史列表支持多条 session、artifact 标签、加载历史产物、重新验证、重新生成和删除后清理。
- 历史加载对缺失或损坏的可选 artifact 有容错，避免单个报告损坏阻断会话回放。

**剩余增强：**

- 用真实长时间使用产生的历史目录验证分页、排序、损坏会话跳过和删除后的不可达性。

## Task 16：真实 macOS 录屏和视频上传导入（基本完成，待实机验收）

**目标：** 确保真实录屏和真实上传导入都进入受管 session，并以统一 `videoSource` 契约交给后续分析流水线。

**主要文件：**

- Modify: `apps/desktop-host/src/macos/screen_capture.rs`
- Modify: `apps/desktop-host/src/commands.rs`
- Modify: `apps/desktop-ui/src/App.tsx`
- Modify: `apps/desktop-ui/src/components/RecordingWorkspace.tsx`
- Test: `apps/desktop-host/tests/task04.rs`
- Test: `tests/ut/app.test.tsx`

**已实现能力：**

- `list_capture_targets` 返回 display 目标，并在无法枚举真实目标时提供 fallback。
- `start_recording_session` 在受管 session 目录下启动 macOS `/usr/sbin/screencapture` runner，记录 session id、target、开始时间和 `recording-session.json`。
- `stop_recording_session` 停止录制，检查非空视频，并写入 `videoSource.kind = "recording"`。
- 上传视频 UI 调用 Tauri `import_video`，把真实文件复制到受管 session 目录。
- 上传导入写入 `videoSource.kind = "upload"`、原始路径、导入路径和 `artifacts.videoPath`。
- Rust/TS 测试覆盖录屏生命周期、上传导入、安全路径和 UI command 接线。

**待验收/补强项：**

- 在真实 macOS 环境记录一次 Screen Recording 授权后的完整录屏冒烟结果。
- 窗口级 target 继续作为增强项；MVP 以 display target 和 fallback 为主。
- 与 Task 17 权限中心联动，保证权限缺失时提示清晰但不让 preflight 误阻止用户尝试。
- 回归上传导入后直接进入 `analyze_video` 的端到端流程。

**完成标准：**

- 用户不用 mock path 即可完成录屏或上传。
- 不支持的系统能力返回中文错误和降级说明。
- 上传不支持格式时展示明确错误。

## Task 17：真实 macOS 权限中心（完成首版）

**目标：** 让权限中心显示真实系统权限状态，并把权限状态同步到采集器授权状态。

**主要文件：**

- Modify: `apps/desktop-host/src/macos/accessibility.rs`
- Modify: `apps/desktop-ui/src/native/permissions.ts`
- Modify: `apps/desktop-ui/src/components/PermissionCenter.tsx`
- Test: `tests/ut/nativePermissions.test.ts`
- Test: `apps/desktop-host/tests/task04.rs`

**实现要点：**

- 接入 Screen Recording、Accessibility 的真实授权状态查询。
- 为浏览器 URL、文件事件、剪贴板、终端历史提供可解释的支持状态：`granted`、`denied`、`restricted`、`unknown`。
- 每项权限展示访问范围、用途、数据是否可能离开本机、拒绝后的降级路径。
- 权限缺失不应崩溃分析流程，应进入降级路径并写入 session 授权摘要。

**已实现能力：**

- Rust 侧接入 `CGPreflightScreenCaptureAccess()` 和 `AXIsProcessTrusted()`，返回 Screen Recording 与 Accessibility 真实授权状态。
- 浏览器 URL、文件事件、剪贴板和终端历史返回结构化受限状态、用途、数据流向和降级路径。
- 前端权限中心可展示系统权限和采集器开关的区别。

**剩余增强：**

- 补齐浏览器 URL、文件目录授权、终端显式导入等采集器的更细状态，并提供系统设置/授权引导。

## Task 18：真实上下文采集器（完成首版）

**目标：** 实现浏览器 URL、文件事件、剪贴板、辅助功能和终端历史的真实采集边界。

**主要文件：**

- Modify: `apps/desktop-host/src/macos/browser_url.rs`
- Modify: `apps/desktop-host/src/macos/file_events.rs`
- Modify: `apps/desktop-host/src/macos/clipboard.rs`
- Modify: `apps/desktop-host/src/macos/accessibility.rs`
- Modify: `apps/desktop-host/src/commands.rs`
- Modify: `apps/desktop-ui/src/core/sessionStore.ts`
- Test: `apps/desktop-host/tests/task04.rs`
- Test: `tests/ut/sessionStore.test.ts`

**实现要点：**

- 会话开始后只启动用户启用且授权的采集器。
- 采集事件统一写入 `context-events.jsonl`，并通过前端状态追加为 `ContextEvent`。
- 浏览器 URL 先支持 Safari/Chrome 的受限采集适配，明确支持范围。
- 文件事件只监听用户明确授权的目录。
- 剪贴板只采集摘要，不默认保存完整敏感内容。
- 终端历史优先作为显式授权的导入或摘要采集，不静默读取 shell 历史。

**已实现能力：**

- 已有前台应用摘要、浏览器 URL 受限快照、文件目录授权/事件边界、剪贴板摘要和终端显式导入策略。
- 采集事件可写入 `context-events.jsonl` 并进入前端状态和 Python trace 构建。
- 剪贴板和输出摘要包含敏感内容识别与降级策略。

**剩余增强：**

- 扩展持续监听生命周期、Safari/Chrome 兼容性、FSEvents 实机压力测试和更多敏感事件标记。

## Task 19：Python core host 边界（完成）

**目标：** 建立 Rust/Tauri 调用 Python core 的统一 host 边界，供视频分析、能力计划和技能生成复用。

**主要文件：**

- Create/Modify: `apps/desktop-host/src/python_host.rs`
- Modify: `apps/desktop-host/src/commands.rs`
- Modify: `apps/desktop-host/src/agent_orchestrator.rs`
- Create/Modify: `python/mimic_core/__main__.py`
- Create: `python/mimic_core/plan_capabilities.py`
- Test: `apps/desktop-host/tests/task04.rs`
- Test: `tests/ut/test_generate_skill.py`
- Test: `tests/ut/test_plan_capabilities_cli.py`

**已实现能力：**

- 通过固定 argv 调用 `python -m mimic_core <subcommand>`，禁止 shell 字符串和未校验路径。
- `analyze-video`、`plan-capabilities` 和 `generate-skill` 都经统一 Python core 子命令形态进入。
- 统一校验受管 session 目录、config/options/report/output 路径和 allow roots。
- Rust 负责超时、进程生命周期、stdout/stderr 摘要和错误归类。
- Python core 负责业务产物和 report envelope，Rust 不拼 prompt、不解析模型输出。
- `generate-skill` 已从旧 `mimic_core.generate_skill` 模块入口切到 `python -m mimic_core generate-skill`。
- `plan-capabilities` 已由 Task22 替换为真实能力发现/计划入口，能写出 `capability-discovery.json`、`capability-plan.json` 和 report。
- fake Python CLI 覆盖固定 argv、report 读取和路径越界场景。

**完成标准：**

- Task 20、Task 21、Task 22 和 Task 23 不需要重复实现 Python 进程调用逻辑。
- 用户可见错误能区分 Python 缺失、依赖缺失、业务失败、超时和路径安全拒绝。

## Task 20：video-analysis Agent 工具层、关键帧、OCR 和时间线融合（完成）

**目标：** 为 `video-analysis Agent` 提供可复用工具层，并从真实视频和上下文事件生成可审查时间线候选。

**主要文件：**

- Create: `python/mimic_core/video_analysis/agent.py`
- Create: `python/mimic_core/video_analysis/tools.py`
- Create/Modify: `python/mimic_core/__main__.py`
- Modify: `apps/desktop-host/src/video_processing.rs` 或新增通用 Python host wrapper
- Modify: `apps/desktop-ui/src/core/pipeline.ts` 为展示/类型适配
- Modify: `apps/desktop-ui/src/components/ReviewTimeline.tsx`
- Test: `tests/ut/test_video_analysis.py`
- Test: `apps/desktop-host/tests/task04.rs`

**已实现能力：**

- `analyze-video` 创建 `video-analysis Agent`，并注入受权限约束的工具。
- 工具包括 `extract_keyframes`、`run_ocr`、`read_context_events`、`understand_video` 和 `build_trace`。
- 根据配置抽取关键帧，保存到 `keyframes/`。
- OCR 输出保存到 `ocr-report.json`，并关联到关键帧或时间戳。
- 融合视频事件、OCR、窗口变化、URL、文件、剪贴板和用户备注生成 `trace.json`，供 Agent 引用。
- 禁止上传视频或上下文时，仍保留本地可审查 trace，但 Agent 工具输入按配置裁剪。
- Rust 只校验视频路径、session 目录和超时；抽帧、OCR 和 trace 产物生成由 Python core 完成。
- `get_video_analysis_tools()` 暴露可调用工具 registry，供 Task21 直接挂载到 `create_deep_agent`。
- `analyze-video` 不自动探测或创建 `openjiuwen` DeepAgent；Task20 使用 deterministic 工具 runner，真实 Agent 理解由 Task21 承接。
- report artifacts 同时写入 `tracePath`、`taskModelPath` 和兼容 key，Rust host 不再依赖 fallback。
- OCR fake adapter 支持测试注入 `ocrItems`，可生成 `succeeded` 的 `ocr-report.json` 并进入 trace evidence。
- 前端 TraceEvidence 类型已支持 `ocr` evidence source。

**实现备注：**

- Task20 仍可在缺少真实 openjiuwen runtime 时生成 deterministic 兼容 `task-model.json`，但该 fallback 会在 report/degradation 中标注，不应伪装成真实视频理解。
- 真实任务理解、关键动作筛选、workflow 质量提升和 DeepAgent 调用已由 Task21 首版承接。

**完成标准：**

- `trace.json` 包含真实 evidence 引用，而不是仅有合成 observation。
- UI 可回看关键事件和证据摘要。
- 工具层可被 fake Agent 测试，不依赖真实模型。

## Task 21：基于 openjiuwen 的 video-analysis Agent 理解和工作流提取（完成）

**目标：** 基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建 `video-analysis Agent`，让 Agent 调用 Task 20 的工具完成任务目标理解、关键动作识别和工作流提取，并生成结构化 `task-model.json`。

**主要文件：**

- Modify: `python/mimic_core/video_analysis/agent.py`，直接调用 openJiuwen Model / `create_deep_agent`
- Create: `python/mimic_core/task_understanding.py`
- Modify: `apps/desktop-ui/src/model/config.ts`
- Modify: `apps/desktop-ui/src/core/taskUnderstandingProviders.ts` 为 Tauri invoke 适配或删除真实 provider 逻辑
- Modify: `apps/desktop-ui/src/core/pipeline.ts` 为展示/状态适配
- Modify: `apps/desktop-ui/src/components/ModelSettingsPanel.tsx`
- Test: `tests/ut/test_task_understanding.py`
- Test: `tests/ut/app.test.tsx`

**已实现能力：**

- 将 Mimic `ModelConfig` 中的 provider、model、endpoint、apiKeyRef、temperature 和 maxTokens 映射为脱敏 Agent 配置摘要。
- 通过 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建受限 `video-analysis Agent`，而不是单独暴露线性模型理解命令。
- 从前端配置和可选配置文件读取 provider、model、endpoint、apiKeyRef、上传许可和推理参数。
- 调用前强制执行 FR-026：未授权的视频、关键帧、OCR、URL、剪贴板、文件路径、命令内容不得进入请求。
- Agent 返回的 `task-model.json` 必须经过 Pydantic 结构化校验，失败进入可读错误。
- `task-model.json` 必须包含 `workflow`，把关键动作组织成可复用步骤，并为每步保留 trace/keyframe/OCR/context evidence。
- local provider 保留为无网络降级路径，但不能伪装成真实视频理解。
- `task_understanding.py` 负责 Agent 指令、请求构建、Markdown/JSON 输出修复和 `TaskModel` 校验。
- `analyze-video` 会 lazy import `openjiuwen.harness.create_deep_agent`，并把 Task20 callable tool registry 注入 `video-analysis` Agent。
- openjiuwen 缺失时保留 deterministic fallback；Agent 输出无效时写 `failureStage = "agent"`。

**完成标准：**

- fake openjiuwen / fake DeepAgent 契约测试已覆盖真实调用路径、工具注入和输出校验。
- 清晰样例视频可以在配置真实 openjiuwen 环境和 API key 后通过真实模型调用路径生成任务模型。
- 禁止上传时请求被阻止或降级，并显示原因。

## Task 22：DeepAgent 驱动的能力发现、获取和生成（完成）

**目标：** 让能力计划由基于 `openjiuwen.harness.DeepAgent` 的 `capability-planning Agent` 主导。该 Agent 理解当前任务，使用本机扫描、网页搜索/获取、GitHub 搜索/下载、浏览器使用等工具，定义完成任务所需的 skill、工具、MCP、CLI 或生成能力；在输出详细能力信息后，对用户确认的候选执行下载、安装或生成，并保存可审计记录。

**主要文件：**

- Create/Modify: `python/mimic_core/capability_discovery.py`
- Create/Modify: `python/mimic_core/capability_planner.py`
- Create: `python/mimic_core/capability_planning/agent.py`
- Create: `python/mimic_core/capability_planning/tools.py`
- Create: `python/mimic_core/capability_execution.py`
- Modify: `apps/desktop-host/src/capability_discovery.rs` 为 Python host wrapper
- Create: `apps/desktop-host/src/tool_installation.rs`
- Modify: `apps/desktop-ui/src/core/capabilityPlan.ts` 为类型/展示适配
- Modify: `apps/desktop-ui/src/core/actionConfirmations.ts`
- Modify: `apps/desktop-ui/src/components/ActionConfirmationPanel.tsx`
- Test: `tests/ut/test_capability_discovery.py`
- Test: `tests/ut/test_capability_planner.py`
- Test: `tests/ut/test_capability_planning_agent.py`
- Test: `tests/ut/test_capability_execution.py`
- Test: `apps/desktop-host/tests/task04.rs`
- Test: `tests/ut/app.test.tsx`

**实现要点：**

- 直接调用 `openjiuwen.harness.create_deep_agent` 创建 `capability-planning Agent`。
- Agent 知道常见 skill 源、CLI 源、MCP 源，并可使用网页搜索/获取、GitHub 搜索/下载和浏览器检查工具。
- 搜索本机 CLI、SDK、MCP server、已有 Codex/Claude/OpenJiuwen skills。
- 对当前任务输出所需 skill/工具/MCP/CLI 的详细信息，包括用途、来源、版本、可信度、权限需求、风险、授权状态和验证方式。
- skill/工具/CLI 可以来自搜索结果，也可以作为生成候选；skill 生成候选必须带上 skill-creator `SKILL.md` 所需的意图、触发条件、输入输出和测试提示摘要。
- 安装前展示来源、版本、校验方式、命令、写入位置、卸载建议和回滚建议。
- 执行下载、安装或生成前必须二次确认。
- Rust allowlist 执行层只接受结构化 program/args 和受管写入路径，不执行任意 shell 字符串。
- 记录 stdout/stderr、退出码、安装路径、生成路径、失败原因和回滚建议。
- adapter/skill 生成必须写入受管目录，并等待用户审查或验证。
- Reject 路径可触发向用户请求授权，但不得绕过安全规则。

**完成标准：**

- 能力计划能基于真实环境和 Agent 搜索结果产生 `requiredCapabilities` 以及 reuse/install/generate/authorize/reject 候选。
- 用户确认后能生成 `capability-acquisition-plan.json`，并下载/安装或生成对应能力到受管目录。
- `capability-acquisition-report.json` 记录 stdout/stderr、退出码、安装路径、生成路径、失败原因和回滚建议。
- 没有用户确认时不会执行网络下载、安装或生成。

**已实现能力：**

- `plan-capabilities` 已写出 `capability-discovery.json`、`capability-plan.json` 和 report，支持 DeepAgent 契约和 deterministic fallback。
- `acquire-capability` 已支持 acquisition plan 校验和 preview report；真实执行继续通过 Rust allowlist 和 UI 二次确认。
- fake openjiuwen、Python CLI、Rust host wrapper、Rust tool installation allowlist 和 UI 确认流均有测试覆盖。

## Task 23：DeepAgent 产品化和 skill-creator 生成链路（完成首版）

**目标：** 把 Python core 技能生成从可测试边界推进到基于 `openjiuwen.harness.DeepAgent` 的产品可用链路。

**主要文件：**

- Modify: 技能生成 Agent 模块，直接调用 `openjiuwen.harness.create_deep_agent`
- Modify: 技能生成 Agent 模块，直接解析 skill roots、定位 `skill-creator` 和构造 skills 配置
- Modify: `python/mimic_core/skill_generation.py` 或迁移 `python/mimic_core/generate_skill.py`
- Modify: `apps/desktop-host/src/agent_orchestrator.rs`
- Modify: `apps/desktop-ui/src/components/SkillResultPanel.tsx`
- Test: `tests/ut/test_generate_skill.py`
- Test: `apps/desktop-host/tests/task04.rs`

**实现要点：**

- 提供 Agent/model 配置 UI 或配置文件入口，不只依赖环境变量。
- 生产模式要求通过 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建 Agent，并要求 Agent 使用 Anthropic `skill-creator`；deterministic runner 仅作为开发/测试 fallback 并在 UI 中明确标注。
- 保存 agent request、stdout/stderr 摘要、生成文件清单、失败阶段和重试建议。
- 生成失败时不得开放普通一键安装，除非用户明确接受半成品风险。

**已实现能力：**

- Python CLI 已支持 `--runtime deepagent`，并要求 runtime config 中 `requiredSkill=skill-creator`。
- `DeepAgentSkillCreatorRunner` 会定位 `skill-creator/SKILL.md`，把该技能作为 required skill 传入 `create_deep_agent`，并写出 `agent-request.json`。
- 生成报告包含 runtime summary、agent request、stdout/stderr 摘要、文件清单、结构校验、失败阶段和建议。
- Rust host wrapper 支持 deepagent runtime config、模型 secret env 映射和无效配置失败报告。
- fake DeepAgent 测试覆盖 skill-creator 生成链路。

**剩余增强：**

- 将真实 runtime 配置体验产品化，补齐 skill roots 选择、日志可观测性和失败重试入口。

## Task 24：真实沙盒验证执行（完成首版）

**目标：** 从结构验证升级为在隔离工作区执行技能自带验证或 dry-run。

**主要文件：**

- Modify: `apps/desktop-ui/src/core/verification.ts`
- Create: `apps/desktop-host/src/skill_verifier.rs`
- Modify: `apps/desktop-host/src/commands.rs`
- Modify: `apps/desktop-ui/src/components/SkillResultPanel.tsx`
- Test: `tests/ut/verification.test.ts`
- Test: `apps/desktop-host/tests/task04.rs`

**实现要点：**

- 结构验证仍作为第一阶段。
- 第二阶段在临时目录执行允许的 `scripts/verify.*`、`scripts/run.* --dry-run` 或测试夹具。
- 记录命令、输入、输出、退出码、超时、失败原因和修复建议。
- 不允许验证阶段静默使用凭据或联网；需要时先进入确认流。

**已实现能力：**

- 后端 `verify_skill` 支持 `basic` 与 `sandbox` 模式，先做结构检查，再选择脚本 dry-run 或 fixture-only 验证。
- `sandbox` 模式会复制技能包到临时隔离工作区，固定 argv 调用 `python3` 或 `node`，不执行任意 shell 字符串。
- 验证前阻止明显联网行为，执行环境清空 secret，stdout/stderr 截断并脱敏，超时会杀进程组。
- 写入 `verification.json` 和 `verification-report.md`，普通安装门禁要求 `sandbox` passed。

**剩余增强：**

- 在目标 macOS 版本上验证 deny-network 沙盒可用性，补充更多 fixture、凭据隔离和失败恢复案例。

## Task 25：端到端验收、真实 macOS 冒烟测试和打包

**目标：** 把 MVP 从单元测试通过推进到真实机器可验收。

**主要文件：**

- Create: `tests/e2e/`
- Modify: `package.json`
- Modify: `apps/desktop-host/tauri.conf.json`
- Create: `docs/superpowers/qa/macos-mvp-smoke-test.md`

**实现要点：**

- 增加端到端手工/半自动验收脚本：上传视频、模型理解、能力计划、技能生成、验证、导出、安装、删除。
- 记录 macOS 权限准备步骤和失败排查。
- 补齐 Tauri bundle 配置、权限说明和应用元数据。
- 明确哪些测试需要真实模型 key，哪些可用 mock。

**完成标准：**

- 有一条从上传样例视频到导出/安装技能的真实验收路径。
- 打包后的 macOS 应用能启动并完成核心流程。

## 可并行性

- Task 14 和 Task 15 可以优先串行执行，因为它们关闭当前最明显的用户可见缺口，并为后续真实链路提供可导出、可回放的产物基础。
- Task 16 已基本完成；Task 17 继续补齐权限中心和录屏权限状态联动。
- Task 18 依赖 Task 17 的权限状态，建议在 Task 17 后执行。
- Task 19、Task 20、Task 21 已完成，后续 Task22 可直接复用 Python host 边界和 video-analysis Agent 产物。
- 外部工具获取/安装执行已并入 Task22，能力发现、获取、安装和生成执行应作为一个阶段完成。
- Task 23 可与 Task 24 的设计补齐并行，但真实验证需要 Task 23 输出稳定目录。

## 后续工作顺序

1. 先按 `docs/superpowers/qa/macos-mvp-smoke-test.md` 执行真实 macOS 验收，记录权限、样例视频、模型 provider、Agent runtime、验证、导出、安装和删除结果。
2. 根据真实验收失败项补强 Task 16-18 的 macOS 录屏、权限和上下文采集覆盖。
3. 根据真实模型和 Agent runtime 结果补强 Task 21、Task 23 的配置、日志和失败重试体验。
4. 根据真实能力获取场景补强 Task 22 的 allowlist、校验、回滚和 UI 记录。
5. 根据真实技能验证结果补强 Task 24 的沙盒策略、fixture 约定和验证报告可读性。
6. 最后推进发布级签名、notarization、更新渠道和发布说明；这些超出当前 Task 25 debug 验收范围。
