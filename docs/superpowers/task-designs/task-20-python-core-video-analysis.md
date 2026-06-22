# Task 20：video-analysis Agent 工具层、关键帧、OCR 和时间线融合详细设计

## 目标

把视频预处理、关键帧抽取、OCR、上下文读取和时间线融合收敛到 Python core，并封装为 `video-analysis Agent` 可调用的工具。Rust 只负责校验受管 session 目录、视频路径和进程托管；TypeScript 只负责触发分析、展示状态和渲染结果。该任务完成后，录制或上传视频都能生成可审查的 `keyframes/`、`ocr-report.json` 和 `trace.json`，并为 Task 21 的 Agent 理解提供受权限约束的工具接口。

## 范围

包含：

- Python core `video_analysis/agent.py` 的 Agent 入口骨架。
- Python core `video_analysis/tools.py`。
- Python CLI：`python -m mimic_core analyze-video`。
- 关键帧抽取、OCR 适配和降级报告。
- 视频事件、OCR、上下文事件和用户目标摘要融合为 `trace.json`。
- Agent 工具注册和权限裁剪契约。
- Rust/Tauri 调用 Python core 的 host wrapper。
- UI 读取并展示分析产物。

不包含：

- 真实 Agent 推理和 `task-model.json` 生成；Task 21 处理。
- 能力计划；Task 22 处理。
- 真实 macOS 录屏实现；由 Task 16 提供并进入受管 session。
- 真实上下文采集器实现；Task 18 处理。

## 前置依赖和输出产物

前置依赖：

- Task 04/18A 已提供受管 session 目录和 Python 进程边界。
- Task 06 已提供模型配置、上传许可和授权摘要。
- Task 16 提供真实 `source-video.*`；Task 18 提供真实 `context-events.jsonl`；本任务也可用测试夹具验证工具层。

输出产物：

- `python/mimic_core/video_analysis/agent.py`。
- `python/mimic_core/video_analysis/tools.py`。
- `python/mimic_core/__main__.py` 中的 `analyze-video` 子命令。
- `keyframes/`。
- `ocr-report.json`。
- `trace.json`。
- `analysis-report.json` 或统一 report。

交接给后续任务：

- Task 21 使用 `video-analysis Agent` 调用这些工具并生成 `task-model.json` 和 `workflow`。
- Task 22 读取任务模型和 trace evidence 生成能力计划。
- Task 08 展示时间线和证据摘要。

## 技术和编程语言选型

- **Python core**：处理 ffmpeg、OCR adapter、JSON schema、trace 生成和 Agent 工具注册。视频分析逻辑可脱离桌面壳复用。
- **ffmpeg adapter**：首选本机 `ffmpeg` 命令，缺失时写入降级报告，不阻断整个 session。
- **OCR adapter**：首版可用 `tesseract` 或可插拔 adapter；缺失时保留关键帧和降级说明。
- **Agent tool registry**：把 `extract_keyframes`、`run_ocr`、`read_context_events`、`understand_video` 和 `build_trace` 暴露给 Agent。
- **pydantic**：校验输入、OCR report、trace event、工具结果和失败 report。
- **Rust host wrapper**：只负责路径安全、固定参数、超时、stdout/stderr 摘要和 report 读取。
- **TypeScript UI**：只消费 JSON 产物和状态，不实现视频分析算法。

## 模块边界

- `python/mimic_core/video_analysis/tools.py` 负责读取 session、抽帧、OCR、读取授权上下文、融合 trace 和写工具结果。
- `python/mimic_core/video_analysis/agent.py` 负责 `analyze-video` 的入口编排，首阶段可以使用 fake/local Agent 顺序调度工具，Task 21 接入真实 `openjiuwen` Agent。
- `python/mimic_core/schemas/video_analysis.py` 定义 `VideoAnalysisInput`、`KeyframeArtifact`、`OcrReport`、`TraceEvent`、`TaskModel` 和 report schema。
- `apps/desktop-host/src/video_processing.rs` 或统一 Python host 只调用 CLI，不直接执行 ffmpeg/OCR 业务逻辑。
- `apps/desktop-ui/src/core/pipeline.ts` 只保留展示/类型适配，不再生成真实 trace。
- `ReviewTimeline` 只展示 `trace.json` 内容。

## 数据契约

Python CLI：

```bash
python -m mimic_core analyze-video \
  --session-dir <session-dir> \
  --config-path <analysis-config.json> \
  --report-path <analysis-report.json>
```

`analysis-config.json` 至少包含：

```json
{
  "sessionId": "session-id",
  "videoPath": "/managed/session/source-video.mov",
  "videoSourceKind": "recording",
  "goalDescription": "用户目标",
  "frameSampleRate": 0.2,
  "maxVideoSeconds": 300,
  "allowVideoUpload": true,
  "allowContextUpload": true
}
```

输出规则：

- `keyframes/` 中的文件名稳定，例如 `frame-000001.png`。
- `ocr-report.json.status` 只能是 `succeeded` 或 `degraded`。
- `trace.json` 必须按 `timestampMs` 升序。
- 每条 trace evidence 必须记录来源：`video`、`ocr`、`browser-url`、`file`、`clipboard`、`terminal`、`accessibility` 或 `user`。
- 原始敏感文本默认不写入 trace，除非用户明确授权。

Agent 工具契约：

