# Task 19：Python core host 边界详细设计

## 目标

建立 Rust/Tauri 调用 Python core 的统一 host 边界，供 Task 20、21、22 和 24 复用。该边界负责受管路径校验、固定命令参数、超时控制、stdout/stderr 摘要、report 读取和错误归类。业务智能留在 Python core，Rust 不实现 video-analysis Agent、模型理解、能力计划或 Agent 调用逻辑。

## 范围

包含：

- 通用 Python command runner。
- Python core 子命令约定。
- 受管路径和 allow roots 校验。
- 临时 config/report 文件管理。
- stdout/stderr 摘要和敏感信息脱敏。
- 统一 failure report 读取和补全。
- Rust fake Python CLI 测试。

不包含：

- Python core 各业务命令实现。
- macOS 录屏、权限或上下文采集实现。
- UI 设计。
- 真实模型或 DeepAgent 调用。

## 前置依赖和输出产物

前置依赖：

- Task 04 已有 `generate_skill` Python 进程边界经验。
- Task 02 已定义 session/artifact 类型。
- Task 06 已提供模型配置和授权状态。

输出产物：

- Rust 通用 Python host helper，例如 `apps/desktop-host/src/python_host.rs`。
- Tauri commands 对 Python core 子命令的薄包装。
- 统一 report envelope 契约。
- fake CLI 测试夹具。

交接给后续任务：

- Task 20 使用 `analyze-video` 建立 video-analysis Agent 工具层。
- Task 21 继续复用 `analyze-video`，在 Python core 内创建真实 `video-analysis Agent` 并产出 `task-model.json`。
- Task 22 使用 `plan-capabilities`。
- Task 23 使用 `generate-skill`。

## 技术和编程语言选型

- **Rust/Tauri**：负责 host 边界，因为它持有桌面应用、受管目录和系统权限上下文。
- **Python core CLI**：通过固定 argv 接收输入路径，避免 shell 字符串。
- **serde_json**：写入 config 文件、读取 report 文件。
- **超时和进程管理**：Rust 控制进程生命周期，避免 Python 命令无限运行。
- **脱敏摘要**：Rust 和 Python 都要避免 API key、token、密码进入 report。

## 模块边界

- `python_host.rs` 只执行 Python 子命令，不理解业务 schema。
- `commands.rs` 负责把 Tauri request 转换为 Python host request。
- Python core 负责写 artifacts 和 report。
- UI 只读取 Tauri command 返回的摘要和产物路径。
- Rust 不拼接 prompt、不解析模型输出、不扫描能力候选。

## 数据契约

Python host request：

```rust
pub struct PythonCoreCommand {
    pub subcommand: String,
    pub session_dir: PathBuf,
    pub config_path: Option<PathBuf>,
    pub output_dir: Option<PathBuf>,
    pub report_path: PathBuf,
    pub timeout_seconds: u64,
    pub allowed_roots: Vec<PathBuf>,
}
```

固定命令形态：

```text
python3 -m mimic_core <subcommand>
  --session-dir <session-dir>
  [--config-path <config-path>]
  [--options-path <options-path>]
  [--output-dir <output-dir>]
  --report-path <report-path>
```

禁止：

- 任意 shell 字符串。
- shell redirection。
- 未校验的绝对路径。
- Python 写入 allow roots 之外。

统一 report envelope：

```json
{
  "status": "succeeded",
  "failureStage": null,
  "errorMessage": null,
  "artifacts": {},
  "stdoutSummary": "",
  "stderrSummary": "",
  "suggestions": []
}
```

## 流程图

```mermaid
flowchart TD
  UI["Tauri command request"] --> Validate["校验 session/output/config 路径"]
  Validate --> Config["写临时 config/options"]
  Config --> Spawn["spawn python3 -m mimic_core subcommand"]
  Spawn --> Wait{"超时或退出？"}
  Wait -- "超时" --> Kill["kill child + 摘要日志"]
  Wait -- "退出" --> Read["读取 report_path"]
  Kill --> Report["补失败 report"]
  Read --> Report
  Report --> Return["返回 UI 可读结果"]
```

## 测试策略

- Rust fake CLI 成功写 report，host 返回 artifacts。
- fake CLI 退出非零但写 failed report，host 返回 failed report 而不是丢失上下文。
- fake CLI 退出非零且没有 report，host 用 stdout/stderr 生成 fallback 错误。
- fake CLI 超时，host kill 子进程并写 timeout failure。
- config/report/output 路径越界时不启动 Python。
- symlink 指向受管目录外时拒绝。
- stdout/stderr 中包含 API key/token/password 时摘要脱敏。

## 详细实施设计

### 路径校验

Rust host 必须校验：

1. `session_dir` 是受管 session 目录。
2. `config_path` 和 `report_path` 位于 session 目录或受管 temp 目录。
3. `output_dir` 位于受管 session/output 目录。
4. 所有路径 canonicalize 后仍在允许 roots 中。
5. 拒绝已有 symlink report/output 入口。

### 配置文件写入

Tauri request 不直接变成 CLI 参数长 JSON。Rust 写入临时 config/options 文件，Python 只读取路径。这样可以：

- 避免命令行泄露配置。
- 简化参数 escaping。
- 统一脱敏和清理。

敏感配置只写入受管临时文件，并在命令结束后删除或保留脱敏副本。

### 进程管理

host 应支持：

- 默认 timeout。
- 每个子命令自定义 timeout。
- kill + wait。
- stdout/stderr capture。
- 多字节字符边界安全截断。

### Report 合并

如果 Python 写了 report，Rust 补充：

- `stdoutSummary`
- `stderrSummary`
- `durationMs`
- `commandLabel`

如果 Python 没写 report，Rust 生成 fallback failed report，`failureStage = "host"` 或 `"process"`。

## 风险和约束

- Python 环境可能找不到 `mimic_core`，错误必须转成用户可读提示。
- `openjiuwen` 依赖可能缺失，host 只报告依赖问题，不尝试在线安装。
- 不同子命令运行时间差异大，timeout 需要可配置。
- report 中不能保存完整 secret、prompt 或未授权上下文。

## 完成标准

- Rust host helper 覆盖 `analyze-video`、`plan-capabilities`、`generate-skill` 的固定命令形态。
- fake CLI 成功、失败、超时、无 report 和路径越界测试通过。
- 后续 Task 20/21/22/23 不需要重复实现 Python process 调用逻辑。
- 用户看到的错误能区分 Python 缺失、依赖缺失、业务失败、超时和路径安全拒绝。

## 当前实现状态

Task 19 已完成 host 边界的首版落地：

- `apps/desktop-host/src/python_host.rs` 提供统一 Python core 进程配置、子命令构造、timeout、stdio 摘要和脱敏工具。
- `apps/desktop-host/src/agent_orchestrator.rs` 已通过 `python -m mimic_core analyze-video`、`plan-capabilities` 和 `generate-skill` 三种固定子命令形态调用 Python core。
- `python/mimic_core/__main__.py` 已支持 `analyze-video`、`plan-capabilities`、`acquire-capability` 和 `generate-skill` dispatch。
- `python/mimic_core/plan_capabilities.py` 已由 Task22 替换为真实能力发现/计划入口，仍复用 Task19 host 边界。
- Rust fake CLI 和 Python package CLI 测试已覆盖 Task19 的固定 argv、report 读取、路径边界和 package dispatch。
