# Task 02：核心数据产物类型详细设计

## 目标

定义 Mimic 本地流水线的核心数据产物，让录制会话、上下文采集、轨迹、任务模型、能力计划、技能包和验证结果有稳定类型边界。该任务为后续 UI、流水线、技能生成和 Rust 文件写入提供统一语言。

## 范围

包含：

- `RecordingSession` 会话模型。
- `CollectorStates` 上下文采集器状态。
- `TraceEvent` 时间线事件。
- `TaskModel` 任务语义模型。
- `CapabilityPlan` 和 `CapabilityCandidate` 能力计划。
- `SkillPackage` 和 `SkillFile` 技能包结构。
- `SkillGenerationReport` 技能生成报告。
- `VerificationResult` 验证结果。
- 最小工厂函数。

不包含：

- JSON Schema 校验器。
- 持久化格式迁移。
- 真实 OCR、视频处理或模型推理结果。

## 前置依赖和输出产物

前置依赖：

- Task 01 已建立 TypeScript 工程和测试环境。
- 架构路线图已确定会话产物目录和非 GUI 技能生成目标。

输出产物：

- `apps/desktop-ui/src/core/artifacts.ts` 中的核心类型、联合类型和工厂函数。
- 覆盖默认会话、采集器状态、视频来源和技能包结构的单元测试。
- 产物目录契约：`session.json`、`source-video.mov`、`trace.json`、`task-model.json`、`capability-plan.json`、`generation-report.json`、`skill-package/`、`verification.json`。

交接给后续任务：

- Task 03 使用 `RecordingSession` 和 `CollectorStates` 管理状态。
- Task 04 使用 `SessionArtifacts` 和 `SkillPackage` 做本机文件写入。
- Task 07、Task 09、Task 10、Task 11 分别消费 `TraceEvent`、`CapabilityPlan`、`SkillGenerationReport`/`SkillPackage` 和 `VerificationResult`。

## 技术和编程语言选型

- **TypeScript 类型别名和联合类型**：用于表达有限状态和枚举，例如 `SessionStatus`、`CollectorKey`、`CapabilityKind`。理由是前端、真实采集流水线和模型理解流水线都消费这些类型。
- **纯函数工厂**：例如 `createEmptySession`、`createDefaultCollectors`。理由是便于测试，并避免在模型层依赖 React。
- **ISO 时间字符串**：会话创建时间使用字符串，便于 JSON 序列化和跨语言传递。

## 模块边界

- `apps/desktop-ui/src/core/artifacts.ts` 是领域数据类型的唯一源头。
- 该文件不导入 React、不调用浏览器 API、不访问文件系统。
- 后续 Python core、Rust host wrapper、UI 组件和轻量 TypeScript 适配层都从这里导入或镜像这些类型。

## 数据契约

关键约束：

- `RecordingSession.status` 只能是 `idle`、`recording`、`analyzing`、`ready`、`verification_failed`、`failed`。
- `CollectorStates` 必须包含所有 `CollectorKey`，避免 UI 遍历时缺项。
- `TaskModel.confidence` 使用 `0` 到 `1` 的数字。
- `CapabilityCandidate.kind` 表达能力路径：复用、安装、生成、授权或拒绝。
- `SkillPackage.files` 用相对路径表达文件，不能存绝对路径，避免安装目标混乱。

## 数据模型图

```mermaid
erDiagram
  RecordingSession ||--|| SessionArtifacts : owns
  RecordingSession ||--o{ ContextEvent : collects
  RecordingSession ||--o{ TraceEvent : builds
  RecordingSession ||--|| TaskModel : produces
  TaskModel ||--|| CapabilityPlan : drives
  CapabilityPlan ||--o{ CapabilityCandidate : contains
  TaskModel ||--|| SkillPackage : generates
  SkillPackage ||--o{ SkillFile : contains
  SkillPackage ||--|| VerificationResult : verifies
```

## 测试策略

- 测试默认会话状态和采集器开关。
- 测试示例时间线事件具备可审查字段。
- 后续可扩展测试：所有 `CollectorKey` 都在默认采集器对象中存在。

## 详细实施设计

### 状态模型

`SessionStatus` 应覆盖首版可见流程：

