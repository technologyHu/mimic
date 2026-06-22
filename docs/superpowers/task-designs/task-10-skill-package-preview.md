# Task 10：Python core 基于 DeepAgent 使用 skill-creator 生成技能包和内容预览详细设计

## 目标

在能力获取完成后，Mimic 通过 Python core 将任务模型、能力计划、授权摘要和验证策略组织成 Agent 可消费的生成上下文，并基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建和调用 Agent，让 Agent 以使用 Anthropic `skill-creator` 技能的方式生成本地技能包。用户可以查看文件树和 `SKILL.md` 内容，确认技能包具体内容后再决定验证、导出或安装。

## 范围

包含：

- Python core `skill_generation` 模块。
- 技能生成 Agent 模块直接调用 `openjiuwen.harness.create_deep_agent`，并在本模块内定位/配置 `skill-creator` skill roots。
- `SkillGenerationContext`：面向 Agent 的结构化上下文。
- `SkillCreatorAgentRequest`：要求 Agent 使用 `skill-creator` 技能生成技能的请求描述。
- Python CLI：`python -m mimic_core generate-skill --session-dir <session-dir>`。
- Tauri/Rust 调用 Python 编排层的命令边界。
- `SkillResultPanel`。
- 展示 Agent 生成的 `SKILL.md`、`scripts/`、`references/`、`assets/`、`tests/`。
- 文件树和内容预览。
- 生成技能包按钮接入。

不包含：

- Mimic 内部复刻一个 `skill-creator` 生成器。
- Mimic 自由拼装技能目录。
- 可切换文件预览。
- 安装和导出真实动作。

## 前置依赖和输出产物

前置依赖：

- Task 08 已提供用户审查后的任务模型和模型证据。
- Task 09 已提供能力计划、授权摘要和拒绝路径说明。
- Task 04 已提供会话产物目录、Python 进程调用边界和 `save_skill_package` 文件写入命令边界。

输出产物：

- Python `mimic_core` 模块、pydantic schema、`openjiuwen` 适配层、Agent 请求模板和 CLI。
- 明确要求 Agent 使用 Anthropic `skill-creator` 技能的生成任务。
- `generation-report.json`、`SkillPackage` 摘要、文件树预览和关键文件内容预览。
- `references/task-model.json`、`references/capability-plan.json` 和验证策略引用。

交接给后续任务：

- Task 11 验证生成的 `skill-package/`。
- Task 12 对安装、导出、打开目录等动作做确认。
- Task 13 将已确认的技能包安装到 Codex 或 Claude Code。

## 技术和编程语言选型

