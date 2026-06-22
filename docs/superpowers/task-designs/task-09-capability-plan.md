# Task 09：能力获取计划详细设计

## 目标

实现 Python core 能力发现和能力获取计划引擎，根据任务模型和环境上下文输出候选能力。候选能力要体现产品原则：优先复用本机能力，其次生成适配代码；需要凭据或敏感访问时请求授权；不安全路径必须可被标记为拒绝。需要模型辅助解释或候选补充时，通过 `openjiuwen.core.foundation.llm` 调用模型。

## 范围

包含：

- Python core `plan-capabilities` 命令。
- `capability_discovery.py` 和 `capability_planner.py`。
- 本机工具复用候选项。
- 网络资源搜索候选项和下载安装建议。
- 生成轻量适配脚本候选项。
- 凭据授权候选项。
- 候选能力来源、可信度、风险和验证方式。
- 拒绝路径和请求用户授权路径。

不包含：

- 未经确认的网络下载或执行。
- 真实外部安装执行。
- 未经安全过滤的 OpenAPI 或 MCP server 自动发现。
- 不安全路径的复杂规则库。

## 前置依赖和输出产物

前置依赖：

- Task 07 已生成结构化 `TaskModel`。
- Task 08 已允许用户审查或修正任务模型。
- Task 06 已提供网络搜索、安装、凭据和敏感访问的授权偏好。

输出产物：

- `python/mimic_core/capability_discovery.py` 和 `python/mimic_core/capability_planner.py` 中的扫描、过滤、候选排序规则。
- `CapabilityAcquisitionContext`，包含本机工具索引、已有技能索引、MCP/SDK 发现、网络策略、凭据需求和拒绝规则。
- `capability-plan.json` 结构，覆盖 `reuse`、`install`、`generate`、`authorize`、`reject`。
- Rust Python host wrapper 的命令参数、路径安全和 report 读取测试。

交接给后续任务：

- Task 10 将能力计划作为 Python core DeepAgent 使用 `skill-creator` 的主要输入。
- Task 11 使用能力计划中的验证方式生成验证检查。
- Task 12 对安装、网络下载、凭据和敏感访问候选触发确认。

## 技术和编程语言选型

- **Python core 规则函数**：首版用 Python 纯函数表达能力决策，便于 pytest、CLI 复用和后续脱离桌面壳使用。
- **Rust host 边界**：Rust 只传入受管 session 目录、允许 root、环境摘要和用户授权结果，不做候选排序。
- **TypeScript 展示层**：前端只展示 `capability-plan.json`、触发确认和传递用户选择，不实现真实能力决策。
- **结构化候选项**：使用 `CapabilityCandidate`，后续无论候选来自搜索、安装还是模型生成，都能进入同一 UI。
- **显式 `kind` 字段**：用于区分 `reuse`、`install`、`generate`、`authorize`、`reject`。

## 模块边界

- Python core 不负责执行未经确认的工具安装或外部下载，只负责生成计划。
- 真实权限确认由 UI 和 Tauri 命令处理，确认结果再回传给 Python core 或后续执行层。
- 技能生成协调器只消费 `CapabilityPlan`，不重新做能力选择。

## 能力获取流程图

```mermaid
flowchart TD
  Task["TaskModel"] --> Local["扫描本机 CLI/API/MCP/已有技能"]
  Local --> LocalFound{"有安全本机能力？"}
  LocalFound -- "是" --> Reuse["生成 reuse 候选并优先选择"]
  LocalFound -- "否" --> Remote{"允许网络搜索？"}
  Remote -- "是" --> Install["生成 install 建议和风险说明"]
  Remote -- "否" --> Generate["生成 adapter 候选"]
  Install --> Auth{"需要权限/凭据/安装？"}
  Generate --> Auth
  Auth -- "是" --> Ask["请求用户授权"]
  Auth -- "否" --> Plan["capability-plan.json"]
  Ask --> Plan
  Task --> Unsafe{"涉及绕过安全或未授权访问？"}
  Unsafe -- "是" --> Reject["生成 reject 候选"]
```

