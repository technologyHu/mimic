# Task 07：video-analysis Agent 轨迹和任务模型流水线详细设计

## 目标

建立 Python core 分析流水线骨架：把 macOS 录屏或用户直接上传的视频、关键帧、OCR、辅助功能事件、浏览器 URL、文件事件和剪贴板事件交给 `video-analysis Agent` 处理。Agent 负责理解任务目标、识别关键动作、过滤无关动作并提取可复用工作流；关键帧抽取、OCR、上下文读取、视频理解和 trace 构建作为 Agent 工具。测试中可以使用 fake `DeepAgent` / fake `openjiuwen` Model，但生产接口必须面向真实 `openjiuwen` Agent。

## 范围

包含：

- Python core `analyze-video` 命令。
- 视频关键帧、OCR、trace 构建工具。
- `video-analysis Agent` 入口和工具注册契约。
- 事件类型推断。
- 任务置信度基础规则。
- `openjiuwen` 模型配置适配、`DeepAgent` 适配和 `TaskModel` 契约。
- 录制视频和上传视频的统一输入抽象。

不包含：

- 用户编辑任务模型。
- 能力计划。
- 技能生成。

## 前置依赖和输出产物

前置依赖：

- Task 02 已定义 `TraceEvent`、`TaskModel`、`VideoSource` 和 `ModelConfig`。
- Task 04 已提供会话产物目录、视频导入和上下文事件文件边界。
- Task 06 已提供模型配置、采集器授权摘要和上传许可。

输出产物：

- `python/mimic_core/video_analysis/agent.py`、`python/mimic_core/video_analysis/tools.py` 和 `python/mimic_core/task_understanding.py`。
- `trace.json`、`ocr-report.json`、`task-model.json`、`video-analysis-report.json`。
- fake `DeepAgent` / fake `openjiuwen` Model 单测和至少一个示例事件流黄金测试。
- Rust/Tauri Python host wrapper 的命令参数、路径安全和 report 读取测试。

交接给后续任务：

- Task 08 展示 `TraceEvent[]`、`TaskModel`、`workflow` 和模型证据。
- Task 09 使用审查后的 `TaskModel` 生成能力计划。
- Task 10 将 `task-model.json` 作为 Python core DeepAgent skill-creator 上下文输入。

## 技术和编程语言选型

- **Python core 编排层**：video-analysis Agent、工具注册、trace 构建、模型理解和 schema 校验在 Python 中实现。
- **Rust 本机边界**：录屏、导入视频、受管 session 目录、安全路径和 Python 进程托管由 Rust 实现。
- **openjiuwen Agent 接口**：生产环境通过 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建 Agent，底层模型来自 `openjiuwen.core.foundation.llm.Model` / `init_model`。
- **领域类型复用**：返回 `TraceEvent[]`、`TaskModel` 和 `workflow`，保持和后续真实模型结果兼容。

## 模块边界

- Python core 不依赖 React 和 Tauri，只通过输入 JSON、会话目录、模型/Agent 配置和输出 artifacts/report 通信。
- Rust 不实现模型推理、Agent 工具逻辑或能力计划，只负责 host 边界。
- TypeScript 不实现真实模型 provider，只保留 UI、状态、类型映射和 invoke wrapper。
- `analyze-video` 生成 trace 和 task model，不处理能力计划。

## 流水线架构图

```mermaid
flowchart LR
  Video["source-video.mov"]
  Context["context-events.jsonl"]
  Config["ModelConfig"]
  Agent["video-analysis Agent"]
  Tools["video tools"]
  Keyframes["keyframes/"]
  OCR["ocr-report.json"]
  Trace["trace.json"]
  Task["task-model.json + workflow"]

  Config --> Agent
  Video --> Tools
  Context --> Tools
  Agent --> Tools
  Tools --> Keyframes
  Tools --> OCR
  Tools --> Trace
  Agent --> Task
```

## 数据契约

- Python core trace 构建输入是视频预处理产物、`context-events.jsonl` 和用户目标摘要，输出必须按 `timestampMs` 升序。
- `TraceEvent.kind` 通过中文关键词和来源类型推断，首版支持 `command`、`url`、`file`、`clipboard`、`input`、`ocr`、`window`。
- `TaskModel.workflow` 必须把关键动作组织为可复用步骤，并为每步保留 evidence refs。
- 目标描述缺失时 Agent 可以输出 `未命名任务`，但必须降低置信度并在 `risks` 中说明。