- **Python core**：负责读取会话产物、组装上下文、生成 Agent 请求、调用 Agent、解析输出和校验技能目录。理由是 Agent 工具调用、文件产物整理、schema 校验、进程编排和后续扩展到更多 Agent runtime 时，Python 更适合作为核心能力层。
- **openjiuwen agent-core**：大模型调用基于 `openjiuwen.core.foundation.llm`，Agent 创建和调用基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent`。Mimic 不直接复刻底层模型 provider 或 Agent runtime。
- **pydantic**：定义 `SkillGenerationContext`、`SkillCreatorAgentRequest`、`SkillGenerationReport` 和 `SkillPackageSummary`，确保 Python 与前端/Rust 之间使用稳定 JSON 契约。
- **pytest**：覆盖上下文组装、敏感数据过滤、Agent 请求内容、mock Agent 输出转换和失败报告。
- **Tauri/Rust 进程边界**：Rust 命令负责启动 Python CLI、传入会话目录、收集 stdout/stderr、检查退出码和读取生成报告。
- **React 预览组件**：前端只负责触发生成、展示文件树和内容预览，不直接实现 Agent 编排逻辑。

## 模块边界

- `python/mimic_core/skill_generation.py` 负责读取 Mimic 产物、组装 `SkillGenerationContext`、调用 DeepAgent 和写入报告。
- 技能生成 Agent 模块负责把 Mimic 模型、workspace、skills 和权限边界映射到 `create_deep_agent`，并负责定位/配置 `skill-creator` skill roots。
- `python/mimic_core/validate.py` 或现有校验模块负责校验 `SKILL.md`、目录结构、引用资料和敏感数据过滤结果。
- `python/mimic_core/__main__.py` 提供 `python -m mimic_core ...` CLI 入口。
- `apps/desktop-host/src/commands.rs` 负责调用 Python CLI，并把结果报告返回给前端。
- `SkillResultPanel` 只展示生成结果和触发动作回调。
- `App` 负责触发 Tauri `generate_skill` 命令，并切换到技能库视图。
- `openjiuwen.harness.DeepAgent` 负责真正加载并使用 `skill-creator` 技能。

## 数据契约

- Python `SkillGenerationContext` 必须包含 `taskModel`、`capabilityPlan`、授权摘要、验证策略和敏感数据过滤结果。
- Agent 请求必须明确写出：“使用 `skill-creator` 技能创建/更新技能”。
- Agent 必须由 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建，模型实例来自 `openjiuwen.core.foundation.llm` 适配层。
- Agent 输出必须转换为 `SkillPackageSummary` 并写入 `generation-report.json`。
- `SkillPackage.name` 必须来自 `skill-creator` 命名规则：小写字母、数字、连字符，长度小于 64 字符。
- `SKILL.md` 必须包含 YAML frontmatter，至少含 `name` 和 `description`。
- 详细任务模型、能力计划、API 文档、schema 和示例必须放入 `references/`。
- 确定性执行逻辑必须放入 `scripts/`。
- 输出资源或模板放入 `assets/`。

## 技能包生成流程图

```mermaid
flowchart TD
  Task["task-model.json"] --> Context["SkillGenerationContext"]
  Cap["capability-plan.json"] --> Context
  Trace["trace-summary.json"] --> Context
  Auth["authorization-summary.json"] --> Context
  Verify["verification-strategy.json"] --> Context
  Context --> Py["Python Core skill_generation"]
  Py --> Request["SkillCreatorAgentRequest"]
  Request --> OJ["openjiuwen create_deep_agent"]
  OJ --> Agent["DeepAgent.invoke"]
  Agent --> Creator["使用 skill-creator 技能"]
  Creator --> Skill["SKILL.md + frontmatter"]
  Creator --> Scripts["scripts/"]
  Creator --> Tests["tests/fixture.json"]
  Creator --> Refs["references/"]
  Creator --> Assets["assets/"]
  Creator --> Package["skill-package/"]
  Py --> Report["generation-report.json"]
```

## 测试策略

- pytest 断言生成上下文包含任务模型、能力计划和授权摘要。
- pytest 断言 Agent 请求明确要求使用 `skill-creator` 技能。
- pytest 断言 fake `DeepAgent` 输出可转换为 `SkillPackageSummary`。
- pytest 断言 `openjiuwen` 模型和 DeepAgent 配置映射不会泄露 API key 到报告。
- pytest 断言 `SKILL.md` frontmatter 包含 `name` 和 `description`。
- Rust 命令测试使用 fake Python CLI，断言退出码、stdout/stderr 和报告读取逻辑。
- UI 测试断言点击生成后显示文件树和内容预览。

## 详细实施设计

### 生成上下文

Python `SkillGenerationContext`：

```py
from pydantic import BaseModel

class EvidenceSummary(BaseModel):
    key_actions: list[str]
    keyframes: list[str]
    ocr_snippets: list[str]
    context_event_summaries: list[str]

class SensitivityPolicy(BaseModel):
    include_raw_sensitive_data: bool = False
    redacted_fields: list[str]

class SkillGenerationContext(BaseModel):
    task_model: dict
    capability_plan: dict
    authorization_summary: dict
    verification_strategy: dict
    evidence_summary: EvidenceSummary
    sensitivity_policy: SensitivityPolicy
```

Python core 从会话目录读取输入，而不是由前端直接拼接大段 prompt：

```text
sessions/<session-id>/
  task-model.json
  capability-plan.json
  authorization-summary.json
  verification-strategy.json
  trace-summary.json
