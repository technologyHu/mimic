# Mimic 任务详细设计索引

本目录为 Mimic 的实施任务提供对应详细设计。Task 01-13 覆盖首轮可演示闭环；Task 14-18、22-25 覆盖真实 MVP 补强、验收和打包；Task 19-21 覆盖 Python core + `openjiuwen` 重构基础。当前 Task 01-25 均已有设计文档，其中 Task 14-24 已落地首版或可测试切片，Task 25 已具备 mock e2e 和真实 macOS QA 验收入口。

## 任务设计

1. [Task 01：项目脚手架和测试环境](./task-01-project-scaffold.md)
2. [Task 02：核心数据产物类型](./task-02-artifact-models.md)
3. [Task 03：会话状态管理和权限开关](./task-03-session-state.md)
4. [Task 04：Tauri 本机命令、技能包文件操作和会话产物存储](./task-04-tauri-file-commands.md)
5. [Task 05：录制和视频上传工作区 UI](./task-05-recording-workspace-ui.md)
6. [Task 06：权限中心、模型配置和会话历史](./task-06-permissions-history.md)
7. [Task 07：轨迹构建和任务模型流水线](./task-07-trace-task-pipeline.md)
8. [Task 08：UI 串联分析状态、时间线和任务模型](./task-08-analysis-review-ui.md)
9. [Task 09：能力获取计划](./task-09-capability-plan.md)
10. [Task 10：Python core 基于 DeepAgent 生成技能包和内容预览](./task-10-skill-package-preview.md)
11. [Task 11：沙盒验证结果](./task-11-verification-result.md)
12. [Task 12：安装、打开目录和导出入口的用户确认](./task-12-action-confirmations.md)
13. [Task 13：Codex / Claude Code 安装目标和会话删除](./task-13-install-delete.md)
14. [Task 14：技能包导出](./task-14-skill-package-export.md)
15. [Task 15：多会话历史持久化、重新验证和重新生成](./task-15-session-history-regeneration.md)
16. [Task 16：真实 macOS 录屏和视频上传导入](./task-16-real-recording-video-import.md)
17. [Task 17：真实 macOS 权限中心](./task-17-real-permission-center.md)
18. [Task 18：真实上下文采集器](./task-18-real-context-collector.md)
19. [Task 19：Python core host 边界](./task-19-python-core-host-boundary.md)
20. [Task 20：video-analysis Agent 工具层、关键帧、OCR 和时间线融合](./task-20-python-core-video-analysis.md)
21. [Task 21：基于 openjiuwen 的 video-analysis Agent 理解和工作流提取](./task-21-openjiuwen-task-understanding.md)
22. [Task 22：DeepAgent 驱动的能力发现、获取和生成](./task-22-python-core-capability-plan.md)
23. [Task 23：DeepAgent 产品化和 skill-creator 生成链路](./task-23-deepagent-skill-generation.md)
24. [Task 24：真实沙盒验证执行](./task-24-real-sandbox-verification.md)
25. [Task 25：端到端验收、真实 macOS 冒烟测试和打包](./task-25-e2e-acceptance-packaging.md)

## 剩余验收与后续增强整理

