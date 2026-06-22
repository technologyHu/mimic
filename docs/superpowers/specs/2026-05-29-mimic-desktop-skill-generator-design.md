# Mimic 桌面技能生成器设计

> 当前状态：本文已按 2026-06-16 的代码实现同步。设计目标仍保持真实 macOS MVP，但实现说明区分“已落地首版”“受限 fallback”和“仍需人工实机验收”的边界。

## 概要

Mimic 是一个 macOS 优先的桌面录屏应用，用来把一次人类桌面演示转化为可审查、可测试的本地 Agent 技能包。用户可以手动开始和结束录屏，也可以直接上传已有演示视频；按需授权采集本机上下文，描述任务目标，然后由应用识别任务目的、关键动作、工作流程，以及可替代 GUI 操作的自动化路径。

MVP 生成的是本地技能包，而不是直接回放或操控 GUI。生成的技能包可以被查看、在 Finder 中打开、手动安装、导出，也可以通过按钮一键安装到 Codex 或 Claude Code。

## 产品形态

应用首先应该像一个录屏工具。主界面聚焦开始录制、上传已有视频、选择窗口或屏幕、描述任务目标、查看录制或导入状态。分析、技能生成和验证发生在录屏结束或视频导入之后。

桌面应用外壳包含四个主要区域：

- 录制会话：开始、暂停、停止、上传视频、描述、分析和审查一次会话。
- 权限中心：管理屏幕录制、辅助功能、浏览器 URL、终端历史、文件事件和剪贴板采集权限。
- 技能库：查看生成的技能、检查文件、重新验证、导出或安装到支持的 Agent。
- 运行历史：回看历史录屏、时间线、任务模型、能力计划、技能包和验证报告。

生成结果页包含：

- 生成技能包的文件树。
- `SKILL.md`、脚本、测试、引用资料和 README 的内容预览。
- 一键安装到 Codex。
- 一键安装到 Claude Code。
- 打开技能目录。
- 重新运行沙盒验证。
- 导出压缩包。

当前代码已经提供上述主要入口：录制/上传工作区、权限中心、模型配置、分析审查、能力计划、技能结果、验证、导出、安装、删除和多会话历史。真实 `.app` 中的完整 GUI/模型/安装验收仍需要按 QA 手册在具备权限和凭据的机器上执行。

## 范围

### MVP 包含

- 以 macOS 桌面应用作为主要产品界面。
- 手动开始和结束屏幕录制。
- 直接上传已有演示视频并进入同一分析流程。
- 录制前或录制后可选填写任务目标描述。
- 显式授权的上下文采集。
- 本地分阶段处理流水线，并保存可审查的中间产物。
- 基于视频、OCR、事件时间线和用户目标描述理解任务。
- 通过本机发现、网络搜索、安装建议、生成适配器和权限升级获取能力。
- 生成供本地 Agent 使用的技能包。
- 在临时目录或用户选择的测试工作区中进行沙盒验证。
- 用户可控的安装和导出流程，不自动安装。

### 当前已落地的首版能力

- Tauri/Rust 管理 session 目录、视频上传导入、macOS `/usr/sbin/screencapture` 录屏 runner、技能包写入、导出 `.tar.gz`、安装、删除和历史扫描。
- 权限中心查询 Screen Recording 和 Accessibility 真实状态，并为浏览器 URL、文件事件、剪贴板和终端历史展示受限支持状态、用途和降级说明。
- 上下文采集首版支持前台应用摘要、浏览器 URL 受限快照、剪贴板摘要和文件目录授权/事件记录边界，事件写入 `context-events.jsonl` 后参与时间线。
- Python core 已提供 `analyze-video`、`plan-capabilities`、`acquire-capability`、`generate-skill` 子命令，Rust host 通过固定 argv、受管路径、超时和 report envelope 调用。
- `video-analysis Agent` 工具层能抽取关键帧、运行 OCR adapter、读取上下文事件、构建 `trace.json`，并通过 `openjiuwen.harness.create_deep_agent` 的契约生成结构化 `task-model.json`；缺少 openjiuwen 或真实模型时使用明确标记的 deterministic fallback。
- 能力计划由 Python core 的 capability-planning Agent 契约主导，可扫描本机 CLI、项目 manifest、skill roots、MCP 配置，并在用户授权后使用受限网络/GitHub 工具；确认后的安装或 adapter 生成由 Rust allowlist 执行层记录。
- 技能生成支持 `--runtime deepagent`，定位 `skill-creator/SKILL.md` 并要求 DeepAgent 使用 Anthropic `skill-creator`；deterministic preview 仅用于本地测试和 UI fixture。
- 验证层已从结构检查升级为 `basic`/`sandbox` 两种模式：`sandbox` 模式在隔离工作区运行允许的 `scripts/verify.*` 或 `scripts/run.* --dry-run`，fixture-only 不启动外部命令，并写入 `verification.json` / `verification-report.md`。
- Task 25 已提供 mock e2e 冒烟脚本、QA 手册、bundle 元数据和 debug 签名入口；真实验收记录仍需人工补齐。

