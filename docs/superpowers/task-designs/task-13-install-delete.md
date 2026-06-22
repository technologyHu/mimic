# Task 13：Codex / Claude Code 安装目标和会话删除详细设计

## 目标

补齐首版本机文件操作闭环：把已生成技能包安装到用户确认的目标目录，并允许用户删除会话本地产物。该任务让“打开、导出、安装、删除”从 UI 意图进一步落到本机文件系统能力。

## 范围

包含：

- Rust `install_skill_package`。
- Rust `delete_session_artifacts`。
- Tauri 命令 `install_skill`。
- Tauri 命令 `delete_session`。
- 运行历史中的删除会话入口。
- 删除会话确认。
- 删除真实录屏、上下文事件、模型输入缓存和验证产物。

不包含：

- 自动发现 Codex / Claude Code 默认目录。
- 真实压缩包导出。
- 安装后校验 Agent 是否成功加载技能。
- 会话数据库。

## 前置依赖和输出产物

前置依赖：

- Task 04 已提供本机文件系统模块和路径安全规则。
- Task 10 已生成 `skill-package/`。
- Task 12 已提供高影响动作确认。

输出产物：

- `install_skill_package`、`delete_session_artifacts` 和对应 Tauri 命令。
- Codex 与 Claude Code 两类安装目标的路径参数、复制规则和错误处理。
- 运行历史中的删除入口、删除确认和删除后状态更新。

交接给后续任务：

- 进入真实 MVP 收尾：可手动检查目标目录、重新打开历史、确认会话产物被删除。

## 技术和编程语言选型

- **Rust 文件系统递归复制**：安装技能包需要复制目录树，Rust 标准库足够完成首版需求。
- **Rust 删除目录**：使用 `remove_dir_all` 删除会话产物目录。
- **Tauri 命令**：前端通过命令调用本机安装和删除能力。
- **TypeScript UI 确认**：删除是高风险动作，仍由前端确认后再调用。

## 模块边界

- `skill_package.rs` 实现纯文件系统复制和删除。
- `commands.rs` 暴露 Tauri 命令并把错误转成字符串。
- `RunHistory` 只发出删除请求，不直接删除。
- `App` 管理删除确认状态。

## 数据契约

- `InstallTarget` 支持 `Codex` 和 `ClaudeCode`。
- `install_skill_package(source_dir, target_root, target)` 返回实际安装目录。
- 目标根目录由调用方传入，避免首版硬编码用户环境路径。
- `delete_session_artifacts(session_dir)` 对不存在的目录应安全成功。

## 安装和删除流程图

```mermaid
flowchart LR
  Skill["skill-package/"] --> ConfirmInstall["确认安装目标目录"]
  ConfirmInstall --> Copy["递归复制到 Codex/Claude Code 目录"]
  Copy --> Installed["返回 installed path"]

  Session["sessions/<session-id>/"] --> ConfirmDelete["确认删除会话"]
  ConfirmDelete --> Delete["删除录屏、上下文、模型缓存、技能包、验证报告"]
  Delete --> Removed["会话产物已移除"]
```

## 测试策略

- Rust 测试创建临时源目录和目标目录，复制后断言 `SKILL.md` 存在。
- Rust 测试创建会话目录，删除后断言目录不存在。
- UI 测试在运行历史点击删除会话，断言出现 `确认删除会话`。

## 详细实施设计

### 安装目标抽象

`InstallTarget` 首版包含：

- `Codex`
- `ClaudeCode`

枚举用于记录用户意图和未来差异化安装逻辑。首版复制逻辑相同，但保留 target 参数，避免以后改接口。

### 安装路径策略

首版不自动猜测用户机器上的默认技能目录，而是由调用方传入 `target_root`。原因：

- Codex 和 Claude Code 的技能目录可能随版本和用户配置变化。
- 用户要求能够手动进入目录安装。
- 显式目标路径更符合安全确认模型。

### 目录复制规则

`install_skill_package`：

1. 从 `source_dir` 读取技能包目录名。
2. 在 `target_root` 下创建同名目录。
3. 递归复制所有文件和子目录。
4. 返回实际安装目录。

后续应补覆盖策略：

- 目标存在时提示覆盖。
- 或追加时间戳。
- 或要求用户选择。

### 删除会话规则

`delete_session_artifacts`：

- 如果目录存在，删除整个目录。
- 如果目录不存在，返回成功。
- 删除范围包括录屏、关键帧、OCR、上下文事件、模型请求缓存、技能包和验证报告。

这是幂等设计，便于 UI 重试。

### UI 删除确认

运行历史中的删除按钮只设置 `pendingAction = "delete-session"`。确认面板必须明确说明会删除：

- 录屏。
- 时间线。
- 技能包。
- 验证报告。

首版可只展示确认，不立即从历史列表移除；真实删除成功后再更新 UI 状态。

### 安全要求

实施时必须补路径保护：

- 删除路径必须位于 Mimic 会话产物根目录下。
- 安装目标必须由用户确认。
- 不允许静默覆盖目标目录。
- 删除前必须展示会话目录和包含的产物类型。

### 后续扩展

- 自动检测 Codex / Claude Code 候选目录。
- 安装前显示目标路径。
- 安装后打开目标目录。
- 删除改为移入废纸篓。
- 安装后运行 Agent 侧加载验证。

## 风险和约束

- 递归复制必须避免覆盖用户重要文件；后续应在目标已存在时提示覆盖或改名。
- 删除会话是破坏性操作，必须有明确确认；未来应考虑软删除或废纸篓。
- Codex / Claude Code 默认技能目录可能随用户配置不同，首版采用目标根目录参数化更稳。
- 路径安全校验要在实施时补强，避免路径穿越。

## 完成标准

- Rust 安装和删除测试通过。
- UI 能从运行历史触发删除确认。
- Tauri 注册 `install_skill` 和 `delete_session` 命令。
- 不经过用户确认不会安装或删除。