| 任务 | 状态 | 设计文档 | 说明 |
|---|---|---|---|
| Task 14 | 已完成可测试切片 | [task-14-skill-package-export.md](./task-14-skill-package-export.md) | Rust host 已支持受管技能包导出归档、路径边界校验、敏感/临时文件过滤和打开导出目录；UI 已有真实导出入口、确认面板和状态反馈。 |
| Task 15 | 完成首版，已优化历史加载可靠性 | [task-15-session-history-regeneration.md](./task-15-session-history-regeneration.md) | 多会话历史、重新验证、重新生成、删除清理、列表上限和损坏可选 artifact 部分加载已落地。 |
| Task 16 | 基本完成，待实机验收/增强 | [task-16-real-recording-video-import.md](./task-16-real-recording-video-import.md) | 已接真实录屏和上传导入，剩余跨版本实机验收、权限联动和回归补强。 |
| Task 17 | 完成首版 | [task-17-real-permission-center.md](./task-17-real-permission-center.md) | 真实 macOS 权限状态查询、结构化权限报告、前端权限映射、授权/降级说明和测试覆盖已落地；剩余浏览器 URL、文件事件、终端历史等采集器增强。 |
| Task 18 | 完成首版 | [task-18-real-context-collector.md](./task-18-real-context-collector.md) | 真实上下文采集器、`context-events.jsonl`、文件 watcher、剪贴板摘要、终端显式导入和前端事件追加已落地。 |
| Task 22 | 完成首版 | [task-22-python-core-capability-plan.md](./task-22-python-core-capability-plan.md) | Python core 能力发现/计划、DeepAgent 契约、acquire preview、Rust/UI 确认执行层已落地。 |
| Task 23 | 完成首版 | [task-23-deepagent-skill-generation.md](./task-23-deepagent-skill-generation.md) | Python CLI 已支持 `--runtime deepagent`，Rust host wrapper 已放行 DeepAgent runtime config，并通过 fake DeepAgent 测试验证 skill-creator 生成链路。 |
| Task 24 | 完成首版 | [task-24-real-sandbox-verification.md](./task-24-real-sandbox-verification.md) | 真实沙盒 dry-run/fixture 验证、报告产物、网络隔离失败降级、secret 脱敏和安装门禁已落地。 |
| Task 25 | 可验收准备完成，真实 GUI/模型/安装待人工执行 | [task-25-e2e-acceptance-packaging.md](./task-25-e2e-acceptance-packaging.md) | 已补齐端到端验收设计、mock macOS 冒烟脚本、QA 手册、bundle 元数据和 debug 签名入口；真实 `.app` 完整核心流程需在具备样例视频、模型 key、权限和安装目标后执行并记录。 |

## 任务依赖链

当前编号顺序已压平为 Task 01 到 Task 25。职责边界调整为：Task 01 建立 Python core 目录和 pytest 入口，Task 19 建立 Rust 调用 Python core 的通用进程边界和 fake CLI 测试，Task 20/21 把视频分析改为 `video-analysis Agent` 和工具层，Task 22 把能力发现、能力计划、用户确认后的下载/安装/生成执行收敛到 Python core + Rust allowlist 执行层，Task 23 基于 `openjiuwen.harness.DeepAgent` 和 `skill-creator` 实现产品 skill 生成。这样可以让本机边界先稳定，再逐步接入基于 `openjiuwen` 的真实模型和 Agent 逻辑。

```mermaid
flowchart LR
  T01["Task 01<br/>工程脚手架"]
  T02["Task 02<br/>核心类型"]
  T03["Task 03<br/>状态管理"]
  T04["Task 04<br/>Tauri/产物存储"]
  T05["Task 05<br/>录制/上传 UI"]
  T06["Task 06<br/>权限/模型/历史"]
  T07["Task 07<br/>video-analysis Agent 流水线"]
  T08["Task 08<br/>分析审查 UI"]
  T09["Task 09<br/>Python core 能力计划"]
  T10["Task 10<br/>DeepAgent<br/>skill-creator 技能生成"]
  T11["Task 11<br/>沙盒验证"]
  T12["Task 12<br/>确认动作"]
  T13["Task 13<br/>安装/删除"]
  T14["Task 14<br/>技能包导出"]
  T15["Task 15<br/>历史/重新生成"]
  T16["Task 16<br/>真实录屏/上传导入"]
  T17["Task 17<br/>真实权限中心"]
  T18["Task 18<br/>上下文采集器"]
  T19["Task 19<br/>Python core host 边界"]
  T20["Task 20<br/>video-analysis Agent 工具层"]
  T21["Task 21<br/>Agent 理解/工作流"]
  T22["Task 22<br/>能力发现/获取/生成"]
  T23["Task 23<br/>DeepAgent 产品化"]
  T24["Task 24<br/>沙盒验证"]
  T25["Task 25<br/>验收/打包"]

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
  T13 --> T14 --> T15
  T04 --> T16
  T05 --> T16
  T16 --> T17 --> T18
  T04 --> T19
  T16 --> T20
  T18 --> T20
  T19 --> T20 --> T21 --> T22 --> T23 --> T24 --> T25
  T10 --> T23
```