| 工具 | 输入 | 输出 | 权限规则 |
|---|---|---|---|
| `extract_keyframes` | 视频路径、采样率、最大秒数 | `KeyframeArtifact[]` | 只允许受管 session 视频 |
| `run_ocr` | `KeyframeArtifact[]` | `OcrReport` | OCR 文本按授权摘要或脱敏输出 |
| `read_context_events` | session 目录、允许事件类型 | `ContextEvent[]` | 禁止读取未授权 URL、剪贴板、命令和文件路径 |
| `understand_video` | 视频引用或关键帧引用 | 视频观察摘要 | Task 21 接入模型前检查上传许可 |
| `build_trace` | 视频观察、OCR、上下文事件、用户目标 | `TraceEvent[]` | 只写受审查 evidence 摘要 |

## 流程图

```mermaid
flowchart TD
  Session["session.json + source-video"] --> Host["Rust Python Host"]
  Host --> Py["python -m mimic_core analyze-video"]
  Py --> AgentEntry["video-analysis Agent 入口"]
  AgentEntry --> VideoCheck["校验视频和配置"]
  VideoCheck --> Frames["tool: extract_keyframes"]
  Frames --> OCR["tool: run_ocr"]
  OCR --> Context["tool: read_context_events"]
  Context --> Trace["tool: build_trace"]
  Trace --> Report["analysis-report.json"]
  Report --> UI["UI 展示时间线和证据"]
```

## 测试策略

- pytest 使用小型 fixture 视频或 fake ffmpeg adapter，断言关键帧列表稳定。
- pytest 使用 fake OCR adapter，断言 `ocr-report.json` 和 trace evidence 正确关联。
- pytest 使用 fake Agent 调度工具，断言工具输入被权限裁剪。
- pytest 覆盖 ffmpeg 缺失、OCR 缺失、视频路径不存在和上下文上传禁用。
- Rust 测试使用 fake Python CLI，断言固定参数、超时、路径越界和 report 读取。
- UI 测试 mock Tauri 返回，断言时间线展示关键事件。

## 详细实施设计

### 输入读取

Python core 从受管 session 目录读取：

- `session.json`
- `source-video.mov` 或导入视频路径
- `context-events.jsonl`
- `analysis-config.json`

Rust host 必须先确认这些路径位于受管 session 目录或显式 allow root 中。

### Agent 工具注册

`video_analysis/tools.py` 中的每个工具都必须是纯 Python 可测试函数，并通过小型 registry 暴露给 `video_analysis/agent.py`。工具不能直接读取任意路径，必须从 `VideoAnalysisInput` 和受管 session resolver 获取路径。

Task 20 允许使用 deterministic/fake Agent 顺序调用工具，以便先稳定产物契约；Task 21 再把同一组工具挂到 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建的真实 Agent。

### 关键帧抽取

抽帧规则：

1. 根据 `frameSampleRate` 生成 ffmpeg `fps`。
2. 根据 `maxVideoSeconds` 限制分析长度。
3. 输出到 `keyframes/`。
4. 读取输出文件列表并生成 `KeyframeArtifact[]`。

抽帧失败时：

- 如果完全没有帧，写入 failed/degraded report，并给 UI 可读建议。
- 如果部分成功，保留已有帧并记录 `degradations`。

### OCR

OCR adapter 输入 `KeyframeArtifact[]`，输出 `OcrItem[]`。OCR 缺失不阻断 trace 生成，但必须写明：

- adapter 名称。
- 降级原因。
- 是否仍可继续 Agent 理解。

### Trace 融合

trace 来源优先级：

1. 用户目标描述。
2. 关键帧摘要。
3. OCR 文本摘要。
4. 授权的上下文事件。

所有事件按时间排序，生成稳定 ID：`trace-1`、`trace-2`。

### Report

`analysis-report.json` 必须包含：

- `status`
- `failureStage`
- `errorMessage`
- `degradations`
- `artifacts`
- `stdoutSummary`
- `stderrSummary`
- `suggestions`
- `agentMode`
- `toolsInvoked`

## 风险和约束

- ffmpeg/tesseract 在用户机器上可能缺失，必须可降级。
- OCR 可能产生敏感文本，默认做摘要和脱敏。
- 长视频必须受 `maxVideoSeconds` 限制，避免无界处理。
- Agent 工具不得扫描 session 目录外的任意文件。
- 工具返回值可能被 Agent 误用，必须通过 schema 和 evidence 引用约束。

## 完成标准

- `tests/ut/test_video_analysis.py` 通过。
- Rust Python host wrapper 测试通过。
- 示例视频可以生成 `keyframes/`、`ocr-report.json` 和 `trace.json`。
- fake Agent 可以通过工具 registry 生成同样产物。
- UI 能展示真实 trace evidence，而不是仅有合成 observation。

## 当前实现状态

Task 20 已完成首版工具层和 trace 融合：

- `python/mimic_core/video_analysis/tools.py` 提供 `extract_keyframes`、`run_ocr`、`read_context_events`、`understand_video`、`build_trace` 和 `get_video_analysis_tools()`。
- `python/mimic_core/video_analysis/agent.py` 的 `analyze-video` 入口使用 deterministic 工具 runner，不自动创建 `openjiuwen` DeepAgent。
- Python core 生成 `keyframes/manifest.json`、`ocr-report.json`、`trace.json` 和 `video-analysis-report.json`。
- OCR fake adapter 可通过 `ocrItems` 测试配置生成 succeeded report，并将 OCR evidence 写入 trace。
- report artifacts 已提供 `tracePath` 和 `taskModelPath`，与 Rust host 读取契约对齐。
- `apps/desktop-ui/src/core/artifacts.ts` 已支持 `ocr` evidence source，UI 可展示真实 Python trace evidence。

当前仍保留 deterministic `task-model.json` 作为缺少真实 openjiuwen runtime 时的兼容降级，保证现有 Rust/UI 后续链路可运行；真实 `video-analysis Agent` 任务理解和 workflow 生成已由 Task21 首版实现。
