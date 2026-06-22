# Task 24：真实沙盒验证执行详细设计

## 目标

将 Task 11 的结构预检升级为安装前的真实验证门禁：Mimic 必须在隔离工作区中执行技能包自带的验证脚本或 dry-run 入口，记录可审计结果，并且只有通过 `sandbox` 模式验证的技能包才能普通安装到 Codex 或 Claude Code。

## 范围

- 后端验证入口：`apps/desktop-host/src/skill_verifier.rs`
- Tauri 命令边界：`apps/desktop-host/src/commands.rs`
- 前端验证状态和安装门禁：`apps/desktop-ui/src/App.tsx`、`apps/desktop-ui/src/components/SkillResultPanel.tsx`
- 前端结构预检 fallback：`apps/desktop-ui/src/core/verification.ts`
- 覆盖测试：`apps/desktop-host/tests/task04.rs`、`tests/ut/verification.test.ts`、`tests/ut/app.test.tsx`

## 非目标

- 不在 Task 24 中实现容器化运行时、第三方包安装或完整网络 namespace。
- 不为任意用户自定义命令开放 shell 执行。
- 不把基础结构预检作为安装放行条件；基础预检只用于 UI fallback 和诊断。

## 验证策略

1. 解析受管 session 下的技能目录，只允许 `generated/<package>` 或 `skill-package/<package>`。
2. 先做结构检查：
   - `SKILL.md` 存在且 frontmatter 包含 `name`、`description`。
   - `references/task-model.json` 和 `references/capability-plan.json` 存在。
   - 存在一个最小验证入口。
3. 验证入口按优先级选择：
   - `scripts/verify.py`
   - `scripts/verify.js`
   - `scripts/run.py --dry-run`
   - `scripts/run.js --dry-run`
   - `tests/fixture.json`
   - `tests/fixtures.json`
4. `basic` 模式只执行结构预检并记录 `executionResult.status = "passed"`，但 `mode = "basic"`，不能安装。
5. `sandbox` 模式：
   - fixture-only 入口不启动外部进程，作为只读样例验证通过。
   - script 入口必须复制到临时隔离工作区后运行。
   - macOS 上必须通过 `sandbox-exec` 提供 deny-network 策略；不可用时不执行脚本并返回可解释失败。
   - 非 macOS 平台没有可用 deny-network 沙盒时不执行脚本并返回失败。

## 隔离和安全边界

- 所有 session id、package name 必须是安全名称，禁止路径穿越。
- 读取 session、技能目录和报告文件前拒绝 symlink。
- 复制技能目录时只复制普通文件和目录，单文件和总大小有上限。
- 脚本在临时工作区副本中运行，`cwd` 指向副本技能目录，`HOME` 和 `TMPDIR` 指向临时工作区。
- 进程使用固定 argv 调用 `python3` 或 `node`，不拼接 shell 字符串。
- 运行前静态阻止常见联网 API 和 URL 字面量；运行时再依赖 deny-network 沙盒。
- 环境变量使用 `env_clear()`，只传入最小 `PATH`、`HOME`、`TMPDIR`，不继承 API key、token、password 等 secret。
- stdout/stderr 输出必须截断并脱敏，常见 key-value secret 和 bearer token 写为 `[REDACTED]`。
- 超时后杀掉进程组，避免子进程逃逸。

## 结果契约

`verification.json` 和 `verification-report.md` 写入 session 根目录，必须包含：

- 顶层 `status`：`passed` 或 `failed`
- `mode`：`basic` 或 `sandbox`
- `executionResult.status`：`not_run`、`passed` 或 `failed`
- 实际命令文本或 fixture-only 标识
- `exitCode`
- `timedOut`
- 脱敏后的 `stdout`
- 脱敏后的 `stderr`
- `checkedOutputs`
- `suggestions`
- 可读的失败原因和恢复建议

安装门禁只接受：

- `mode = "sandbox"`
- `status = "passed"`
- `executionResult.status = "passed"`

缺失、不可读、过大、symlink、`basic`、`not_run` 或失败报告都必须拒绝安装。

## 前端行为

- 技能生成后可以先展示前端结构预检 fallback，提示普通安装前仍需真实沙箱验证。
- 用户点击“验证”时调用 Tauri `verify_skill`，传入 session id、package name、验证模式和验证模型配置。
- 验证结果面板展示命令、退出码/超时、stdout、stderr、检查项、报告路径和建议。
- 安装按钮只在 `sandbox` 验证通过后启用；后端仍保留同样门禁，避免绕过 UI。
- 如果后端验证命令无法启动，前端保存结构预检 fallback，且安装仍不可用。

## 测试策略

Rust 侧聚焦真实边界：

- 成功 dry-run 写入 `verification.json` 和 `verification-report.md`。
- 非零退出码记录 stderr、exit code 和建议。
- fixture-only 验证通过但不启动外部命令。
- basic 模式不执行脚本且不能安装。
- 缺失网络沙盒时不执行脚本，返回可解释失败。
- 常见网络 API 在执行前被阻止。
- secret env 不传给脚本，stdout/stderr secret 被脱敏。
- 超时杀掉进程组。
- 安装必须要求 passed sandbox verification。

TypeScript 侧聚焦 UI 契约：

- 前端 fallback 只返回 `mode = "basic"`，并提示安装前需要真实沙箱。
- `verify_skill` 调用携带 session、package、mode 和模型配置。
- 安装按钮在 basic 或 failed 状态下禁用，在 sandbox passed 状态下启用。
- 历史 session 重新验证继续走同一后端命令。

## 完成标准

- 真实沙盒验证在可用 macOS 沙盒环境中执行技能自带 dry-run，并记录完整结果。
- 网络隔离不可用时脚本绝不执行，用户能看到明确原因和恢复建议。
- secret 不进入子进程环境，输出被脱敏。
- `verification.json` 和 `verification-report.md` 都可作为审计材料。
- 普通安装必须由后端强制要求 `sandbox` 验证通过。
