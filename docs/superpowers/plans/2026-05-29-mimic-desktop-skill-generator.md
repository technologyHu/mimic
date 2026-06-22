# Mimic 桌面技能生成器架构实施路线图

> **给 agentic workers：** 本文件是架构级实施路线图。执行具体任务前，请先阅读对应任务详细设计：`docs/superpowers/task-designs/`。任务必须面向真实 macOS 录屏、辅助功能、浏览器 URL、文件事件、剪贴板采集和真实多模态/视频理解模型；测试中可以使用 mock，但产品架构必须围绕真实能力设计。
>
> **当前状态（2026-06-16）：** Task 01-24 已有可测试首版或受限首版实现，Task 25 已完成 mock e2e、QA 手册、bundle 元数据和 debug 签名入口。剩余工作重点不再是补齐按钮或基础边界，而是真实 macOS 权限、真实样例视频、真实模型/DeepAgent runtime、真实安装目标和跨版本环境的人工验收记录。

**目标：** 构建一个 macOS 优先的桌面录屏工具 MVP。用户可以手动录制桌面任务示范，也可以直接上传已有视频；应用在用户授权下采集或接收本机上下文，使用可配置多模态/视频理解模型理解视频内容，生成可审查的任务模型和能力计划，最终生成本地技能包，并支持预览、验证、导出、一键安装到 Codex / Claude Code 和打开技能目录。

**架构：** 使用 Tauri 作为桌面应用外壳，React + TypeScript 承载录屏工具式界面、状态流、审查体验、用户确认和模型配置界面；Rust 侧承载真实 macOS 本机能力、受管会话目录、安全路径校验和 Python 进程托管；Python 侧封装为相对独立的 Mimic 核心能力模块，负责视频分析、模型理解、能力发现/能力计划和技能生成。大模型调用基于 `openjiuwen.core.foundation.llm` 的 `Model` / `init_model` 等实现，Agent 创建和调用基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent`，技能生成仍要求 Agent 使用 Anthropic `skill-creator` 技能。

**技术栈：** Tauri 2、React、TypeScript、Vite、Vitest、React Testing Library、Rust、serde、tokio、tempfile、Python 3.11+、pydantic、pytest、`openjiuwen` agent-core develop 分支、macOS ScreenCaptureKit、Accessibility API、FSEvents、系统剪贴板 API、浏览器扩展/AppleScript/本机桥接 URL 采集适配、ffmpeg/OCR adapter、多模态/视频理解模型。

## 当前实现快照

- **桌面和本机层**：Tauri 命令覆盖视频导入、录屏 session、权限查询、上下文快照、模型媒体读取、Python core 调用、能力发现、技能生成、验证、导出、打开目录、安装、删除和历史加载。
- **产物和历史**：受管 `sessions/<session-id>/` 已保存 `session.json`、`source-video.*`、`context-events.jsonl`、`keyframes/`、`ocr-report.json`、`trace.json`、`task-model.json`、`capability-plan.json`、`generation-report.json`、`skill-package/` 或 `generated/`、`verification.json` 和 `verification-report.md`；历史支持分页、损坏 artifact 容错加载、重新验证和重新生成入口。
- **Python core**：`python -m mimic_core` 暴露 `analyze-video`、`plan-capabilities`、`acquire-capability`、`generate-skill`；Agent 工具层、Pydantic schemas、deterministic fallback 和 fake openjiuwen 测试已就位。
- **能力获取和安装**：能力计划支持本机 CLI、项目 manifest、skill roots、MCP 配置、受授权网络/GitHub 元数据工具和 browser-inspect placeholder；确认后的安装/生成通过 Rust allowlist 执行或写 adapter，并记录 `tool-installation-records/`。
- **技能生成和验证**：`generate-skill --runtime deepagent` 定位并要求使用 `skill-creator/SKILL.md`；`sandbox` 验证会复制技能到隔离工作区，运行允许的 dry-run 脚本或 fixture-only 验证，写入 JSON/Markdown 报告并作为普通安装门禁。
- **验收准备**：`tests/e2e/macos-mvp-smoke.mjs`、`docs/superpowers/qa/macos-mvp-smoke-test.md`、Tauri bundle 元数据和 debug 签名脚本已存在；真实验收仍需人工执行和记录。

---

## 参考资料

- Superpowers 设计文档：`docs/superpowers/specs/2026-05-29-mimic-desktop-skill-generator-design.md`
- Spec Kit 规范：`specs/001-desktop-skill-generator/spec.md`
- Spec Kit 质量清单：`specs/001-desktop-skill-generator/checklists/requirements.md`
- 浏览器伴随设计页：`docs/superpowers/visuals/mimic-architecture-companion.html`
- 任务详细设计索引：`docs/superpowers/task-designs/README.md`

## 总体架构图

```mermaid
flowchart TB
  User["用户"]
  UI["React 桌面 UI<br/>录制/上传、权限、审查、技能预览"]
  Tauri["Tauri Command Bridge"]
  Mac["macOS 本机能力层"]
  Capture["ScreenCaptureKit<br/>屏幕/窗口录制"]
  Upload["Video Importer<br/>本地视频上传"]
  AX["Accessibility API<br/>前台 App/窗口/控件元数据"]
  Browser["浏览器 URL 采集适配<br/>扩展/AppleScript/本机桥接"]
  FileEvents["FSEvents<br/>文件变化监听"]
  Clipboard["系统剪贴板采集"]
  Store["Session Artifact Store<br/>session/trace/task/capability/skill/verification"]
  Host["Rust Python Host<br/>路径安全/超时/report 读取"]
  Core["Mimic Python Core<br/>视频分析/任务理解/能力计划/技能生成"]
  OpenJiuwen["openjiuwen agent-core<br/>LLM Model + DeepAgent"]
  Capability["Capability Planning<br/>复用/安装/生成/授权/拒绝"]
  Creator["DeepAgent 使用 Anthropic skill-creator<br/>生成技能"]
  Skill["Skill Package"]
  Verify["Sandbox Verifier"]
  Export["Skill Exporter<br/>Codex/Claude Code/目录/压缩包"]

  User --> UI
  UI --> Tauri
  Tauri --> Mac
  Mac --> Capture
  UI --> Upload
  Mac --> AX
  Mac --> Browser
  Mac --> FileEvents
  Mac --> Clipboard
  Capture --> Store
  Upload --> Store
  AX --> Store
  Browser --> Store
  FileEvents --> Store
  Clipboard --> Store
  Store --> Host
  Host --> Core
  Core --> OpenJiuwen
  Core --> Capability
  Capability --> Creator
  OpenJiuwen --> Creator
  Creator --> Skill
  Skill --> Verify
  Verify --> Export
  Export --> UI
