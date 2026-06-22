# Task 23：DeepAgent 产品化和 skill-creator 生成链路详细设计

## 目标

把 Python core 技能生成从 deterministic preview 或外部 runtime argv 过渡到产品默认的 `openjiuwen.harness.DeepAgent` / `create_deep_agent` 路径。生成必须要求 Agent 使用 Anthropic `skill-creator` 技能，并把成功和失败都记录到可审查的 `generation-report.json`。

实现状态：已完成首版。Python CLI 已支持 `--runtime deepagent`，Rust host wrapper 已放行 `deepagent` runtime config，测试使用 fake `openjiuwen.harness.create_deep_agent` 验证 DeepAgent 会显式使用本地 `skill-creator/SKILL.md` 和 Anthropic skill-creator 参考 URL。

## 范围

包含：

- 技能生成 Agent 模块中直接调用 `openjiuwen.harness.create_deep_agent`。
- 技能生成 Agent 模块中直接解析 skill roots、定位 `skill-creator` 和构造 skills 配置。
- `python/mimic_core/generate_skill.py` 产品路径。
- `openjiuwen.core.foundation.llm` 模型实例创建。
- `openjiuwen.harness.DeepAgent` / `create_deep_agent` 创建和调用。
- skill roots、workspace、权限边界和生成 report。
- Rust/Tauri `generate_skill` host wrapper 调整。
- UI 展示真实 DeepAgent 调用状态。

不包含：

- Mimic 内部实现 `skill-creator`。
- 未授权安装生成技能。
- 真实沙盒执行；Task 24 处理。
- 外部工具安装、下载和生成执行；Task 22 处理。

## 前置依赖和输出产物

前置依赖：

- Task 21 已提供 `openjiuwen` 模型适配。
- Task 22 已生成 `capability-plan.json`、`capability-acquisition-plan.json` 和 `capability-acquisition-report.json`。
- Task 10 已定义 `SkillGenerationContext`、技能包预览和基础校验。
- Task 04 已提供 Python 进程托管边界。

输出产物：

- `skill-package/`。
- `generation-report.json`。
- `agent-request.json`。
- DeepAgent runtime summary。
- Python pytest 和 Rust fake CLI 测试。

交接给后续任务：

- Task 24 运行真实沙盒验证。
- Task 12/13 控制安装、导出、打开目录和删除确认。

## 技术和编程语言选型

- **openjiuwen DeepAgent**：通过 `create_deep_agent` 创建 Agent，配置模型、workspace、skills、rails 和语言。
- **openjiuwen Model**：复用 Task 21 的模型适配，避免重复 provider 逻辑。
- **Python core**：组装上下文、调用 DeepAgent、解析产物、校验目录和写 report。
- **pydantic**：校验 `SkillGenerationContext`、`SkillGenerationReport` 和 `SkillPackageSummary`。
- **pytest fake DeepAgent**：单元测试不依赖真实模型和真实 skill。
- **Rust host wrapper**：保证路径、超时和 report 边界。

## 模块边界

- 技能生成 Agent 模块直接创建和调用 DeepAgent，并在模块内解析 skill roots、定位 `skill-creator` 和构造 skills 配置。
- `generate_skill.py` 负责读取上下文、构造请求、选择 DeepAgent/外部 runtime/preview runner、校验输出和写 report。
- `validate.py` 负责技能包结构校验。
- `apps/desktop-host/src/agent_orchestrator.rs` 只负责 Python process host，不构造 prompt 或调用 Agent。
- `SkillResultPanel` 展示 report，不判断 DeepAgent 内部状态。

## 数据契约

Python CLI：

```bash
python -m mimic_core generate-skill \
  --session-dir <session-dir> \
  --output-dir <session-dir>/skill-package \
  --report-path <session-dir>/generation-report.json \
  --runtime deepagent \
  --runtime-config <agent-runtime-config.json>
```

`agent-runtime-config.json` 至少包含：