## 数据契约

- `CapabilityPlan.taskGoal` 必须来自 `TaskModel.goal`。
- 若 `localTools` 非空，第一个候选项应是 `reuse` 且 `selected = true`。
- 若 `requiresCredential = true`，必须包含 `authorize` 候选项。
- 每个候选项必须包含 `source`、`trustLevel`、`risk` 和 `verification`。

## 测试策略

- 有本机工具时优先复用。
- 需要凭据时包含授权候选项。
- 后续可扩展测试：无本机工具且无凭据时选择 `generate`。
- fake 环境 roots 下扫描 CLI、SDK、MCP config 和 skills，断言发现结果脱敏且不越界。
- fake `openjiuwen` Model 辅助排序失败时，仍能使用确定性规则产出计划。

## 详细实施设计

### 能力获取优先级

真实能力获取必须保持以下顺序：

1. 复用本机能力。
2. 生成轻量适配代码。
3. 请求用户授权。
4. 搜索可信网络资源并生成安装建议。
5. 不安全路径进入拒绝。

安装外部工具不应静默执行，必须先生成安装建议和风险说明。

### 输入上下文

`CapabilityAcquisitionContext` 首版包含：

- `localTools`：调用方通过真实本机扫描发现的工具列表；测试中可由 fake scanner 提供。
- `requiresCredential`：任务是否需要凭据或账号授权。
- `taskModel`：模型输出的结构化任务。
- `allowedNetworkSearch`：用户是否允许联网搜索。
- `modelEvidence`：模型识别出的工具/API/系统线索。
- `skillRoots`、`mcpConfigRoots`、`projectDir` 和受管 allow roots：用于安全扫描。

后续可以扩展：

- `allowedNetworkSearch`
- `availableMcpServers`
- `knownApiSpecs`
- `blockedSources`
- `userRiskPreference`

### 候选项选择规则

- 如果有本机工具，第一个本机工具候选项被选中。
- 如果没有本机工具且不需要凭据，生成适配脚本候选项被选中。
- 如果需要凭据，必须生成授权候选项，且不能静默选中需要凭据的执行路径。

### 风险表达

每个候选项必须有用户可读风险：

- 低风险：不需要安装外部工具。
- 中风险：需要审查生成代码。
- 需要确认：需要 API key、账号或敏感数据访问。
- 高风险或不可接受：后续应使用 `reject`。

### UI 消费方式

能力计划后续 UI 应能展示：

- 当前推荐能力。
- 替代能力。
- 每项能力的来源。
- 为什么需要授权。
- 如何验证。

### 后续安装能力

当加入外部安装时，候选项必须补齐：

- 来源 URL 或包名。
- 版本。
- 安装命令。
- 卸载或回滚方式。
- 是否需要网络。

### Python CLI 和能力接口

```bash
python -m mimic_core plan-capabilities \
  --session-dir <session-dir> \
  --options-path <capability-options.json> \
  --report-path <capability-report.json>
```

首版可以只实现 local 和 generated adapter，但 Python schema 必须支持 remote search、MCP/skill 发现和安装建议。`openjiuwen.harness` 中的 skills、MCP 和 tool discovery 能力可以作为补充来源，但所有候选必须重新经过 Mimic core 的风险、授权和路径校验。

## 风险和约束

- 测试中的 `localTools` 可由 fake scanner 或临时目录传入，但生产路径必须来自真实环境扫描。
- 外部安装路径目前只在规范中定义，后续需要补可信来源、版本固定和安装确认。
- 能力计划不能静默使用凭据，所有凭据路径必须走 `authorize`。
- Python core 不得扫描 Rust 未授权的任意目录；所有 home/project/skill roots 必须由 Rust host 显式传入并做路径校验。

## 完成标准

- Python core capability discovery/planner pytest 通过。
- Rust Python host wrapper 测试通过。
- 后续技能包生成能引用能力计划。
- UI 能展示能力来源、风险和验证方式。