```

## 运行流程图

```mermaid
sequenceDiagram
  actor U as 用户
  participant UI as React UI
  participant Native as Tauri/Rust 本机层
  participant Store as 产物存储
  participant Core as Python Core
  participant OJ as openjiuwen
  participant Skill as 技能生成/验证

  U->>UI: 选择录制目标或上传视频
  UI->>Native: check_permissions(collectors)
  Native-->>UI: 权限状态和缺失项
  U->>UI: 授权并开始录屏，或选择本地视频文件
  UI->>Native: start_session(config)
  Native->>Native: ScreenCaptureKit 开始录制
  Native->>Native: AX/URL/FSEvents/Clipboard 采集事件
  U->>UI: 结束录屏并填写目标描述
  UI->>Native: stop_session(goal)
  Native->>Store: 写入录制或上传的视频、context events、session.json
  UI->>Native: analyze_video(session_id, model_config)
  Native->>Core: python -m mimic_core analyze-video
  Core->>OJ: 使用 Model/多模态工具理解视频和上下文
  Core->>Store: 写入 keyframes、ocr-report.json、trace.json、task-model.json
  UI->>Native: plan_capabilities(session_id, options)
  Native->>Core: python -m mimic_core plan-capabilities
  Core->>Core: 搜索本机、网络建议、生成候选、授权/拒绝
  Core-->>Store: capability-plan.json
  UI->>Native: generate_skill(task_model, capability_plan)
  Native->>Core: python -m mimic_core generate-skill
  Core->>OJ: create_deep_agent / DeepAgent.invoke
  OJ->>Skill: 让 Agent 使用 skill-creator 生成 SKILL.md、scripts、tests、references
  Skill-->>Core: 生成文件列表和校验结果
  Core->>Store: 写入 skill-package/ 和 generation-report.json
  UI->>Native: verify_skill(skill_package)
  Native->>Skill: 沙盒试运行
  Skill-->>Store: verification.json/report.md
  U->>UI: 预览、导出、打开目录或安装
