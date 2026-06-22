# Task 21：基于 openjiuwen 的 video-analysis Agent 理解和工作流提取详细设计

## 目标

把真实大模型调用从 TypeScript provider 思路迁移到 Python core，并基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建 `video-analysis Agent`。该 Agent 负责调用 Task 20 的视频工具，完成任务目标理解、关键动作识别、无关动作过滤和工作流提取，最终生成结构化 `task-model.json`。TypeScript 只负责模型配置 UI 和状态展示，Rust 只负责安全地托管 Python 进程。

## 范围

包含：

- `python/mimic_core/video_analysis/agent.py` 的真实 Agent 路径。
- `python/mimic_core/task_understanding.py` 的 schema、prompt 片段和输出校验。
- `python/mimic_core/video_analysis/agent.py` 中直接调用 `openjiuwen.harness.create_deep_agent`。
- Mimic `ModelConfig` 到 `openjiuwen` `ModelClientConfig` / `ModelRequestConfig` / `DeepAgent` 配置的映射。
- Agent 工具输入裁剪和授权检查。
- 结构化 Agent 指令、输出解析、Pydantic 校验和失败 report。
- UI/Tauri 调用链调整为触发 Python core `analyze-video`。

不包含：

- 视频抽帧/OCR 工具实现；Task 20 处理。
- 能力计划；Task 22 处理。
- skill-creator 技能生成；Task 23 处理。
- 新模型 provider 底层实现；由 `openjiuwen` 提供。

## 前置依赖和输出产物

前置依赖：

- Task 20 已提供 `video-analysis Agent` 工具层、`trace.json`、`keyframes/` 和 `ocr-report.json`。
- Task 06 已提供模型配置和上传授权。
- Python 环境可安装/导入 `openjiuwen` agent-core develop 分支。

输出产物：

- `python/mimic_core/video_analysis/agent.py`。
- `python/mimic_core/task_understanding.py`。
- `python/mimic_core/video_analysis/agent.py` 中的 openJiuwen 直接调用路径。
- `task-model.json`，包含 `workflow`。
- `video-analysis-report.json` 或统一 analysis report。

交接给后续任务：

- Task 08 展示任务模型、工作流和模型证据。
- Task 22 基于审查后的任务模型生成能力计划。
- Task 23 将任务模型和工作流作为 skill-creator 上下文输入。

## 技术和编程语言选型

- **openjiuwen Model**：使用 `openjiuwen.core.foundation.llm.Model`、`init_model`、`ModelClientConfig`、`ModelRequestConfig`、`SystemMessage` 和 `UserMessage`。
- **openjiuwen DeepAgent**：使用 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建 `video-analysis Agent`，并注入 Task 20 的工具。
- **Python core adapter**：Mimic 只做配置映射、授权裁剪、Agent 指令组织、工具注册和 schema 校验。
- **Pydantic**：把 Agent 输出校验为 `TaskModel`，拒绝只返回自然语言总结。
- **pytest fake Model / fake DeepAgent**：避免单元测试依赖真实 API key。
- **Rust host wrapper**：不感知具体 provider，只传入模型配置路径和受管 session 目录。

## 模块边界

- `video_analysis/agent.py` 直接创建/调用 `openjiuwen` Model 和 `DeepAgent`，把工具、workspace、模型和权限边界传给 `create_deep_agent`。
- `video_analysis/agent.py` 负责 `analyze-video` 的真实 Agent 编排：加载输入、注册工具、调用 Agent、解析产物和写 report。
- `task_understanding.py` 负责 `TaskModel` schema、Agent 指令模板、输出修复和校验，不再作为独立线性模型理解命令。
- `apps/desktop-ui/src/model/config.ts` 保留前端配置类型和 UI 默认值。
- `apps/desktop-ui/src/core/taskUnderstandingProviders.ts` 只作为 Tauri invoke 适配或迁移期 shim，不再实现真实 provider。
- Rust 不读取 API key 明文，不记录完整 prompt 或 Agent 请求。

## 数据契约

Python CLI 使用 Task 20 的同一个入口：

```bash
python -m mimic_core analyze-video \
  --session-dir <session-dir> \
  --config-path <model-config.json> \
  --report-path <video-analysis-report.json>
```

`ModelConfig` 映射字段：

| Mimic 字段 | openjiuwen 字段 |
|---|---|
| `provider` | `ModelClientConfig.provider` |
| `model` | `ModelRequestConfig.model` |
| `endpoint` | `ModelClientConfig.api_base` |
| `apiKeyRef` | host 解析后的环境引用或 secret provider |
| `temperature` | `ModelRequestConfig.temperature` |
| `maxTokens` | `ModelRequestConfig.max_tokens` |

`task-model.json` 必须包含：

- `id`
- `goal`
- `inputs`
- `outputs`
- `preconditions`
- `keyActions`
- `ignoredActions`
- `workflow`
- `risks`
- `evidence`
- `confidence`

`workflow` 中每一步必须包含：

- `stepId`
- `title`
- `intent`
- `evidenceRefs`
- `candidateAutomationSurface`
- `requiresUserConfirmation`

