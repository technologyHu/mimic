# Task 05：录制和视频上传工作区 UI 详细设计

## 目标

实现 Mimic 的第一屏录屏工具体验，同时支持直接上传已有视频。用户看到左侧导航、中间录制/上传会话区域、开始录屏按钮、上传视频按钮、结束并分析按钮、任务目标描述输入框和视频来源状态预览。

## 范围

包含：

- `RecordingWorkspace` 组件。
- `App` 中的基本桌面应用外壳。
- 录制状态展示。
- 任务目标描述输入。
- 录屏开始和结束回调接线。
- 视频上传入口和上传状态展示。
- 录制目标选择入口。
- 模型配置摘要入口。

不包含：

- 录屏底层实现细节。
- 窗口选择器的本机枚举实现。
- 视频转码和格式兼容实现。
- 权限中心。
- 分析结果和技能包生成。

## 前置依赖和输出产物

前置依赖：

- Task 03 已提供会话 reducer、目标描述和采集器状态。
- Task 04 已提供本机命令边界，至少包含视频导入和录制会话接口。

输出产物：

- `RecordingWorkspace` 组件和应用主壳。
- 开始录制、暂停/恢复、结束分析、上传视频、目标描述输入和来源状态展示。
- 对录制来源 `recording` 和上传来源 `upload` 的 UI 测试。

交接给后续任务：

- Task 06 在导航壳中接入权限中心和历史视图。
- Task 07 在用户结束录制或完成上传后消费会话产物。
- Task 08 在同一页面扩展分析审查区域。

## 技术和编程语言选型

- **React 函数组件**：组件无内部业务状态，接收 props 和回调，便于测试。
- **TypeScript Props 类型**：明确组件依赖 `RecordingSession` 和回调函数。
- **原生 HTML 控件**：使用 `button`、`textarea`、`label`，优先保证可访问性和测试稳定性。
- **CSS Grid/Flex**：构建桌面工具式布局，不使用 UI 框架。

## 模块边界

- `RecordingWorkspace.tsx` 只关心录制区展示和用户输入，不知道能力计划、技能包或历史会话。
- `App.tsx` 负责持有 reducer、目标描述状态和导航壳。
- 样式保持在 `styles.css`，不在组件内写内联复杂样式。

## UI 设计

- 左侧固定导航：`Mimic`、录制会话、权限中心、技能库、运行历史。
- 主工作区顶部是操作按钮，符合录屏工具心智。
- 上传视频与开始录屏并列，但视觉上作为次级入口，避免削弱录屏工具主心智。
- 任务目标描述紧贴录制操作，鼓励用户在录制前或录制后补充意图。
- 预览区域使用虚线边框表达“录制画面预览区”，首版不需要真实视频预览。

## 录制交互流程图

```mermaid
sequenceDiagram
  actor U as 用户
  participant UI as RecordingWorkspace
  participant Native as Tauri 录制命令
  participant Store as 会话产物目录

  U->>UI: 选择屏幕/窗口或上传视频
  UI->>Native: list_capture_targets()
  Native-->>UI: 可录制目标列表
  U->>UI: 点击开始录屏
  UI->>Native: start_recording(target, collectors)
  Native->>Store: 创建 session 目录
  Native-->>UI: sessionId + recording status
  U->>UI: 点击结束并分析
  UI->>Native: stop_recording(sessionId)
  Native->>Store: 保存 recording.mov 和 context-events.jsonl
  Native-->>UI: recordingPath + artifact paths
  U->>UI: 或选择本地视频文件
  UI->>Native: import_video(file_path)
  Native->>Store: 复制/校验 source-video.mov
  Native-->>UI: importedVideoPath + artifact paths
```

## 测试策略

- 测试初始界面包含开始录屏按钮、上传视频按钮和任务目标描述输入。
- 测试点击开始录屏后显示 `录制中`。
- 测试选择上传视频后显示上传文件名或 `已导入视频` 状态。
- 组件测试使用用户可见文本和角色选择器，避免依赖 CSS 类名。

## 详细实施设计

### 组件接口

`RecordingWorkspace` 应作为受控组件：