## 测试策略

- 输入乱序观察记录，断言输出按时间排序。
- fake Agent 调用工具后，断言任务目标、关键动作、工作流和置信度。
- 覆盖低置信度测试：空目标或空时间线时 `risks` 不为空。
- fake `DeepAgent` 返回无效 JSON 时，断言写入可读失败 report。
- Rust host wrapper 测试路径越界、超时和 stderr 摘要。

## 详细实施设计

### 输入抽象

真实 `Observation` 应包含：

- `timestampMs`
- `source`
- `summary`
- `payload`
- `evidence`

Observation 来自真实采集器：OCR 文本、窗口标题、URL、命令、文件事件、鼠标键盘观察、剪贴板变化和模型识别证据。输出统一为 `TraceEvent`。

### Agent 工具

`video-analysis Agent` 可调用：

1. `extract_keyframes`：从受管视频抽取稳定命名的关键帧。
2. `run_ocr`：对关键帧执行 OCR，并按授权摘要或脱敏。
3. `read_context_events`：读取用户授权的上下文事件。
4. `understand_video`：根据模型配置处理视频或关键帧观察。
5. `build_trace`：融合视频观察、OCR、上下文事件和用户目标。
6. `write_task_model`：写入并校验结构化 `task-model.json`。

所有工具都必须先执行 session path 校验和上传/上下文授权裁剪。Agent 不能直接读取任意路径。

### Trace 构建规则

Python core trace 构建职责：

1. 复制输入数组，避免修改调用方数据。
2. 按 `timestampMs` 升序排序。
3. 分配稳定 ID，例如 `trace-1`。
4. 根据摘要和来源推断事件类型。
5. 把摘要复制到 `detail`，方便 UI 展示。

trace 构建工具只描述发生了什么；关键动作判断和工作流提取由 Agent 完成。

### Agent 调用设计

`analyze-video` 的职责：

1. 读取 `ModelConfig`。
2. 根据配置决定是否允许上传视频、关键帧、OCR 和上下文事件。
3. 构造 `VideoAnalysisAgentInput`。
4. 将 `ModelConfig` 映射为 `openjiuwen.core.foundation.llm` 的 `ModelClientConfig` 和 `ModelRequestConfig`。
5. 通过 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建 Agent，并注册受限工具。
6. 让 Agent 识别任务目标、关键动作、无关动作和 `workflow`。
7. 校验 Agent 输出是否符合 `TaskModel`。
8. 写入 `task-model.json`、`trace.json` 和 `video-analysis-report.json`。

### Python CLI 和模型接口

```bash
python -m mimic_core analyze-video \
  --session-dir <session-dir> \
  --config-path <model-config.json> \
  --report-path <video-analysis-report.json>
```

Python core 内部 `VideoAnalysisAgentInput` 仍包含 `sessionId`、`goalDescription`、`videoPath`、`videoSourceKind`、`keyframePaths`、`ocrText`、`traceEvents` 和允许上传的 `contextEvents`，但真实模型和 Agent 调用只能由 `openjiuwen` 适配层执行。

### 错误设计

模型和 Agent 错误必须结构化：

- 配置缺失。
- API key 不可用。
- 视频上传被禁用。
- Agent 工具权限被拒绝。
- Agent 输出不符合 schema。
- 超时或网络错误。
- `openjiuwen` 模型或 `DeepAgent` 创建失败。

这些错误要写入会话状态，并在 UI 中给出下一步操作。

## 风险和约束

- 测试可以用 fake `DeepAgent` / fake `openjiuwen` Model，但生产路径必须接入真实 `openjiuwen` Agent 配置。
- 任务模型字段需要和 Spec Kit 规范一致，避免 UI 消费错误结构。
- 录制视频、上传视频和上下文上传都必须受用户授权和模型配置约束。
- Agent 工具调用需要 timeout 和次数上限，避免长视频导致无界运行。

## 完成标准

- Python core video-analysis Agent 和工具层 pytest 通过。
- Rust Python host wrapper 测试通过。
- UI 可以拿到时间线、任务模型和工作流。
- 后续真实模型可以通过 `openjiuwen` 配置替换实现而不改 UI/Rust 调用方。