```json
{
  "mode": "deepagent",
  "modelConfig": {},
  "workspace": "/managed/session/workspace",
  "skillRoots": ["/path/to/skills"],
  "requiredSkill": "skill-creator",
  "timeoutSeconds": 600
}
```

`skillRoots` 或 `skills` 必须能定位到 `skill-creator/SKILL.md`。DeepAgent 创建时会把该技能作为必需 skill 传入，并在 system prompt、request payload 和 runtime report 中记录 Anthropic 参考 URL：`https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md`。

`generation-report.json` 必须包含：

- `status`
- `failureStage`
- `skillPackageDir`
- `files`
- `checks`
- `inputSummary`
- `agentRequest`
- `runtime`
- `stdoutSummary`
- `stderrSummary`
- `suggestions`

## 流程图

```mermaid
flowchart TD
  Context["SkillGenerationContext"] --> Request["SkillCreatorAgentRequest"]
  Config["agent-runtime-config.json"] --> Model["openjiuwen Model"]
  Config --> Skills["定位 skill-creator"]
  Model --> Create["create_deep_agent"]
  Skills --> Create
  Request --> Invoke["DeepAgent.invoke"]
  Create --> Invoke
  Invoke --> Package["skill-package/"]
  Package --> Validate["validate_skill_package"]
  Validate --> Report["generation-report.json"]
  Invoke --> Report
```

## 测试策略

- pytest 使用 fake DeepAgent，断言 `DeepAgent.run/invoke` 收到明确要求使用 `skill-creator` 的请求。
- pytest 使用 fake skill roots，断言找不到 `skill-creator` 时失败阶段为 `agent-config`。
- pytest 断言 API key、token 和凭据不会写入 `agent-request.json` 或 report。
- pytest 断言生成包缺少 `SKILL.md` 时失败阶段为 `validation`。
- Rust fake Python CLI 测试 `generate_skill` 参数、超时、stderr 摘要和 report 读取。
- UI 测试展示真实 DeepAgent/skill-creator 标记和失败建议。

## 详细实施设计

### DeepAgent 配置

创建 Agent 时必须传入：

- `model`
- `workspace`
- `skills`
- `system_prompt`
- `language="cn"`
- 必要的权限/安全 rails

workspace 必须位于受管 output/session 目录内。

### skill-creator 约束

请求必须明确：

- 使用 `skill-creator` 技能。
- 输出到指定 `output-dir`。
- `SKILL.md` 必须包含 `name` 和 `description` frontmatter。
- `references/` 必须保留 `task-model.json` 和 `capability-plan.json`。
- 不写无关 README、安装指南或变更日志。

### 输出读取

DeepAgent 返回后，Python core 不直接相信文本结果，而是从 `output-dir` 读取实际文件树：

1. 验证目录在受管 output root 内。
2. 枚举文件。
3. 读取可预览内容。
4. 运行 `validate_skill_package`。
5. 写入 report。

### fallback

deterministic preview 只能用于测试和本地 UI fixture：

- report 必须标记 `mode = deterministic-preview`。
- UI 必须展示“非真实 Agent runtime”。
- 生产配置缺失时不能静默 fallback。

## 风险和约束

- `openjiuwen` develop 分支 API 可能变化，依赖应 pin commit。
- DeepAgent 可能需要较长时间，必须配置 timeout 和取消/失败提示。当前进程内 DeepAgent 路径会把 `timeoutSeconds` 记录并交给 harness 配置，不像外部 argv runner 一样由 `subprocess.run(timeout=...)` 强制中断。
- Agent 可能输出文本但未写文件，必须按文件系统结果判定成功。
- skills root 可能包含用户私有内容，report 只记录脱敏路径摘要。

## 完成标准

- `tests/ut/test_generate_skill.py` 覆盖 DeepAgent 产品路径。
- Rust `generate_skill` fake CLI 测试通过。
- 成功 report 明确显示真实调用 `DeepAgent` 和 `skill-creator`。
- 失败 report 对模型配置、skill-creator 缺失、Agent 调用失败和校验失败都有可读解释。
- deterministic runner 只用于测试/预览，并在 UI 中明确标注。