```

## 分层架构

### 1. 桌面应用层

桌面应用层负责录屏工具式用户体验，而不是开发 IDE。它提供录制控制、权限中心、模型配置、分析审查、技能包预览、验证结果、安装确认和历史回看。

关键界面：

- 录制/上传会话：选择屏幕/窗口、开始/暂停/结束录屏、上传已有视频、填写目标描述。
- 权限中心：展示屏幕录制、辅助功能、浏览器 URL、文件事件、剪贴板权限和采集状态。
- 模型配置：选择模型供应商、模型名称、endpoint、API key 引用、是否允许上传视频、推理参数。
- 分析审查：查看视频摘要、关键帧、时间线、任务模型、能力计划。
- 技能结果：预览 `SKILL.md`、脚本、测试、引用资料、验证报告，安装或导出。

### 2. 本机采集层

本机采集层必须面向真实 macOS 能力：

- 屏幕/窗口录制：ScreenCaptureKit。
- 辅助功能：Accessibility API，用于前台 App、窗口标题、控件树和焦点信息。
- 浏览器 URL：优先使用浏览器扩展或本机桥接；MVP 可支持 Safari/Chrome 的 AppleScript 查询作为受限路径，但必须明确权限和浏览器支持范围。
- 文件事件：FSEvents 监听用户授权目录。
- 剪贴板：系统剪贴板 API，采集文本变化并做敏感提示。

所有采集器都必须按会话独立启用、授权和记录，不允许静默采集。

### 3. 产物存储层

产物存储层以会话目录为单位保存所有中间产物：

```text
sessions/<session-id>/
  session.json
  source-video.mov
  context-events.jsonl
  keyframes/
  ocr.json
  trace.json
  task-model.json
  capability-plan.json
  generation-report.json
  skill-package/
  verification.json
  verification-report.md
```

所有产物都必须可审查、可删除、可用于重新生成。

### 4. Python 核心能力和模型理解层

视频分析、模型理解、能力发现/计划和技能生成统一收敛到 Python 核心能力模块。视频分析使用一个 `video-analysis Agent` 实现：Agent 负责理解任务目标、识别关键动作、过滤无关动作和提取工作流；关键帧抽取、OCR、上下文读取、视频理解输入准备和 trace 构建封装为 Agent 工具。该模块作为相对独立的 package 维护，只通过输入 JSON、会话目录、模型/Agent 配置和输出 artifacts/report 与 Tauri host 通信，不直接依赖 React 或 Tauri。

建议 Python package 结构：

```text
python/mimic_core/
  __main__.py
  context.py
  request.py
  runner.py
  validate.py
  generate_skill.py
  capability_discovery.py
  schemas/
    common.py
    video_analysis.py
    capability.py
    skill_generation.py
  video_analysis/agent.py
  video_analysis/tools.py
  task_understanding.py
  capability_planner.py