### MVP 不包含

- 对所有桌面应用的完美自动化。
- 把 GUI 回放作为最终自动化机制。
- 未经用户审查的自动安装。
- 深度跨平台支持；只保留未来扩展所需的架构边界。
- 绕过应用安全机制、服务条款或授权边界。

## 架构

整体架构是在录屏工具式桌面外壳后面运行一条本地流水线。每个阶段都会写入结构化产物，方便用户和开发者检查、纠正，并从中间状态重新运行。

### 阶段 1：会话采集

用户手动开始和结束录屏，或直接上传已有演示视频。应用录制屏幕和可选麦克风音频，或导入用户选择的视频文件；检查 macOS 权限，保存会话元数据，并记录启用了哪些上下文采集器。

输出：

- `session.json`
- 原始屏幕录制文件或导入视频文件
- 可选音频录制文件

### 阶段 2：上下文采集

应用只采集用户显式启用的上下文类型。候选采集器包括前台应用、窗口标题、浏览器 URL、终端命令历史、文件系统变化、剪贴板变化，以及已授权情况下的辅助功能 UI 元数据。

每一种采集器都可以独立开启或关闭。

输出：

- 带时间戳的上下文事件流

### 阶段 3：video-analysis Agent 分析

Python 核心能力模块创建 `video-analysis Agent`。该 Agent 负责理解用户任务目标、识别关键动作、过滤无关动作并提取工作流；视频抽帧、OCR、上下文事件读取、视频理解和 trace 构建都封装为 Agent 可调用工具。工具只暴露受管 session 内、经过授权裁剪的数据，Agent 负责决定需要调用哪些工具以及如何把证据组织成结构化结果。

输出：

- `keyframes/`
- `ocr-report.json`
- `trace.json`
- `task-model.json`
- `video-analysis-report.json`

任务模型必须识别任务目的、输入、输出、前置条件、关键动作、无关动作、隐私需求、权限需求、可能的自动化边界和可复用工作流步骤。模型必须通过用户配置或配置文件选择。配置至少包含模型供应商、模型名、endpoint、API key 引用、视频上传许可、上下文上传许可和采样参数。系统在每次模型调用和每次 Agent 工具调用前检查配置和授权；如果用户禁止上传视频或上下文，Python 核心模块必须只向 Agent 和模型暴露允许的数据，或阻止分析并提示原因。Mimic 不自行实现 OpenAI、Anthropic 等底层 provider，模型调用统一经由 `openjiuwen` 的 `Model`、`init_model`、`ModelClientConfig` 和 `ModelRequestConfig` 适配，Agent 创建和调用统一经由 `openjiuwen.harness.DeepAgent` / `create_deep_agent`。

### 阶段 4：能力获取

Python 核心能力模块把任务模型转化为“不操作 GUI 也能完成任务”的执行计划。确定性扫描和规则排序由 Mimic core 负责；需要模型辅助解释、补充候选或结构化推理时，调用 `openjiuwen.core.foundation.llm`。它按以下优先级工作：

