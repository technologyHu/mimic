# Task 22：DeepAgent 驱动的能力发现、获取和生成详细设计

## 目标

把能力发现、能力计划、外部能力获取和生成执行合并到 Task22。Python core 由基于 `openjiuwen.harness.DeepAgent` 的 `capability-planning Agent` 主导：读取审查后的任务模型和 Task21 evidence，理解当前任务需要哪些 skill、工具、MCP 或 CLI；通过本机扫描、网页搜索/获取、GitHub 搜索/下载、浏览器使用等工具发现候选；输出当前任务需要的详细能力信息；在用户确认后，下载/安装或生成相应能力。所有候选和执行动作仍必须经过 Mimic 的安全、授权、schema 和 Rust allowlist 执行层校验，不能因为 Agent 建议而绕过确认或权限边界。

## 范围

包含：

- `python/mimic_core/capability_discovery.py`。
- `python/mimic_core/capability_planner.py`。
- `python/mimic_core/capability_planning/agent.py`。
- `python/mimic_core/capability_planning/tools.py`。
- `python/mimic_core/capability_execution.py`。
- Python CLI：`python -m mimic_core plan-capabilities`。
- Python CLI：`python -m mimic_core acquire-capability`。
- Rust/Tauri host wrapper 调用 Python core。
- Rust/Tauri 外部工具获取、下载安装和 adapter/skill 生成执行层。
- TypeScript 能力计划展示适配。
- 本机工具、项目 SDK、MCP 配置、已有 skills、常见 skill/CLI/MCP 来源、网页/GitHub 建议候选、下载/安装候选和生成候选。

不包含：

- 未经用户确认的下载、安装、写入或执行。
- 最终产品 skill-package 生成；Task 23 处理。
- 绕过结构化 allowlist 的任意 shell 执行。
- 大规模远程搜索爬取或无边界浏览。
- 绕过系统权限的扫描。

## 前置依赖和输出产物

前置依赖：

- Task 21 已生成可审查的 `task-model.json`。
- Task 08 已允许用户确认或修正任务模型。
- Task 04 已提供 Rust Python host 边界。
- Task 12 提供高影响动作确认流。

输出产物：

- `capability-discovery.json`，记录 Agent 工具发现到的资源和证据。
- `capability-plan.json`，记录当前任务需要的 skill、工具、MCP、CLI 详细信息和候选策略。
- `capability-acquisition-plan.json`，记录经用户确认前展示的下载、安装或生成动作。
- `capability-acquisition-report.json`，记录下载、安装、生成、失败和回滚信息。
- `capability-report.json`。
- Python discovery/planner/execution pytest。

交接给后续任务：

- Task 23 将已获取或已生成的能力作为 skill-creator 生成上下文。
- Task 24 使用能力计划里的验证策略做沙盒验证。

## 技术和编程语言选型

- **Python core**：封装 `capability-planning Agent`、工具、扫描、过滤、排序、候选校验和获取/生成计划，便于独立复用和 pytest。
- **Pydantic**：定义 `CapabilityResource`、`CapabilityCandidate`、`CapabilityPlan` 和 report。
- **openjiuwen DeepAgent**：直接调用 `openjiuwen.harness.create_deep_agent` 创建 `capability-planning Agent`，模型调用、Agent 创建和执行均基于 openjiuwen。
- **Rust host**：传入允许扫描的 roots 和环境摘要，阻止 Python 任意访问用户文件系统；在用户确认后执行结构化 allowlist 下载、安装、写入和 adapter 生成动作。
- **TypeScript UI**：展示能力计划、获取/安装/生成计划、二次确认、执行状态和失败恢复建议。

## 模块边界