```

模型理解层不再由 TypeScript `ModelProvider` 承载真实 provider 调用。前端只保留模型配置 UI 和调用状态；Rust 只托管 Python 进程；Python core 的各功能 Agent 模块直接调用 openJiuwen：`video_analysis/agent.py` 直接使用 `openjiuwen.harness.create_deep_agent` 创建 `video-analysis Agent`，后续能力计划和技能生成 Agent 也在各自 `agent.py` 中直接调用 `openjiuwen.core.foundation.llm` 与 `openjiuwen.harness`。Python core 负责输入裁剪、Agent 工具权限、prompt 版本、Pydantic 输出校验和错误归类。

```ts
type ModelConfig = {
  provider: "openai" | "anthropic" | "local" | "custom";
  model: string;
  endpoint?: string;
  apiKeyRef?: string;
  maxVideoSeconds: number;
  frameSampleRate: number;
  allowVideoUpload: boolean;
  allowContextUpload: boolean;
};
```

Python core 命令建议：

```bash
python -m mimic_core analyze-video --session-dir <dir> --config-path <model.json> --report-path <report.json>
python -m mimic_core plan-capabilities --session-dir <dir> --options-path <options.json> --report-path <report.json>
python -m mimic_core generate-skill --session-dir <dir> --output-dir <dir> --report-path <report.json>
```

`analyze-video` 会运行 `video-analysis Agent`。Agent 可调用的工具包括 `extract_keyframes`、`run_ocr`、`read_context_events`、`understand_video`、`build_trace` 和 `write_task_model`。Agent 输入包括视频文件引用、关键帧/OCR 工具结果、上下文事件、用户目标描述和权限摘要；输出必须落到结构化 `trace.json`、`task-model.json` 和 `video-analysis-report.json`，其中 `task-model.json` 必须包含可复用 `workflow` 步骤，不能只返回自然语言总结。

### 5. 能力获取层

能力获取层由 Python core 根据任务模型寻找非 GUI 完成路径：

- 复用本机 CLI/API/MCP/已有技能。
- 搜索可信网络资源、官方文档、SDK、CLI、OpenAPI spec。
- 生成轻量 adapter、脚本、测试夹具。
- 需要权限、凭据、安装或敏感访问时暂停并请求用户授权。
- 不安全路径拒绝。

确定性扫描和安全过滤由 Mimic core 负责；`openjiuwen.harness` 中的 skills、MCP、tool discovery 能力可以作为补充来源，但不能绕过 Mimic 的受管路径、用户确认和候选 schema 校验。

### 6. Python Core、DeepAgent 技能生成和验证层

技能生成层必须在能力获取完成后，通过 Python core 创建和调用 `openjiuwen.harness.DeepAgent`，让 Agent **以使用 Anthropic `skill-creator` 技能的方式**生成技能。也就是说，Mimic 不复刻一个内部 `skill-creator` 生成器，也不只拼接一个任意目录；Python core 要把 `task-model.json`、`capability-plan.json`、授权摘要、工具/API/CLI/代码能力和验证策略组织成 Agent 任务上下文，通过 `create_deep_agent` 配置模型、workspace、skills、rails 和权限边界，由 Agent 调用 `skill-creator` 技能来产出符合技能规范的 `SKILL.md`、必要脚本、引用资料和资产。验证层在沙盒目录或测试账号中运行技能，生成机器可读和人类可读报告。

Python core 技能生成职责：

- 读取会话产物目录中的 `task-model.json`、`capability-plan.json`、授权摘要和验证策略。
- 使用 pydantic 校验 `SkillGenerationContext` 输入结构。
- 将 Mimic 模型配置映射为 `openjiuwen.core.foundation.llm` 模型实例。
- 使用 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建受限 workspace 中的 Agent。
- 生成明确要求 Agent 使用 `skill-creator` 的任务请求，并调用 `DeepAgent.invoke`。
- 校验 Agent 输出目录，生成 `generation-report.json`。
- 将成功结果转换为前端可预览的 `SkillPackage` 摘要。

Agent 使用 `skill-creator` 时必须满足：

- `SKILL.md` 必须包含 YAML frontmatter，至少有 `name` 和 `description`。
- 技能名称使用小写字母、数字和连字符，长度小于 64 字符。
- `SKILL.md` 保持精炼，只写触发条件、核心流程和必要约束。
- 详细 API 文档、schema、示例和能力计划放入 `references/`。
- 重复、脆弱或需要确定性的执行逻辑放入 `scripts/`。
- 输出资源或模板放入 `assets/`。
- 不生成无关文档，例如额外安装指南、变更日志或泛泛 README；用户需要的结果预览由 Mimic UI 提供。

## 核心数据模型

```ts
type RecordingSession = {
  id: string;
  createdAt: string;
  status: SessionStatus;
  goalDescription: string;
  captureTarget: CaptureTarget;
  source: VideoSource;
  modelConfigId: string;
  collectors: CollectorStates;
  artifacts: SessionArtifacts;
};

type VideoSource =
  | { kind: "recording"; recordingPath: string }
  | { kind: "upload"; originalPath: string; importedPath: string; importedAt: string };

type CaptureTarget = {
  kind: "display" | "window";
  displayId?: string;
  windowId?: string;
  appBundleId?: string;
  title?: string;
};