- `session`：决定录制状态和按钮禁用状态。
- `goalDescription`：由父组件持有，方便录制结束时写入 session。
- `onGoalDescriptionChange`：目标描述变化回调。
- `onStartRecording`：开始录制回调。
- `onStopRecording`：结束并分析回调。
- `onUploadVideo`：上传已有视频回调。
- `videoSource`：当前视频来源，可能是录制或上传。
- `captureTarget`：当前屏幕或窗口目标。
- `onSelectCaptureTarget`：选择录制目标。
- `modelConfigSummary`：当前模型配置摘要。

组件内部不创建 session，也不直接调用 reducer。

### 用户流程

1. 用户看到 `开始录屏` 主按钮。
2. 用户也可以点击 `上传视频` 选择已有演示视频。
3. 用户可先填写任务目标描述，也可以录制/上传后再补。
4. 点击开始录屏后，按钮进入禁用状态，预览区显示 `录制中`。
5. 上传视频成功后，预览区显示 `已导入视频` 和文件名。
6. 点击结束并分析或上传后分析，父组件触发分析流程。

Task 16 真实录屏流程接线要求：

1. 用户选择屏幕或窗口。
2. UI 调用本机层列出可录制目标。
3. 用户确认目标后才能开始录制。
4. 开始录制时本机层返回 session id 和录制状态。
5. 录制中 UI 显示计时器、目标名称和采集器健康状态。
6. 结束录制后 UI 显示视频文件已保存和分析队列状态。

Task 16 上传视频流程接线要求：

1. 用户点击上传视频。
2. UI 调用本机层打开文件选择器或接收拖放文件。
3. 本机层校验文件类型和大小。
4. 本机层复制到会话目录并统一命名为 `source-video.mov` 或保留扩展名。
5. UI 显示导入状态，并允许用户填写目标描述后分析。

### 可访问性设计

- 目标描述必须有可访问 label：`任务目标描述`。
- 按钮使用原生 `button`，不要用非语义元素承载点击行为。
- 禁用状态必须使用 `disabled` 属性，而不是只靠样式。
- 预览区状态文字必须是实际文本，方便屏幕阅读器和测试读取。

### 视觉设计

- 主按钮使用高对比强调色。
- 预览区不使用营销式 hero，而是像录屏工具的工作画布。
- 文本尺寸按桌面工具面板设计，不使用大标题占满空间。
- 控件高度稳定，避免录制状态切换时布局跳动。

### 状态边界

- `recording` 时开始按钮禁用。
- 非 `recording` 时结束按钮禁用。
- 已上传视频但未分析时，分析按钮可用。
- 目标描述即使为空也允许开始录制，但结束后分析阶段应提醒补充目标。

### 后续扩展点

- 增加窗口/屏幕选择 segmented control。
- 增加麦克风开关。
- 增加录制计时器。
- 增加真实屏幕预览或录制目标摘要。

### 本机接口设计

UI 需要通过 `native/bridge.ts` 调用：

```ts
type NativeCaptureTarget = {
  id: string;
  kind: "display" | "window";
  title: string;
  appName?: string;
};

type NativeRecordingApi = {
  listCaptureTargets(): Promise<NativeCaptureTarget[]>;
  startRecording(input: StartRecordingInput): Promise<StartRecordingResult>;
  stopRecording(sessionId: string): Promise<StopRecordingResult>;
  importVideo(input: ImportVideoInput): Promise<ImportVideoResult>;
};
```

测试可以 mock 这些接口，但组件设计必须按真实接口接线。

## 风险和约束

- 当前结束按钮必须通过 Tauri 调用真实停止录制流程，并使用本机层返回的录制文件路径进入分析。
- 上传视频必须复制到会话产物目录，不能直接长期引用原路径，避免用户移动原文件后会话失效。
- 录制目标选择暂未实现，`captureTarget` 先保留在数据模型中。
- 移动端不是 MVP，布局优先桌面宽屏。

## 完成标准

- 用户能从第一屏理解这是录屏工具。
- `app.test.tsx` 中录制工作区相关测试通过。
- 开始/结束录制按钮状态符合当前 `session.status`。
- 上传视频后会话能进入与录制视频相同的分析入口。