- `capability_planning/agent.py` 负责直接调用 `openjiuwen.harness.create_deep_agent`，创建和执行 `capability-planning Agent`。
- `capability_planning/tools.py` 负责把本机扫描、网页搜索/获取、GitHub 搜索/下载、浏览器使用能力封装为 Agent tools。
- `capability_discovery.py` 负责确定性资源发现和证据归一化，不负责选择最终路径。
- `capability_planner.py` 负责 Agent 输出校验、候选排序、拒绝规则、授权判断和 `selectedCandidateId`。
- `capability_execution.py` 负责把确认后的 `install` / `generate` 候选转换为结构化获取计划和 Python 侧 report，不直接执行任意 shell。
- 能力计划 Agent 可以使用 openjiuwen 模型理解任务和解释候选，但最终输出必须由 Pydantic schema 和 Mimic 安全规则复核。
- `apps/desktop-host/src/capability_discovery.rs` 退化为 Python host wrapper 和路径安全层。
- `apps/desktop-host/src/tool_installation.rs` 负责执行确认后的 allowlist 安装、下载、写入和 adapter/skill 生成动作，并记录可审计日志。
- `apps/desktop-ui/src/core/capabilityPlan.ts` 退化为类型/展示适配或迁移期兼容。
- `apps/desktop-ui/src/core/actionConfirmations.ts` 和 `ActionConfirmationPanel.tsx` 负责展示二次确认和执行状态。

## 数据契约

Python CLI：

```bash
python -m mimic_core plan-capabilities \
  --session-dir <session-dir> \
  --options-path <capability-options.json> \
  --report-path <capability-report.json>
```

执行经确认的能力获取：

```bash
python -m mimic_core acquire-capability \
  --session-dir <session-dir> \
  --plan-path <capability-acquisition-plan.json> \
  --report-path <capability-acquisition-report.json>
```

`capability-options.json` 至少包含：

```json
{
  "allowedNetworkSearch": false,
  "allowedInstall": false,
  "requiresCredential": false,
  "credentialHints": [],
  "projectDir": "/managed/project",
  "skillRoots": [],
  "mcpConfigRoots": [],
  "allowedRoots": []
}
```

候选 kind：

- `reuse`
- `install`
- `generate`
- `authorize`
- `reject`

`generated-skill` 和 `generated-tool` 是能力类型，不是新的候选 kind；它们对应的候选 kind 为 `generate`。

每个候选必须包含：

- `source`
- `trustLevel`
- `permissionNeeds`
- `risks`
- `authorizationState`
- `verification`
- `reason`

`capability-plan.json` 还必须显式表达当前任务需要的能力清单：

```json
{
  "requiredCapabilities": [
    {
      "id": "browser-automation",
      "type": "skill",
      "name": "browser-control",
      "purpose": "Use a browser to inspect and interact with the target web app.",
      "source": {
        "kind": "known-skill-source",
        "url": "https://github.com/anthropics/skills"
      },
      "status": "reuse",
      "permissionNeeds": ["browser"],
      "verification": ["Run a smoke task against a local URL"]
    }
  ],
  "candidates": [],
  "acquisitionPlanRefs": []
}
```

能力类型包括：

- `skill`
- `tool`
- `mcp`
- `cli`
- `sdk`
- `generated-skill`
- `generated-tool`

`capability-acquisition-plan.json` 必须表达确认前需要展示给用户的执行细节：

```json
{
  "candidateId": "install-browser-cli",
  "kind": "install",
  "source": "https://github.com/example/browser-cli",
  "version": "1.2.3",
  "checksumDescription": "GitHub release checksum or package lock hash",
  "command": {
    "program": "npm",
    "args": ["install", "--prefix", "<managed-dir>", "browser-cli@1.2.3"]
  },
  "writeLocations": ["<session-dir>/capabilities/browser-cli"],
  "uninstall": "Remove managed capability directory and package lock entry",
  "rollback": ["Delete written files", "Restore previous capability registry"],
  "requiresUserConfirmation": true
}
```

执行 report 至少包含：

- `status`
- `candidateId`
- `stdout`
- `stderr`
- `exitCode`
- `installedPaths`
- `generatedPaths`
- `failureReason`
- `rollback`

## 流程图