- `idle`：未录制或暂停。
- `recording`：录制中。
- `analyzing`：录制结束后分析中。
- `ready`：技能包或验证结果可查看。
- `verification_failed`：验证失败但可修复。
- `failed`：流程失败且需要用户介入。

状态枚举不直接表达每个细节步骤，例如 OCR、能力搜索、技能生成；这些阶段后续可用单独 `PipelineStage` 扩展，避免 `SessionStatus` 爆炸。

### 真实采集数据模型

需要新增或预留以下类型：

```ts
type CaptureTarget = {
  kind: "display" | "window";
  displayId?: string;
  windowId?: string;
  appBundleId?: string;
  title?: string;
};

type VideoSource =
  | { kind: "recording"; recordingPath: string }
  | { kind: "upload"; originalPath: string; importedPath: string; importedAt: string };

type ContextEvent = {
  id: string;
  timestampMs: number;
  source: "accessibility" | "browser-url" | "file-event" | "clipboard" | "terminal" | "screen";
  summary: string;
  payload: Record<string, unknown>;
  sensitivity: "normal" | "sensitive" | "secret";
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
```

这些类型保证真实录屏、直接上传视频、上下文采集和模型调用不是后补旁路，而是核心数据契约的一部分。

### 采集器模型

每个采集器有两个布尔字段：

- `enabled`：用户是否希望采集。
- `authorized`：系统是否已经获得权限。

这两个字段必须分开。用户关闭采集器不等于撤销系统权限；系统有权限也不代表该会话会采集对应数据。

### 产物路径模型

`SessionArtifacts` 的路径都允许为 `null`，因为各产物分阶段生成：

- 录制前所有路径为空。
- 停止录制后才有 `recordingPath`。
- 分析后才有 `tracePath` 和 `taskModelPath`。
- 能力获取后才有 `capabilityPlanPath`。
- 技能生成后才有 `generationReportPath`。
- 生成后才有 `skillPackagePath`。
- 验证后才有 `verificationPath`。

### 能力候选模型

`CapabilityCandidate` 的 `selected` 字段只表示当前推荐路径，不表示已经执行。外部安装、凭据授权和生成代码都需要后续显式确认。

`trustLevel` 只做首版粗粒度风险表达：

- `high`：本机已有或官方来源。
- `medium`：生成代码或用户授权能力。
- `low`：低可信来源或待审查能力。

### 技能包模型

`SkillPackage.files` 采用内存中的 `{ path, content }` 列表，原因：

- 前端可以直接预览。
- Rust 可以直接反序列化写入磁盘。
- Python core 可以输出同构的 `SkillPackageSummary` 和文件清单。
- 后续导出 zip 或安装目标目录都能复用同一结构。

### 验证结果模型

`VerificationResult` 既面向机器，也面向用户：

- `status` 用于 UI 状态。
- `command` 记录执行动作。
- `testInput` 记录本次验证使用的输入项。
- `executionResult` 记录执行阶段、摘要和日志；首版可以是 `not_run`，为后续真实沙盒执行预留。
- `checkedOutputs` 记录检查了哪些产物。
- `reportArtifacts` 记录 `verification.json` 和 `verification-report.md` 产物路径契约。
- `message` 可直接展示。
- `suggestions` 给出下一步修复建议。

### 产物目录契约

每个会话必须对应一个本地目录：

```text
sessions/<session-id>/
  session.json
  source-video.mov
  context-events.jsonl
  trace.json
  task-model.json
  capability-plan.json
  skill-package/
  verification.json
```

`SessionArtifacts` 的路径应指向这些真实产物，而不是仅作为 UI 展示字段。

## 风险和约束

- 类型一旦被 UI 和 Rust 命令消费，字段改名会影响面广，后续变更要通过迁移或兼容层处理。
- 当前 `createdAt` 在测试中使用固定时间，避免快照或断言不稳定。
- `CapabilityKind` 中的 `install` 首版可能只在计划层展示，不一定真实安装；命名仍需保留。

## 完成标准

- `apps/desktop-ui/src/core/artifacts.ts` 提供所有核心类型和工厂函数。
- `artifacts.test.ts` 通过。
- 后续任务不需要重复定义领域类型。
