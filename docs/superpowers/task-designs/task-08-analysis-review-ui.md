# Task 08：分析状态、时间线和任务模型 UI 详细设计

## 目标

把录制结束后的分析结果接入 UI：用户结束录屏后看到分析结果、任务目标、置信度和时间线事件，并能进入技能包生成动作。该任务是从“录屏工具”过渡到“技能生成”的关键体验。

## 范围

包含：

- `ReviewTimeline` 组件。
- 录制结束后触发真实分析流水线。
- 在录制页面展示任务模型和时间线。
- 显示 `生成技能包` 入口。

不包含：

- 深度结构化任务模型编辑器。
- 自动修复低置信度任务模型。
- 能力计划详细展示。
- 技能包预览。

## 前置依赖和输出产物

前置依赖：

- Task 05 已提供录制/上传工作区和“结束并分析”入口。
- Task 07 已提供 `TraceEvent[]`、`TaskModel`、模型证据和错误类型。

输出产物：

- `ReviewTimeline`、`TaskModelSummary` 和分析状态展示。
- 低置信度提示、重新分析入口和轻量目标/关键动作修正入口。
- 进入能力计划生成的明确动作。

交接给后续任务：

- Task 09 使用用户确认或修正后的 `TaskModel`。
- Task 10 使用审查后的任务模型和证据引用生成技能上下文。

## 技术和编程语言选型

- **React 状态组合**：`trace` 和 `task` 放在 `App` 层，方便后续传给技能包生成。
- **TypeScript 类型复用**：组件接收 `TraceEvent[]` 和 `TaskModel`。
- **有序列表 UI**：时间线用 `ol` 表达顺序，符合审查语义。

## 模块边界

- `ReviewTimeline` 是展示组件，不触发分析。
- `App.analyzeRecording` 负责调用 Tauri/Rust host，触发 Python core `analyze-video` 并读取 `trace.json` 和 `task-model.json`；Task 09 再接入 Python core `plan-capabilities`。
- `RecordingWorkspace` 不知道分析结果，保持录制职责单一。

## 分析审查流程图

```mermaid
flowchart TB
  Stop["结束录屏"]
  Build["构建 trace.json"]
  Model["调用 Python core / openjiuwen Model"]
  Review["展示任务模型、置信度、证据"]
  Edit{"用户是否修正？"}
  Cap["生成能力计划"]
  Skill["生成技能包"]

  Stop --> Build --> Model --> Review --> Edit
  Edit -- "是" --> Model
  Edit -- "否" --> Cap --> Skill
```

## 数据契约

- `trace` 为空时不应渲染时间线项。
- `task.confidence` 以百分比展示，来源仍保持 `0` 到 `1`。
- 只有存在 `task` 时才显示 `生成技能包` 按钮。

## 测试策略

- 输入目标描述、开始录屏、结束并分析后，断言出现 `分析结果`。
- 断言用户目标描述出现在分析结果中。
- 覆盖没有目标描述时显示 `未命名任务` 的测试。

## 详细实施设计

### 状态编排

`App` 在结束录制时启动异步分析：

1. dispatch `stopRecording`。
2. 调用本机层停止录制并保存视频。
3. 调用 Tauri/Rust host 触发 Python core `analyze-video`。
4. Python core 在内部创建 `video-analysis Agent`，让 Agent 调用关键帧、OCR、上下文读取、视频理解和 trace 工具。
5. 调用 `acquire_capabilities(task_model)`。
6. 把 `trace`、`task`、`workflow`、`capabilityPlan` 保存到 React state，并记录产物路径。

### ReviewTimeline 结构

组件展示：

- 标题：`分析结果`。
- 任务目标。
- 置信度百分比。
- 时间线事件列表。
- 工作流步骤列表。
- 模型供应商、模型名称和 prompt 版本。
- 关键证据入口，例如关键帧、OCR、URL 或文件事件。

首版不展示输入、输出、风险等所有任务模型字段，避免结果区过载；后续可以增加详情面板。

### 生成技能包入口

`生成技能包` 按钮只有在 `task` 存在时显示。这样用户不会在没有任务模型时生成空技能。

### 用户纠错预留

本任务实现轻量修正入口，并为更完整的结构化编辑器保留状态边界：

- `TaskModel` 在 `App` state 中独立保存。
- 后续可以把 `ReviewTimeline` 改成可编辑表单。
- 编辑后重新生成 `CapabilityPlan`。

### 低置信度策略

首版就应加入：

- 低于阈值时显示警告。
- 要求用户补充目标描述。
- 要求用户标记关键片段。

### 测试边界

组件测试不应该依赖真实模型输出；应使用 fake provider 返回固定 `TaskModel`，断言分析结果、模型信息和证据入口出现。

## 风险和约束

- 模型调用是异步，需要 loading、失败、重试和配置错误状态。
- 时间线事件必须来自真实采集产物或测试 fake provider，UI 不应硬编码示例事件作为生产路径。
- 后续低置信度时应阻止或提醒用户直接生成技能。

## 完成标准

- 录制结束后 UI 能展示分析结果。
- `app.test.tsx` 中分析 UI 测试通过。
- `task` 和 `trace` 可以被后续技能包生成复用。