1. 复用：搜索本机 CLI 工具、API 客户端、MCP 工具、已有 Codex 或 Claude 技能、项目脚本、系统工具和包管理器。
2. 安装：搜索官方文档、包管理器、SDK、CLI 工具、MCP server、OpenAPI 规格或可信仓库。安装必须由用户确认。
3. 生成：创建轻量脚本、API wrapper、CLI adapter、数据转换器、验证器、测试夹具或测试运行器。
4. 请求授权或拒绝：当需要额外权限、账号、API key、私有仓库、付费服务或敏感数据访问时请求用户授权。对于绕过安全机制、伪造身份、未授权数据访问或违反服务规则的路径，必须拒绝。

每个候选能力都记录来源、可信等级、版本、安装方式、权限需求、风险、授权状态和验证方式。

输出：

- `capability-plan.json`

### 阶段 5：技能合成

技能合成不是由 Mimic 内部复刻一个 `skill-creator` 工作流，也不是自由拼装目录。Mimic 使用 Python 核心能力模块整理任务模型、能力计划、授权摘要、验证策略、工具/API/CLI/代码能力和敏感数据过滤结果，然后基于 `openjiuwen.harness` 的 `DeepAgent` / `create_deep_agent` 创建 Agent，并让 Agent **使用 Anthropic `skill-creator` 技能**创建本地包。生成结果包含 Agent 通过工具、API、CLI 或代码完成任务所需的说明和代码。

预期包结构：

```text
generated-skill/
  SKILL.md
  scripts/
  references/
    task-model.json
    capability-plan.json
  tests/
  README.md
  manifest.json
```

技能必须说明何时使用、期待哪些输入、需要哪些权限或凭据、如何执行、如何验证结果，以及如何安全失败。

`references/` 必须保留 `task-model.json`、`capability-plan.json` 和必要 schema/示例，方便用户追溯技能来源。`scripts/` 只放重复、脆弱或需要确定性执行的逻辑；`SKILL.md` 保持精炼，聚焦触发条件、流程和约束。

输出：

- `skill-package/`

### 阶段 6：沙盒验证

验证器在临时目录、测试工作区或用户选择的测试账号中运行生成的技能。验证重点是技能能否通过非 GUI 机制产出目标结果，而不是视觉上复现录屏。

当前实现提供两层验证：

- `basic` 模式做结构预检，检查 `SKILL.md` frontmatter、任务模型/能力计划引用和最小验证入口；它用于诊断和 UI fallback，不能作为普通安装放行条件。
- `sandbox` 模式复制技能包到临时隔离工作区，执行允许的 `scripts/verify.py`、`scripts/verify.js`、`scripts/run.py --dry-run` 或 `scripts/run.js --dry-run`；如果只有 `tests/fixture.json` / `tests/fixtures.json`，则做 fixture-only 验证。脚本执行前阻止明显联网行为，子进程使用最小环境、超时、输出截断和 secret 脱敏；网络隔离不可用时安全失败。

输出：

- `verification.json`
- `verification-report.md`

### 阶段 7：技能导出

应用不会自动安装生成的技能。它展示技能包内容，并向用户提供明确操作：

- 安装到 Codex。
- 安装到 Claude Code。
- 打开技能目录。
- 导出压缩包。
- 重新运行验证。
- 编辑或重新生成技能包。

当前导出实现生成受管 `exports/` 下的 `.tar.gz`，归档包含技能目录和 `_mimic-export/manifest.json`，并在存在时附带 `generation-report.json` 与 `verification.json`。导出会过滤临时/敏感运行产物并拒绝 symlink。

## 核心模块

### 录制器

负责 macOS 屏幕采集、录制状态、可选音频采集和权限状态。

### 上下文采集器

负责前台应用、窗口标题、浏览器 URL、终端命令历史、文件事件、剪贴板变化和辅助功能元数据等模块化采集器。

### Python 核心能力模块

负责视频分析 Agent、模型理解、能力发现/能力计划和技能生成，是 Mimic 可以独立封装和复用的核心能力。该模块只通过输入 JSON、会话目录、模型配置、Agent 配置和输出 artifacts/report 与 host 通信，不依赖 React 或 Tauri。