type ContextEvent = {
  id: string;
  timestampMs: number;
  source: "accessibility" | "browser-url" | "file-event" | "clipboard" | "terminal" | "screen";
  summary: string;
  payload: Record<string, unknown>;
  sensitivity: "normal" | "sensitive" | "secret";
};

type TraceEvent = {
  id: string;
  timestampMs: number;
  kind: "window" | "url" | "ocr" | "input" | "command" | "file" | "clipboard" | "model";
  summary: string;
  evidence: string[];
  confidence: number;
};

type TaskModel = {
  goal: string;
  inputs: string[];
  outputs: string[];
  preconditions: string[];
  keyActions: string[];
  ignoredActions: string[];
  risks: string[];
  confidence: number;
  model: {
    provider: string;
    name: string;
    promptVersion: string;
  };
};

type ModelConfig = {
  id: string;
  provider: "openai" | "anthropic" | "local" | "custom";
  model: string;
  endpoint?: string;
  apiKeyRef?: string;
  maxVideoSeconds: number;
  frameSampleRate: number;
  allowVideoUpload: boolean;
  allowContextUpload: boolean;
};

type CapabilityPlan = {
  id: string;
  taskGoal: string;
  candidates: CapabilityCandidate[];
  selectedCandidateIds: string[];
  requiresUserAction: boolean;
  verificationStrategy: string[];
};

type CapabilityCandidate = {
  id: string;
  kind: "reuse" | "install" | "generate" | "authorize" | "reject";
  name: string;
  source: "local" | "network" | "generated" | "user" | "policy";
  trust: "high" | "medium" | "low";
  permissions: string[];
  risks: string[];
  verification: string[];
  status: "planned" | "authorized" | "rejected" | "failed";
};

type SkillPackage = {
  id: string;
  name: string;
  rootDir: string;
  files: SkillFile[];
  generatedBy: {
    agent: string;
    orchestrator: "python";
    usedSkill: "skill-creator";
    generatedAt: string;
  };
};

type SkillGenerationReport = {
  status: "passed" | "failed";
  contextSummary: string[];
  failureStage?: "context" | "agent" | "validation" | "write";
  files: SkillFile[];
  validationMessages: string[];
  userMessage: string;
  suggestions: string[];
};

type SkillFile = {
  path: string;
  kind: "skill" | "script" | "reference" | "asset" | "test" | "metadata";
  contentPreview?: string;
};