```

### Agent 请求

Python core 需要构造类似这样的 Agent 任务描述：

```text
请使用 skill-creator 技能，基于以下 SkillGenerationContext 创建一个新的技能。
要求：
- 遵循 skill-creator 的 SKILL.md frontmatter、命名和渐进披露原则。
- 将详细任务模型和能力计划放入 references/。
- 将确定性执行逻辑放入 scripts/。
- 不生成无关 README、安装指南或变更日志。
- 输出完整 SkillPackage 文件列表。
```

这个请求不是普通文本生成提示，而是明确要求 `DeepAgent` 使用 `skill-creator` 技能。

### Python CLI

Tauri/Rust 通过 CLI 调用 Python core：

```bash
python -m mimic_core generate-skill \
  --session-dir sessions/<session-id> \
  --output-dir sessions/<session-id>/skill-package \
  --report-path sessions/<session-id>/generation-report.json
```

CLI 成功时退出码为 `0`，并写入 `generation-report.json`。失败时退出码非 `0`，stderr 输出面向开发者的错误摘要，报告文件中保留用户可读错误、失败阶段和重试建议。

### Agent 输出转换

Python core 将 DeepAgent / Agent 返回的文件列表转换为：

- `name`
- `rootPath`
- `files`

转换时必须校验：

- 是否存在 `SKILL.md`。
- frontmatter 是否有 `name` 和 `description`。
- 文件路径是否为相对路径。
- 是否没有不必要的辅助文档。
- `references/` 是否包含任务模型和能力计划。

### 文件树 UI

`SkillResultPanel` 展示 Python core 返回的所有文件路径。文件路径使用按钮是为了后续支持切换预览，虽然首版默认展示第一个文件内容。

### 内容预览 UI

- 使用 `pre` 保留 Markdown/JSON 格式。
- 必须支持长文本滚动。
- 不直接渲染 Markdown，避免首版引入 Markdown 渲染依赖。
- 必须突出 `SKILL.md` frontmatter，方便用户确认 name/description 是否正确。

### 动作入口

`SkillResultPanel` 暴露回调：

- `onOpenDirectory`
- `onVerify`
- `onInstallCodex`
- `onInstallClaude`
- `onExport`

组件不决定这些动作是否需要确认，也不直接调用本机命令。

### 真实模型证据引用

技能包必须保留模型理解依据：

- 任务模型中的关键动作。
- 能力计划中的选择理由。
- 关键帧或 OCR 的摘要引用。
- 用户授权状态摘要。

不要把原始敏感上下文全文无条件交给 Agent 或写入技能包；写入前要根据 sensitivity 和用户授权过滤。

## 风险和约束

- 如果 Agent 没有实际使用 `skill-creator` 技能，生成技能可能难以被正确触发或会污染上下文窗口；因此“使用 skill-creator 技能”是硬约束。
- Mimic 不应把 `skill-creator` 复制成自己的内部规则引擎；它只准备输入、触发 Agent、校验输出。
- Python 运行环境和 `openjiuwen` 依赖必须可定位；如果用户环境缺少 Python 或依赖，Tauri 命令必须返回可理解的修复提示。
- `DeepAgent` 创建、配置或调用可能失败，Python core 必须把失败阶段写入 `generation-report.json`。
- 文件预览默认展示第一个文件，后续应支持用户点击切换。
- 技能包内容中可能包含敏感任务描述，导出或安装前要保留确认。

## 完成标准

- `pytest python/tests/test_generate_skill.py` 通过。
- Rust fake Python CLI 调用测试通过。
- 用户能在 UI 中看到带 frontmatter 的 `SKILL.md` 和技能包文件列表。
- 生成技能包不自动安装。
- Python core 生成的 Agent 请求明确要求使用 `skill-creator` 技能。
- Python core 校验 Agent 输出满足 `skill-creator` 命名、frontmatter 和目录边界要求。
- Python core 的产品路径基于 `openjiuwen.harness.DeepAgent` / `create_deep_agent`，deterministic runner 只用于测试和本地预览。
