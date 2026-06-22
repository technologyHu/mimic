# Task 11：沙盒验证结果详细设计

## 目标

为生成技能包建立真实沙盒验证结果模型和 UI 展示。验证不仅检查结构，还要在临时目录或测试工作区运行技能的最小可执行路径，并在失败时给出明确原因和修复建议。

## 范围

包含：

- `verifySkillPackage`。
- `VerificationResult` 展示。
- 技能包生成后自动运行结构验证。
- 用户点击重新验证时重新计算结果。

不包含：

- 完整外部服务端到端测试。
- 测试账号或临时目录管理。

## 前置依赖和输出产物

前置依赖：

- Task 10 已生成可预览的 `SkillPackage`。
- Task 09 已提供候选能力的验证方式和风险说明。
- Task 04 已提供会话产物目录和技能包文件写入能力。

输出产物：

- `apps/desktop-ui/src/core/verification.ts` 中的结构验证、脚本存在性验证和验证报告模型。
- `VerificationResult` UI 展示和重新验证入口。
- `verification.json` 与 `verification-report.md` 的产物契约。

交接给后续任务：

- Task 12 在用户安装或导出前展示验证状态，并对失败状态给出确认提醒。
- Task 13 安装后可复用验证结果做安装记录。

## 技术和编程语言选型

- **TypeScript 纯函数验证**：首版验证和 UI 同进程，便于测试。
- **结构验证优先**：先验证技能包基本完整性，为后续 Rust 沙盒执行打基础。
- **React 条件渲染**：仅当存在验证结果时展示验证框。

## 模块边界

- `verification.ts` 只根据 `SkillPackage` 返回结果，不写文件、不执行命令。
- `SkillResultPanel` 展示验证状态，不生成验证结果。
- `App` 控制何时调用验证函数。

## 数据契约

- 验证通过：`status = "passed"`，`checkedOutputs` 包含所有检查文件路径。
- 验证失败：`status = "failed"`，`message` 可直接展示给用户，`suggestions` 至少包含一个下一步建议。
- `command` 字段是用户可读的验证动作描述，后续可替换成真实命令。
- `testInput` 记录本次验证检查的输入项。
- `executionResult` 记录执行状态、摘要和日志；首版结构检查可标记为 `not_run`。
- `reportArtifacts` 记录 `verification.json` 和 `verification-report.md` 的产物路径契约。

## 验证流程图

```mermaid
flowchart TD
  Skill["skill-package/"] --> Structure["结构验证"]
  Structure --> StructureOk{"结构通过？"}
  StructureOk -- "否" --> Failed["verification failed + 修复建议"]
  StructureOk -- "是" --> Sandbox["复制到临时沙盒目录"]
  Sandbox --> Run["运行 tests 或 dry-run"]
  Run --> Output{"输出符合预期？"}
  Output -- "是" --> Passed["verification passed"]
  Output -- "否" --> Failed
```

## 测试策略

- 包含 `SKILL.md` 时验证通过。
- 缺少 `SKILL.md` 时验证失败并给出建议。
- UI 测试生成技能包后显示 `结构检查通过`。

## 详细实施设计

### 验证层级

首版验证分两层：

1. 结构验证：`SKILL.md` frontmatter、`references/`、`scripts/`、`tests/`，以及目标 Agent 明确需要的可选元数据文件。
2. 沙盒验证：在临时目录复制技能包，运行测试命令或 adapter dry-run，检查输出。

### 验证结果展示

结果页应显示：

- `结构检查通过` 或 `结构检查失败`。
- 具体消息。
- 测试输入。
- 执行结果。
- 执行过程日志。
- 报告产物路径。
- 失败建议。

通过状态使用浅绿色提示，失败状态后续应使用警示样式。

### 重新验证

点击重新验证时：

- 如果存在 `skillPackage`，重新调用 `verifySkillPackage`。
- 更新 `verification` state。
- 给用户反馈。

### 失败建议原则

失败建议必须可执行。例如：

- “生成或恢复 SKILL.md 后重新验证。”

避免：

- “请修复错误。”
- “验证失败。”

### 后续真实沙盒验证

沙盒验证流程：

- 创建临时目录。
- 写入技能包。
- 写入测试 fixture。
- 运行技能包中的验证命令。
- 捕获 stdout/stderr。
- 检查输出产物。
- 生成或更新 `verification.json` 和 `verification-report.md`。

现有 `VerificationResult` 可以作为 UI 层结果摘要。

## 风险和约束

- 结构验证不能代表技能真的可完成任务，文案应避免过度承诺。
- 真实沙盒执行可以继续扩展 `VerificationResult`，例如耗时、临时目录、完整 stdout/stderr。
- 失败建议要保持具体，不能只说“重试”。

## 完成标准

- `verification.test.ts` 通过。
- 技能结果页能展示结构检查通过或失败。
- 重新验证按钮有可见反馈。