## 任务交付矩阵

| 任务 | 主要输入 | 主要输出 | 交接给 |
|---|---|---|---|
| Task 01 | 空仓库或现有仓库 | 可运行前端工程、测试脚本、目录约定 | Task 02、Task 03 |
| Task 02 | 产品规格、路线图 | 核心 TypeScript 领域类型和工厂函数 | 所有后续任务 |
| Task 03 | 核心类型 | 会话 reducer、权限开关、模型配置状态 | Task 05、Task 06、Task 08 |
| Task 04 | 核心类型、Tauri 约定 | 会话目录、视频导入、技能包写入、本机命令边界 | Task 05、Task 07、Task 10、Task 13 |
| Task 05 | 状态管理、本机命令边界 | 录制/上传工作区和目标描述入口 | Task 07、Task 08 |
| Task 06 | 状态管理、本机命令边界 | 权限中心、模型配置、会话历史入口 | Task 07、Task 13 |
| Task 07 | 会话产物、模型配置、授权摘要 | Python core 生成的 `trace.json`、`task-model.json`、`video-analysis Agent` 契约 | Task 08、Task 09 |
| Task 08 | `TraceEvent[]`、`TaskModel` | 分析审查 UI、用户确认后的任务模型 | Task 09、Task 10 |
| Task 09 | 审查后的 `TaskModel`、环境能力上下文 | Python core 生成的 `capability-plan.json`、授权/拒绝候选 | Task 10、Task 12 |
| Task 10 | 任务模型、能力计划、授权摘要 | Python core 基于 `openjiuwen.harness.DeepAgent` 驱动 Agent 使用 `skill-creator` 生成的 `skill-package/` 和预览 | Task 11、Task 12 |
| Task 11 | `skill-package/`、验证策略 | `verification.json`、`verification-report.md` | Task 12 |
| Task 12 | 技能包、验证结果、安装目标 | 高影响动作确认流 | Task 13 |
| Task 13 | 已确认动作、目标路径、会话目录 | Codex/Claude Code 安装结果、会话删除结果 | 运行历史和用户 |
| Task 14 | 技能包目录、验证报告、安装目标 | 可迁移技能包归档 | Task 15、用户分发 |
| Task 15 | 会话目录、历史索引、技能包、验证报告 | 多会话历史、重新验证和重新生成入口 | Task 16、Task 25 |
| Task 16 | Task 04 本机命令边界、Task 05 录制/上传 UI | 真实 `source-video.*`、`videoSource.kind`、录屏/上传 session 生命周期 | Task 20、Task 21 |
| Task 17 | Task 06 权限 UI、Task 16 录屏/导入状态 | 真实 macOS 权限状态、授权引导和失败恢复 | Task 18、Task 20 |
| Task 18 | Task 17 权限状态、Task 04 本机命令边界 | 真实 `context-events.jsonl` 和上下文采集生命周期 | Task 20、Task 21 |
| Task 19 | Tauri 命令边界、Python core CLI 约定 | 通用 Rust Python host、安全路径、report envelope | Task 20、Task 21、Task 22、Task 23 |
| Task 20 | 真实或 fixture 视频、上下文事件、模型配置 | `video-analysis Agent` 工具层、`keyframes/`、`ocr-report.json`、`trace.json` | Task 21、Task 08 |
| Task 21 | Task 20 工具层、`trace.json`、关键帧、OCR、模型配置 | 基于 `openjiuwen.harness.DeepAgent` 的 `task-model.json` 和 `workflow` | Task 22、Task 08 |
| Task 22 | 审查后的任务模型、环境 roots、授权选项、Agent/model 配置、用户确认 | DeepAgent 生成并经 Mimic 校验的 `requiredCapabilities`、`capability-discovery.json`、`capability-plan.json`、`capability-acquisition-plan.json`、`capability-acquisition-report.json` | Task 23 |
| Task 23 | 任务模型、能力计划、Agent/model 配置、skill roots | DeepAgent + skill-creator 生成的 `skill-package/` 和 `generation-report.json` | Task 24、Task 12 |
| Task 24 | `skill-package/`、验证策略、已获取能力 | 真实沙盒验证结果和报告 | Task 25、Task 12 |
| Task 25 | Task 14-24 产物、真实 macOS 环境 | 端到端验收记录、冒烟测试结果和打包应用 | 发布/用户验收 |
 