```mermaid
flowchart TD
  Task["task-model.json"] --> Agent["capability-planning Agent"]
  Evidence["trace/evidence"] --> Agent
  Options["capability-options.json"] --> Agent
  Agent --> Tools["Agent tools"]
  Tools --> Local["local CLI/SDK/MCP/skills scan"]
  Tools --> Web["web search/fetch"]
  Tools --> GitHub["GitHub search/download metadata"]
  Tools --> Browser["browser-use capability"]
  Tools --> SkillCreator["skill-creator SKILL.md guidance"]
  Local --> Resources["capability-discovery.json"]
  Web --> Resources
  GitHub --> Resources
  Browser --> Resources
  SkillCreator --> Resources
  Resources --> Guard["schema + safety + authorization guard"]
  Agent --> Draft["draft requiredCapabilities + candidates"]
  Draft --> Guard
  Guard --> Unsafe{"不安全或未授权？"}
  Unsafe -- "是" --> Reject["reject/authorize 候选"]
  Unsafe -- "否" --> Reuse["reuse/install/generate 候选"]
  Reuse --> Select["排序并选择 recommended"]
  Reject --> Select
  Select --> Plan["capability-plan.json"]
  Plan --> Confirm{"用户确认获取/安装/生成？"}
  Confirm -- "否" --> Stop["保留计划，不执行"]
  Confirm -- "是" --> Acquisition["capability-acquisition-plan.json"]
  Acquisition --> Exec["Rust allowlist 执行层"]
  Exec --> Report["capability-acquisition-report.json"]
```

## Agent 设计

`capability-planning Agent` 的职责：

1. 理解 Task21 生成并由用户确认后的任务目标、关键动作、workflow 和 evidence。
2. 判断完成该任务需要哪些 skill、工具、MCP、CLI、SDK 或生成能力。
3. 查询常见来源和本机来源，输出每项能力的名称、用途、来源、安装/复用方式、权限需求、风险、验证方式和推荐状态。
4. 当没有合适资源时，提出 `generated-skill` 或 `generated-tool` 候选，并生成可审查的生成计划。
5. 对需要 skill 生成的候选，引用 skill-creator 的 `SKILL.md` 创建规范，生成候选 skill 的意图、触发条件、输入输出、目录草案和测试提示。
6. 对用户确认后的 `install` / `generate` 候选，输出结构化获取计划，交给 Rust allowlist 执行层完成下载、安装或写入受管目录。

Agent 创建方式：

```python
from openjiuwen.harness import create_deep_agent

agent = create_deep_agent(
    name="capability-planning",
    instructions=build_capability_planning_instructions(),
    tools=get_capability_planning_tools(),
    model_config=safe_model_config,
)
```

Agent 必须知道的常见来源：

- Skill 源：本机 Codex/Claude/OpenJiuwen skill roots、Anthropic skills repository、项目 `.agents/skills`、用户配置 skill roots。
- CLI 源：PATH 中允许扫描的 CLI、项目 manifest 暗示的 CLI、包管理器元数据、GitHub release/README 中的安装说明。
- MCP 源：本机 MCP config roots、项目 MCP 配置、常见 MCP server registry/GitHub repository、openjiuwen harness 暴露的 MCP/tool discovery 信息。
- 浏览器/网页能力：网页搜索、URL fetch、浏览器打开/观察/交互能力，用于确认文档、工具说明、安装入口和验证方式。

Agent 工具建议：

- `scan_local_cli_tools(allowed_roots, allowed_path_entries)`
- `scan_project_manifests(project_dir)`
- `scan_skill_roots(skill_roots)`
- `scan_mcp_configs(mcp_config_roots)`
- `web_search_capabilities(query, limit)`
- `fetch_capability_page(url)`
- `github_search_repositories(query, limit)`
- `github_download_metadata(repo, ref_or_release)`
- `browser_inspect_url(url, goal)`
- `load_skill_creator_reference()`
- `build_acquisition_plan(candidate_id)`
- `generate_managed_skill_or_tool(candidate_id, destination)`

工具返回值必须是证据化 JSON，包含来源 URL/path、摘要、风险、权限需求和可信度；不得返回未脱敏的 secret、私有文件正文或越界路径内容。

下载/安装/生成工具必须遵守：