内部建议结构：

- `schemas.py`：Mimic artifacts 的 Pydantic schema。
- `video_analysis/agent.py`：创建并调用 `video-analysis Agent`，让 Agent 完成目标理解、关键动作识别和工作流提取。
- `video_analysis/tools.py`：封装关键帧抽取、OCR、上下文事件读取、视频理解输入准备和 trace 构建等 Agent 工具。
- `task_understanding.py`：维护 `task-model.json` schema、prompt 片段和输出校验，不作为独立线性模型调用入口。
- `capability_discovery.py`：扫描本机 CLI、SDK、MCP 配置、已有 skills 和项目能力。
- `capability_planner.py`：生成、排序和校验 `capability-plan.json`。
- 各功能 Agent 模块直接导入并调用 `openjiuwen`：例如 `video_analysis/agent.py` 直接使用 `openjiuwen.harness.create_deep_agent` 创建 `video-analysis Agent`，后续能力计划和技能生成 Agent 也在各自 `agent.py` 中直接调用 openJiuwen。
- `skill_generation.py`：基于 `DeepAgent` 和 `skill-creator` 生成、读取和校验技能包。

### 能力获取引擎

由 Python 核心能力模块实现，负责本机发现、网络搜索规划、安装建议、生成适配器、权限升级和风险分类。Rust 只负责把受管目录、允许 root、环境摘要和用户确认结果安全传给 Python。

### 技能生成协调器

由 Python 核心能力模块实现，负责准备 Agent 使用 `skill-creator` 所需上下文、通过 `openjiuwen.harness.DeepAgent` 创建和调用 Agent、接收 Agent 生成结果、校验技能目录结构，并尽可能兼容 Codex 和 Claude Code 的技能格式。它不自行实现完整 skill-creator 逻辑。

### 沙盒运行器

负责隔离执行、测试夹具创建、命令调用、输出检查和报告生成。

当前后端验证器只允许固定 `python3` / `node` dry-run 入口或 fixture-only 验证，不开放任意 shell 字符串。普通安装必须依赖 `sandbox` 模式通过，前后端都保留门禁。

### 审查界面

负责向用户展示时间线、任务模型、能力计划、生成文件、权限、安装目标和验证状态。

当前审查界面还展示 Python report、fallback/degradation 说明、DeepAgent/skill-creator runtime 摘要、stdout/stderr 摘要、验证报告路径和历史 session 产物。

## 数据产物

### `session.json`

会话索引，包含录制路径、时间范围、启用的采集器、用户目标描述、应用版本、模型版本和产物路径。

### `trace.json`

按时间排序的观察记录，例如窗口变化、URL 变化、OCR 片段、可见 UI 文本、输入文本、命令、文件变化和剪贴板变化。

### `task-model.json`

语义任务描述，包含目标、输入 schema、输出 schema、前置条件、关键动作、无关动作、边界情况、风险和置信度。

### `capability-plan.json`

候选能力和选定执行计划，包含来源、安装命令、生成代码路径、所需凭据、授权状态、风险和验证策略。

候选能力必须区分复用、建议安装、生成代码、请求授权和拒绝。建议安装不等于执行安装；任何下载、安装或执行外部工具都必须等待用户确认。

### `skill-package/`

生成的技能目录，包含说明、脚本、引用资料、测试、manifest 和 README。

该目录由 Agent 使用 `skill-creator` 生成，Mimic 负责保存、预览、验证、导出和安装确认。

### `verification.json`

机器可读的验证结果，包含测试输入、运行命令、检查的输出、通过或失败状态、错误和修复建议。

### `tool-installation-records/`

用户确认后的能力安装或 adapter 生成记录。每条记录包含 plan id、状态、结构化命令、退出码、脱敏 stdout/stderr、写入位置、失败原因、回滚建议和是否需要审查。

## 用户交互流程