## 全局技术原则

- 文档、界面文案和用户可见错误默认使用中文。
- 产品体验以录屏工具为主，不把用户第一屏做成开发 IDE。
- TypeScript 负责前端领域模型、状态流、UI、模型配置界面、用户确认和采集/理解结果审查。
- Rust 负责真实 macOS 本机能力，包括 ScreenCaptureKit 录屏、本地视频导入、Accessibility API、浏览器 URL 采集桥接、FSEvents、剪贴板采集、文件系统、安全路径校验、Python 进程托管和技能安装目标。
- Python core 负责 `video-analysis Agent`、模型理解、能力发现/能力计划和技能生成，并作为相对独立 package 通过输入 JSON、会话目录、模型/Agent 配置和输出 artifacts/report 与 Rust host 通信。
- 大模型调用必须基于 `openjiuwen.core.foundation.llm`；Agent 创建和调用必须基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent`。
- 所有涉及权限、安装、凭据、敏感访问和删除的动作必须有显式确认。
- 首版就要面向真实录屏、直接上传视频、OCR、多模态/视频理解模型和 macOS 上下文采集；测试可以使用 mock，但架构和接口必须围绕真实实现设计。
- 能力获取完成后，技能生成必须由 Python core 基于 `DeepAgent` 驱动 Agent 以使用 Anthropic `skill-creator` 技能的方式完成；Mimic 负责准备结构化上下文和产物输入，Agent 负责调用该技能并产出符合规范的技能目录。

## 编号顺序审计

| 顺序 | 结论 | 原因 |
|---|---|---|
| Task 01 -> Task 03 | 保持 | 先建立工程、领域类型和状态流，后续 UI、Rust 和 Python 都依赖这些契约。 |
| Task 04 提前于 Task 05 | 保持 | 录制/上传 UI 需要本机命令边界；Task 04 只提供边界和 fake 调用，不要求真实 Agent 生成。 |
| Task 06 在 Task 07 前 | 保持 | 模型配置和授权摘要必须先存在，轨迹/模型调用才能判断哪些数据允许上传。 |
| Task 08 在 Task 09 前 | 保持 | 能力计划应基于用户审查或修正后的任务模型。 |
| Task 10 在 Task 09 后 | 保持 | Python core 的 DeepAgent 技能生成需要 `task-model.json`、`capability-plan.json`、授权摘要和验证策略作为完整输入。 |
| Task 11 -> Task 13 | 保持 | 先验证，再确认高影响动作，最后执行安装/删除。 |

## 全局架构约束

```mermaid
flowchart LR
  UI["React UI"]
  Native["Tauri/Rust 本机桥"]
  Capture["ScreenCaptureKit"]
  Context["AX / URL / FSEvents / Clipboard"]
  PyCore["Python Core"]
  OpenJiuwen["openjiuwen<br/>Model + DeepAgent"]
  Skill["Skill Package"]

  UI --> Native
  Native --> Capture
  Native --> Context
  Capture --> PyCore
  Context --> PyCore
  PyCore --> OpenJiuwen
  OpenJiuwen --> Skill
```

所有任务都必须围绕这条真实链路设计：

1. UI 发起录制、视频上传和授权。
2. Rust 调用 macOS 能力采集真实数据。
3. 产物存储层保存录制或上传的视频、事件、OCR、轨迹和模型结果。
4. Python core 根据前端或配置文件中的模型配置调用 `openjiuwen.core.foundation.llm`，生成 `trace.json` 和 `task-model.json`。
5. Python core 生成能力计划，并基于结构化产物执行技能生成；验证、导出和安装继续基于本地技能目录执行。
6. 技能生成阶段由 Python core 通过 `DeepAgent` 驱动 Agent 使用 `skill-creator` 技能生成目录，而不是由 Mimic 自由拼装目录。