- 只写入 session 或 Rust host 指定的 managed capability 目录。
- 只接受结构化 program/args，不接受任意 shell 字符串。
- GitHub 下载必须记录 repository、ref/release、checksum 或可验证来源。
- 生成 skill 时必须保留 skill-creator reference 摘要和生成理由。
- 执行前必须由 UI 展示 `capability-acquisition-plan.json` 并获得用户确认。

## 测试策略

- pytest 使用临时 PATH 和 fake CLI，断言发现 `reuse` 候选。
- pytest 使用 fake `pyproject.toml`、`package.json`、`Cargo.toml`，断言发现 SDK/项目能力。
- pytest 使用 fake skill root，断言发现已有 skill 且读取 frontmatter。
- pytest 覆盖 symlink、路径越界、大文件和敏感路径脱敏。
- pytest 覆盖需要凭据时生成 `authorize` 候选。
- pytest 使用 fake openjiuwen DeepAgent，断言 Agent 被创建为 `capability-planning` 且挂载本机扫描、网页搜索、GitHub、浏览器和 skill-creator reference 工具。
- pytest 使用 fake web/GitHub/browser tools，断言 Agent 输出会被 schema 和安全规则复核。
- pytest 覆盖不安全关键词时生成 `reject` 并优先选择。
- pytest 覆盖 `capability-acquisition-plan.json` 生成、拒绝未确认执行和 managed path 限制。
- Rust 测试 fake Python CLI，断言 roots 参数固定且 report 读取正确。
- Rust 测试 tool installation allowlist，断言不会执行任意 shell 字符串，安装失败有 stdout/stderr/exitCode/rollback。
- UI 测试二次确认面板展示来源、版本、校验方式、命令、写入位置、卸载和回滚建议。

## 详细实施设计

### 能力发现

发现来源：

1. PATH 中允许列表内的 CLI。
2. 项目 manifest 中的 SDK/依赖。
3. MCP config roots。
4. Codex/Claude/OpenJiuwen skills roots。
5. 常见 skill/CLI/MCP 来源。
6. 用户允许时的网页搜索、URL fetch、GitHub 搜索和浏览器检查建议。

扫描必须限制：

- 最大文件大小。
- 最大目录深度。
- 禁止 symlink escape。
- 只扫描 Rust host 传入 roots。

### 候选生成

生成顺序：

1. Agent 先从任务模型提取 `requiredCapabilities`。
2. 对每个能力查询本机 skill、CLI、SDK、MCP 和项目依赖，命中安全资源时生成 `reuse`。
3. 若本机没有资源，且允许网络搜索，查询网页/GitHub/常见来源，生成 `install` 建议或带远程来源证据的 `reuse` 建议。
4. 若需要凭据、浏览器、文件系统、网络或系统权限，生成 `authorize`。
5. 若没有合适资源但可以由 Mimic 生成，生成 kind 为 `generate`、能力类型为 `generated-skill` 或 `generated-tool` 的候选；其中 `generated-skill` 必须带上 skill-creator 输入摘要。
6. 如果命中不安全规则，生成 `reject` 并优先选择。

### 获取、安装和生成执行

执行顺序：

1. 只对用户选择并确认的 `install` / `generate` 候选创建 `capability-acquisition-plan.json`。
2. UI 展示来源、版本、校验方式、命令、写入位置、卸载建议和回滚建议。
3. Rust allowlist 执行层校验 program/args、目标路径、checksum、写入目录和权限需求。
4. 下载或安装外部 CLI/tool/MCP 时，只写入 managed capability 目录或用户确认的目标位置。
5. 生成 skill/tool 时，Python core 根据 Agent 输出和 skill-creator reference 生成草案，Rust 只允许写入受管目录。
6. 执行结果写入 `capability-acquisition-report.json`，包括 stdout/stderr、exitCode、installedPaths、generatedPaths、失败原因和 rollback。
7. 获取失败不影响原始 `capability-plan.json`，但必须把失败候选标记为 unavailable，并给出恢复建议。

### 选择规则

默认选择：