1. 用户打开 Mimic，进入录制页面。
2. 用户选择录制目标或上传已有视频，并选择可选上下文采集器。
3. 应用解释所需权限，并只在必要时请求授权。
4. 用户开始录制并在任意桌面应用中示范任务，或导入已有演示视频。
5. 用户停止录制或完成导入，并可选补充或修改任务目标描述。
6. 应用构建轨迹并展示时间线。
7. 应用提出任务模型，用户可以审查或纠正。
8. 应用创建能力计划。如果需要安装工具、网络获取、凭据或敏感访问，流程暂停并等待确认。
9. 应用调用 Python 核心能力模块准备技能生成上下文，并通过 `openjiuwen.harness.DeepAgent` 让 Agent 使用 `skill-creator` 生成技能包。
10. 应用运行沙盒验证并展示结果。
11. 用户预览生成文件。
12. 用户选择一键安装到 Codex、一键安装到 Claude Code、打开目录、导出、编辑或重新生成。

## 权限和安全模型

Mimic 必须让权限显式且可检查。它不应静默安装工具、传输敏感数据、读取私有资源、使用凭据或发布生成的技能。

授权提示必须说明：

- 将访问什么资源。
- 为什么需要访问。
- 数据是否会离开本机。
- 会安装或生成什么。
- 授权是一次性的还是持久的。
- 如果用户拒绝，是否存在降级路径。

应用必须拒绝需要绕过安全机制、伪造身份、未授权访问数据或违反服务规则的请求。

## 错误处理

流水线应该以可恢复的、分阶段的错误方式失败：

- 缺少 macOS 权限：显示缺少的具体权限以及如何授予。
- 任务模型置信度低：请用户编辑目标、标记关键步骤或提供另一个样本。
- 没有找到安全能力：展示已搜索选项，并询问是否授权安装、凭据或生成适配器代码。
- 安装失败：展示命令、错误、回滚状态和替代方案。
- 生成代码测试失败：展示失败测试，并提供重新生成或手动编辑入口。
- 沙盒验证失败：展示测试夹具、命令、输出差异和修复建议。

## 测试策略

MVP 测试应聚焦阶段边界和产物正确性：

- 数据产物 schema 和校验的单元测试。
- 权限门控和采集器启用逻辑的单元测试。
- Python core 基于示例视频、关键帧和事件流的轨迹构建黄金测试。
- `openjiuwen` 模型适配层、`task-model.json` 和 `capability-plan.json` 的输出契约测试。
- `DeepAgent` 技能生成适配层的 fake Agent / fake skill-creator 测试。
- 技能包快照测试。
- 使用无害本地夹具的沙盒运行器集成测试。
- 覆盖录制控制、权限提示、结果预览、安装按钮和打开目录行为的 UI 测试。

## 任务实施映射

| 阶段 | 对应任务 | 主要交付 |
|---|---|---|
| 工程地基 | Task 01-03 | 前端工程、核心领域类型、会话状态、采集器开关和模型配置状态已落地 |
| 本机边界和桌面壳 | Task 04-06、14-18 | Tauri 命令、受管会话目录、真实录屏/上传、权限中心、受限上下文采集、导出、多会话历史已落地，真实跨版本验收继续进行 |
| 理解链路 | Task 07-08、19-21 | Python core host、`video-analysis Agent` 工具层、`openjiuwen` 契约、任务模型、分析审查和 fallback 已落地 |
| 能力和技能 | Task 09-11、22-24 | Python core 能力发现/计划、用户确认后的 allowlist 安装/adapter 生成、DeepAgent + `skill-creator` 生成链路、真实 dry-run/fixture 验证已落地首版 |
| 分发、清理和验收 | Task 12-13、25 | 安装/导出/打开目录/删除确认、Codex/Claude Code 安装、会话删除、mock e2e 和 QA 手册已落地；真实 GUI/模型/安装验收待人工记录 |

## 设计备注

- 第一版实现应该优先追求本地透明度和可调试性，而不是不可见的自动化。
- 在深入实现 macOS 之前，不应优先投入跨平台抽象。
- 浏览器伴随页面和图示只是设计辅助；产品本身是原生风格的桌面录屏工具。
- 安装到 Codex 和 Claude Code 必须是用户查看内容后的显式按钮操作。
