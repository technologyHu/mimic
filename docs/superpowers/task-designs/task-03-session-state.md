# Task 03：会话状态管理和权限开关详细设计

## 目标

实现录制会话的状态变更核心：开始录制、暂停/恢复、结束录制、保存录制路径、保存目标描述，以及独立启用或授权上下文采集器。该任务为录屏工具式 UI 提供可预测状态流。

## 范围

包含：

- `sessionReducer`。
- 会话状态切换动作。
- 采集器启用和授权动作。
- 模型配置选择状态。
- 真实采集管线状态。

不包含：

- React Context 或全局状态库。
- 直接发起 macOS 权限请求。
- 会话持久化。
- 删除会话。

## 前置依赖和输出产物

前置依赖：

- Task 02 已定义 `RecordingSession`、`CollectorStates`、`ModelConfig` 和会话状态枚举。

输出产物：

- `apps/desktop-ui/src/core/sessionStore.ts` 中的 `sessionReducer`、`SessionAction` 和默认状态创建函数。
- 会话状态转移、采集器启用/授权、模型配置选择的单元测试。

交接给后续任务：

- Task 05 使用 reducer 驱动录制、暂停、恢复、上传、结束分析等 UI 状态。
- Task 06 使用采集器和模型配置状态渲染权限中心。
- Task 08 使用分析状态控制时间线和任务模型展示。

## 技术和编程语言选型

- **TypeScript discriminated union**：用 `SessionAction` 表达所有允许的状态变更，避免任意字符串动作。
- **Reducer 模式**：选择 `useReducer` 兼容的纯函数，而不是引入 Redux/Zustand。理由是当前状态规模可控，纯函数更容易单测。
- **不可变更新**：返回新对象，避免 React 状态更新不可见。

## 模块边界

- `apps/desktop-ui/src/core/sessionStore.ts` 只处理状态变更，不处理 UI 文案和副作用。
- Reducer 不访问本地文件、Tauri 命令或模型服务。
- 权限开关只是用户意图状态，真实授权状态由后续本机能力更新。

## 数据契约

动作设计：

- `startRecording`：状态变为 `recording`。
- `pauseRecording`：状态暂回 `idle`，首版用于 UI 表达暂停，不代表会话结束。
- `resumeRecording`：状态变回 `recording`。
- `stopRecording`：写入 `recordingPath` 和 `goalDescription`，状态变为 `analyzing`。
- `setCollectorEnabled`：只改变采集器启用状态。
- `setCollectorAuthorized`：只改变采集器授权状态。
- `setStatus`：提供受控状态覆盖入口，供后续流水线结果使用。

## 状态流程图

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> recording: startRecording + permissions ok
  idle --> failed: permission missing
  recording --> idle: pauseRecording
  idle --> recording: resumeRecording
  recording --> analyzing: stopRecording
  analyzing --> ready: task model + skill package ready
  analyzing --> failed: model or capture error
  ready --> verification_failed: verification failed
  verification_failed --> ready: repair and verify
```

## 测试策略

- 测试开始录制状态。
- 测试结束录制写入目标描述和录制路径。
- 测试采集器开关互不影响。
- 后续可扩展测试：未知动作在 TypeScript 层不可构造。

## 详细实施设计

### Reducer 设计原则

`sessionReducer` 必须保持纯函数：

- 输入相同 session 和 action，输出必须相同。
- 不读取时间。
- 不访问文件系统。
- 不调用 Tauri。
- 不发起模型请求。

这样它可以被 React UI、测试和未来持久化恢复逻辑共同复用。

### 动作粒度

动作设计要贴近用户行为，而不是内部实现细节：

- `startRecording` 对应用户点击开始录屏。
- `stopRecording` 对应用户点击结束并分析。
- `setCollectorEnabled` 对应用户开关采集器。
- `setCollectorAuthorized` 对应系统收到授权结果。

不要在本任务加入 `runOcr`、`searchCapability` 这类内部流水线动作；这些应该由后续 pipeline 状态管理扩展。

真实采集相关动作需要在本任务预留：

- `setCaptureTarget`：保存屏幕或窗口目标。
- `setModelConfig`：选择当前模型配置。
- `setPermissionState`：更新 macOS 权限结果。
- `appendContextEvent`：采集器推送上下文事件时写入 session 派生状态或事件缓存。

### 不可变更新策略

更新嵌套采集器状态时必须复制：

- 顶层 `session`。
- `collectors` 对象。
- 目标 collector 对象。

这样 React 能可靠触发重新渲染，也避免测试中出现共享对象污染。

### 状态转移表

| 当前状态 | 动作 | 下一状态 | 说明 |
| --- | --- | --- | --- |
| `idle` | `startRecording` | `recording` | 开始录制 |
| `recording` | `pauseRecording` | `idle` | 首版用 idle 表示暂停 |
| `idle` | `resumeRecording` | `recording` | 恢复录制 |
| `recording` | `stopRecording` | `analyzing` | 写入录制路径和目标描述 |
| 任意 | `setStatus` | 指定状态 | 供流水线结果覆盖 |

真实录制状态还需要区分：

| 当前状态 | 动作 | 下一状态 | 说明 |
| --- | --- | --- | --- |
| `idle` | 权限不足 | `failed` 或保持 `idle` | UI 展示缺失权限 |
| `recording` | 采集器部分失败 | `recording` | 会话继续，记录 collector error |
| `analyzing` | 模型调用失败 | `failed` | 展示模型配置或凭据错误 |

### 后续扩展点

- 如果需要精确暂停态，新增 `paused`，并更新 UI 按钮文案。
- 如果要持久化 reducer 历史，可以把 action 记录为事件日志。
- 如果需要撤销/重做，可以基于 reducer 输入输出快照实现。

### 模型配置状态

会话必须记录 `modelConfigId`。原因：

- 同一录屏用不同模型重新分析时，需要知道结果来源。
- 用户可以在前端切换模型供应商或从配置文件读取。
- `task-model.json` 需要记录模型名称、供应商和 prompt 版本，方便审计。

## 风险和约束

- `pauseRecording` 当前映射到 `idle` 是 MVP 简化；如果后续要区分暂停态，应新增 `paused` 状态。
- `stopRecording` 直接进入 `analyzing`，后续真实录屏失败时需要补错误动作。
- 授权状态和启用状态必须分开，否则用户关闭采集器后可能误解权限被撤销。

## 完成标准

- `sessionStore.test.ts` 通过。
- UI 可以通过 reducer 驱动录制状态和权限中心。
- 状态变更不包含副作用。