- 不安全任务：`reject`。
- 需要凭据：优先 `authorize`，避免静默选择执行路径。
- 有高可信本机能力：优先 `reuse`。
- 无本机能力：优先 `generate`。
- 安装和生成候选必须等用户确认，不能自动执行。

### 模型和 Agent 使用

Agent 可用于：

- 理解任务需要的能力类别和边界。
- 选择搜索关键词、搜索来源和浏览器检查目标。
- 总结候选理由和验证策略。
- 对候选进行解释性排序。
- 为 `generated-skill` 候选组织 skill-creator 所需的意图、触发条件、输入输出和测试提示。
- 为确认后的获取动作生成结构化 acquisition plan。

Agent 不可用于：

- 绕过拒绝规则。
- 绕过用户授权。
- 直接绕过 Rust allowlist 执行安装。
- 写入未受管目录或用户未确认的最终 skill/adapter 文件。
- 把网页/GitHub 下载内容直接当作可信代码执行。

## 风险和约束

- 能力发现容易触及隐私路径，必须由 Rust host 限定 roots。
- 远程建议不能等同于执行安装，必须经过用户确认和 Rust allowlist。
- 生成 adapter/skill 候选只有在用户确认后才能写入受管目录，且默认不自动执行生成代码。
- Agent 搜索和浏览可能返回不可信或过期信息，必须保留来源、时间和验证方式。
- Agent 输出失败时必须回退到确定性规则，或写出明确 failed report。
- GitHub 下载只允许下载 metadata、README、release 信息或用户确认后的候选包；安装必须记录校验方式和回滚建议。

## 完成标准

- `tests/ut/test_capability_discovery.py` 通过。
- `tests/ut/test_capability_planner.py` 通过。
- `tests/ut/test_capability_planning_agent.py` 通过，使用 fake openjiuwen DeepAgent、fake web/GitHub/browser tools 验证契约。
- `tests/ut/test_capability_execution.py` 通过。
- Rust host wrapper 测试通过。
- Rust tool installation allowlist 测试通过。
- UI 二次确认测试通过。
- `capability-plan.json` 能基于真实环境和 Agent 搜索结果产生 `requiredCapabilities` 以及 reuse/install/generate/authorize/reject 候选。
- 用户确认后能生成 `capability-acquisition-plan.json`，并下载/安装或生成对应能力到受管目录。
- `capability-acquisition-report.json` 记录 stdout/stderr、退出码、安装路径、生成路径、失败原因和回滚建议。
- `generated-skill` 候选包含 skill-creator `SKILL.md` 所需的意图、触发条件、输入输出和测试提示摘要。
- 无用户确认时不会下载、安装或执行外部工具。

## 当前实现状态

Task 22 已完成首版落地：

- `python -m mimic_core plan-capabilities` 已从 stub 改为真实 Python core 入口。
- Python core 会读取 `task-model.json`、可选 `trace.json` 和 `capability-options.json`，写出 `capability-discovery.json`、`capability-plan.json` 和 report。
- 新增 `capability-planning Agent` 模块，直接 lazy import `openjiuwen.harness.create_deep_agent`，并挂载本机扫描、网页/GitHub/浏览器契约工具和 skill-creator reference 工具。
- openjiuwen 不可用或 Agent 输出失败时，自动降级 deterministic fallback；只有输入缺失或写入失败才返回 failed report。
- deterministic fallback 会生成 `requiredCapabilities`、reuse/install/generate/authorize/reject 候选、`selectedCandidateId` 和 `generated-skill` 的 skill-creator 输入摘要。
- 新增 `python -m mimic_core acquire-capability`，用于校验 `capability-acquisition-plan.json` 并写出 preview report；真实安装/写入仍由 Rust allowlist 执行层和 UI 二次确认控制。
- Rust `tool_installation.rs` 和 UI `tool-installation` 确认流已作为 Task22 执行层保留并通过回归测试。

当前未做真实外部联网/GitHub 下载/浏览器操作；这些能力已作为 Agent tool 契约暴露，确定性 fallback 不会执行网络、下载、安装或越界写入。