## 流程图

```mermaid
flowchart TD
  Config["ModelConfig + 授权摘要"] --> Agent["video_analysis/agent.py"]
  Agent --> Deep["openjiuwen.harness.create_deep_agent"]
  Tools["Task 20 video tools"] --> Deep
  Session["session.json + source-video + context-events"] --> Agent["video-analysis Agent"]
  Deep --> Agent
  Agent --> Frames["tool: extract_keyframes"]
  Agent --> OCR["tool: run_ocr"]
  Agent --> Context["tool: read_context_events"]
  Agent --> Video["tool: understand_video"]
  Agent --> Trace["tool: build_trace"]
  Agent --> Task["tool/write: task-model.json"]
  Task --> Validate["Pydantic TaskModel 校验"]
  Validate --> Report["video-analysis-report.json"]
```

## 测试策略

- pytest 使用 fake `DeepAgent` 调用工具并返回合法 JSON，断言写入 `task-model.json`。
- pytest 使用 fake Agent 返回自然语言或缺字段 JSON，断言失败 report。
- pytest 覆盖 `allowVideoUpload=false` 时阻止或裁剪视频/关键帧输入。
- pytest 覆盖 `allowContextUpload=false` 时移除 URL、剪贴板、文件路径和命令内容。
- pytest 断言 API key 不进入 report、stdout/stderr、Agent request 摘要或 task model evidence。
- UI 测试 mock Tauri 返回，断言 Agent 调用错误可读。

## 详细实施设计

### 模型配置解析

Python core 不直接保存用户凭据。`apiKeyRef` 由 host 或配置 resolver 解析为调用时环境变量，report 只记录引用名或脱敏摘要。

### Agent 指令结构

`video-analysis Agent` 的系统/任务指令应要求：

- 先根据用户目标决定需要调用哪些视频工具。
- 用工具结果建立 evidence，不凭空补全操作。
- 严格输出 `TaskModel` JSON。
- 区分关键动作和无关动作。
- 把关键动作组织成 `workflow` 步骤。
- 标记隐私、凭据、安装和权限风险。
- 引用 trace/keyframe/OCR/context evidence 的摘要，不复制未授权敏感原文。

### 工具调用权限

Agent 不能直接读取文件系统。所有视频、关键帧、OCR 和上下文数据都必须通过工具读取；工具读取前执行同一套 session path、上传许可和敏感数据裁剪策略。

### 输出修复

首版允许轻量 JSON 修复，例如去除 Markdown fence 或提取首个 JSON 对象。修复后仍必须通过 Pydantic 校验；校验失败不能用启发式默认值伪装成功。

### 错误分类

错误分类：

- `missing-model-config`
- `api-key-unavailable`
- `video-upload-disabled`
- `context-upload-disabled`
- `openjiuwen-model-error`
- `deepagent-error`
- `tool-permission-denied`
- `provider-timeout`
- `invalid-agent-output`

这些错误要写入 report，并返回 UI 可读建议。

## 风险和约束

- `openjiuwen` develop 分支 API 可能变化，建议在依赖中 pin commit。
- 多模态输入格式需要根据 `openjiuwen` 当前能力适配，不能在 UI 层硬编码 provider 细节。
- Agent 输出不可直接信任，必须 schema 校验。
- 用户禁止上传的数据不得进入 prompt、messages、report、tool result 或 Agent request。
- Agent 可能过度调用工具，必须配置 timeout、工具调用次数上限和长视频裁剪。

## 完成标准

- `tests/ut/test_video_analysis/agent.py` 和 `tests/ut/test_task_understanding.py` 通过。
- fake `openjiuwen` Model / fake DeepAgent 契约测试通过。
- 清晰样例视频可通过真实配置生成包含 `workflow` 的 `task-model.json`。
- 禁止上传时请求被阻止或裁剪，并显示清楚原因。

## 当前实现状态

Task 21 已完成首版 openjiuwen DeepAgent 接入：

- `python/mimic_core/task_understanding.py` 提供 Agent 指令、请求构建、输出 JSON 修复和 `TaskModel` Pydantic 校验。
- `python/mimic_core/video_analysis/agent.py` 会 lazy import `openjiuwen.harness.create_deep_agent`，创建 `video-analysis` Agent，并注入 Task20 的 callable tool registry。
- 显式注入 fake/real `deep_agent` 时继续优先使用注入对象，便于测试和未来运行时控制。
- `modelConfig` 中的 provider、model、endpoint、temperature、maxTokens 和 apiKeyRef 会作为脱敏摘要进入 Agent 创建参数；API key 明文不写 report。
- DeepAgent 返回自然语言、缺字段 JSON 或非法 JSON 时，分析 report 以 `failureStage = "agent"` 失败。
- openjiuwen 缺失时仍降级到 deterministic task model，保持本地开发和 UI 演示可运行。

真实外部模型调用仍需要运行环境安装 openjiuwen develop 分支并配置 API key；当前自动化测试使用 fake openjiuwen / fake DeepAgent 覆盖契约。