type VerificationResult = {
  status: "pending" | "passed" | "failed";
  command: string;
  checkedOutputs: string[];
  message: string;
  suggestions: string[];
};
```

## 任务拆分

当前任务编号仍作为实施顺序，但实现已扩展到 Task 25。职责边界为：Task 01 预留 Python core package 和 pytest 入口，Task 19 建立 Rust 调用 Python core 的通用进程边界和 fake CLI 测试，Task 20/21 把视频分析改为 `video-analysis Agent` 和工具层，Task 22 把能力发现、能力计划、用户确认后的下载/安装/生成执行落到 Python core + Rust allowlist 执行层，Task 23 基于 `openjiuwen.harness.DeepAgent` 和 `skill-creator` 实现技能生成，Task 24 提供真实 dry-run/fixture 沙盒验证，Task 25 提供 mock e2e、QA 和打包验收入口。

1. Task 1：项目脚手架和测试环境。
2. Task 2：核心数据产物类型。
3. Task 3：会话状态、权限状态和模型配置状态。
4. Task 4：Tauri 本机命令、技能包文件操作和会话产物存储。
5. Task 5：真实录制和视频上传工作区 UI。
6. Task 6：权限中心、模型配置和会话历史。
7. Task 7：Python core `video-analysis Agent`、视频工具、轨迹构建和任务模型流水线。
8. Task 8：分析状态、时间线、任务模型和模型证据审查 UI。
9. Task 9：Python core 能力发现和能力计划。
10. Task 10：Python core 基于 `DeepAgent` 让 Agent 使用 Anthropic `skill-creator` 生成技能包和内容预览。
11. Task 11：沙盒验证结果。
12. Task 12：安装、打开目录、导出和敏感动作确认。
13. Task 13：Codex / Claude Code 安装目标和会话删除。
14. Task 14：技能包导出归档。
15. Task 15：多会话历史持久化、重新验证和重新生成。
16. Task 16：真实 macOS 录屏和视频上传导入。
17. Task 17：真实 macOS 权限中心。
18. Task 18：真实上下文采集器首版。
19. Task 19：Python core host 边界。
20. Task 20：video-analysis Agent 工具层、关键帧、OCR 和时间线融合。
21. Task 21：基于 openjiuwen 的 video-analysis Agent 理解和 workflow 提取。
22. Task 22：DeepAgent 驱动的能力发现、获取和生成。
23. Task 23：DeepAgent 产品化和 skill-creator 生成链路。
24. Task 24：真实沙盒验证执行。
25. Task 25：端到端验收、真实 macOS 冒烟测试和打包。

## 阶段验收口径

| 阶段 | 覆盖任务 | 阶段验收标准 |
|---|---|---|
| 工程地基 | Task 01-03 | 前端工程、核心类型、状态 reducer、采集器开关和模型配置状态已可测试。 |
| 桌面壳和本机边界 | Task 04-06、14-18 | Tauri 命令、会话产物目录、视频导入、录屏 runner、权限中心、上下文采集首版、导出和多会话历史已落地。 |
| 理解链路 | Task 07-08、19-21 | 录制或上传视频进入 Python core，生成关键帧/OCR/trace/task-model，支持 openjiuwen DeepAgent 契约和 deterministic fallback。 |
| 能力与技能 | Task 09-11、22-24 | Python core 能力计划、确认后的 allowlist 安装/adapter 生成、DeepAgent + skill-creator 生成、真实 dry-run/fixture 验证已落地首版。 |
| 分发、清理和验收 | Task 12-13、25 | 安装、导出、打开目录、删除会话确认可用；mock e2e、QA 手册和 debug 打包入口已补齐，真实验收待记录。 |

## 任务级依赖

```mermaid
flowchart LR
  T01["Task 01"]
  T02["Task 02"]
  T03["Task 03"]
  T04["Task 04"]
  T05["Task 05"]
  T06["Task 06"]
  T07["Task 07"]
  T08["Task 08"]
  T09["Task 09"]
  T10["Task 10"]
  T11["Task 11"]
  T12["Task 12"]
  T13["Task 13"]

  T01 --> T02 --> T03
  T02 --> T04
  T03 --> T05
  T04 --> T05
  T03 --> T06
  T04 --> T06
  T04 --> T07
  T06 --> T07
  T07 --> T08
  T08 --> T09
  T09 --> T10
  T10 --> T11
  T10 --> T12
  T11 --> T12
  T12 --> T13
```

## 验证策略

- 前端单元测试使用 mock native bridge，覆盖 UI、用户确认、状态展示和产物渲染；不再测试真实模型 provider 业务逻辑。
- Rust 测试使用临时目录、mock 事件流和 fake Python CLI，覆盖受管路径、安全边界、进程超时、stdio 摘要和 report 读取。
- Python core 测试覆盖视频分析、`openjiuwen` 模型适配、能力发现/计划、`DeepAgent` 技能生成适配和 Pydantic artifact 契约。
- 模型调用测试分两类：契约测试使用 fake `openjiuwen` Model / fake DeepAgent，集成测试读取本地配置并显式跳过缺失凭据场景。
- 真实采集能力必须提供权限缺失、授权拒绝、采集中断和敏感数据提示测试。

前端验证命令：

```bash
npm test -- --run
```

Rust/Tauri 验证命令：

```bash
cd apps/desktop-host && cargo test
```

Python core 验证命令：

```bash
python -m pytest tests/ut
```

E2E mock 验收命令：

```bash
npm run test:e2e:mock
```

## 安全和权限原则

- 默认只启用屏幕录制，其他增强采集默认关闭。
- 采集器启用不等于系统授权，二者必须分别记录。
- 任何视频、关键帧、OCR、URL、剪贴板、文件路径或命令内容发送到模型前，都必须受模型配置和用户授权约束。
- Rust 只向 Python core 传递受管 session 目录、允许 root、模型/Agent 配置路径和用户确认结果；Python core 不得自行突破这些 host 边界。
- 需要安装外部工具、读取私有资源、使用 API key 或删除本地产物时必须二次确认。
- 用户必须能删除完整会话产物。
