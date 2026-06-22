# Task 15：多会话历史持久化、重新验证和重新生成详细设计

## 状态

完成首版，并已完成历史加载可靠性优化。

该任务在 Task 14 之后补齐历史会话闭环：应用启动后从 Rust 受管 session root 列出多条历史，打开历史会话时恢复任务模型、能力计划、技能包、生成报告和验证报告，并允许用户基于历史产物重新验证或重新生成技能包。

## 目标

让用户可以把 Mimic 当作可审计的技能生成工作台使用，而不是一次性生成器。历史会话必须可回看、可删除、可重新验证，也必须能在技能包缺失但任务模型和能力计划仍存在时重新生成。

## 范围

包含：

- 多条受管 session 的启动加载和历史列表展示。
- 按 `updatedAt` 倒序展示历史。
- 忽略无效 session、`session.json` 与目录名不匹配的 session。
- 打开历史 session 并加载 `session.json`、`trace.json`、`task-model.json`、`capability-plan.json`、技能包目录、`generation-report.json` 和 `verification.json`。
- 将历史任务模型、能力计划、技能包、生成报告和验证状态恢复到技能页。
- 对历史技能包执行 `verify_skill`。
- 基于历史任务模型和能力计划执行 `generate_skill` 重新生成。
- 删除历史 session 后清理列表和当前技能页导出/安装状态。
- 后端历史 artifact 只允许从 Rust 受管 session root 读取。
- 拒绝 symlink、路径逃逸、超大 JSON、超大技能文件和过多技能文件。

不包含：

- 会话数据库或索引服务。
- 历史详情独立路由。
- 软删除/废纸篓。
- 自动迁移旧 session schema。
- 对损坏历史进行 UI 内修复。

## 模块边界

### Rust host

`apps/desktop-host/src/skill_package.rs` 负责受管文件系统边界：

- `list_managed_sessions(sessions_root)`：扫描 session root 下的一级目录，只接受目录名与 `session.json.id` 一致的 session，并返回 artifact index。
- `list_managed_sessions_with_limit(sessions_root, limit)`：同样扫描受管 session root，但在稳定排序后截断，避免大量历史 session 一次性进入 UI/IPC。
- `list_managed_sessions_page(sessions_root, offset, limit)`：提供可测试分页入口，为未来 UI 分页或轻量索引迁移预留稳定契约。
- `load_managed_session_artifacts(sessions_root, session_id)`：通过受管 session id 加载历史 artifact。
- `save_session_verification_result(sessions_root, session_id, verification)`：保存验证结果到受管 session 的 `verification.json`。
- `delete_session_artifacts(sessions_root, session_id)`：删除受管 session 目录。

`apps/desktop-host/src/commands.rs` 只暴露 Tauri 命令：

- `list_sessions`
- `list_sessions_page`
- `load_session_artifacts`
- `save_verification_result`
- `verify_skill`
- `delete_session`

### TypeScript UI

`apps/desktop-ui/src/core/historyStore.ts` 是后端历史 payload 的防御性 normalizer：

- `createHistorySessionSummary`
- `createHistorySessionSummaries`
- `createLoadedHistorySession`

`apps/desktop-ui/src/App.tsx` 负责历史生命周期：

- 启动时调用 `list_sessions`。
- 打开历史时调用 `load_session_artifacts`。
- 使用请求 id 防止较慢的旧历史 load 覆盖较新的 session。
- 删除时取消待处理历史 load，并清理已打开历史 session 的技能页状态。
- 重新验证调用 `verify_skill`，后端失败时回退结构预检并保存结果。
- 重新生成复用历史 `taskModel` 和 `capabilityPlan`，调用既有 `generate_skill` 流程。

`apps/desktop-ui/src/components/RunHistory.tsx` 只展示历史列表并发出打开/删除意图，不直接读写本地文件。

## 数据契约

### HistorySessionEntry

```ts
type HistorySessionEntry = {
  session: RecordingSession;
  artifacts: {
    trace: boolean;
    taskModel: boolean;
    capabilityPlan: boolean;
    generationReport: boolean;
    skillPackage: {
      exists: boolean;
      name: string | null;
      path: string | null;
    };
    verification: boolean;
  };
};
```

### LoadedSessionArtifacts

```ts
type LoadedSessionArtifacts = {
  session: RecordingSession;
  traceEvents: TraceEvent[] | null;
  taskModel: TaskModel | null;
  capabilityPlan: CapabilityPlan | null;
  skillPackage: SkillPackage | null;
  generationReport: SkillGenerationReport | null;
  verification: VerificationResult | null;
};
```

## 历史流程

```mermaid
flowchart TD
  Start["应用启动/刷新"] --> List["list_sessions"]
  List --> Normalize["historyStore 过滤无效项并按 updatedAt 倒序"]
  Normalize --> History["RunHistory 展示多会话"]
  History --> Open["打开历史 session"]
  Open --> Load["load_session_artifacts"]
  Load --> Restore["恢复技能页/审查页必要状态"]
  Restore --> Verify["重新验证当前技能包"]
  Restore --> Regenerate["基于历史 task/capability 重新生成"]
  History --> Delete["确认删除 session"]
  Delete --> Clear["清理列表、技能页、导出/安装状态"]
```

## 安全规则

- session id 必须通过安全名称校验，不能包含路径分隔符或 `..`。
- session root 和 session dir 都拒绝 symlink。
- artifact 必须 canonicalize 后位于受管 root 之内。
- `session.json.id` 必须等于目录名，否则列表忽略、加载拒绝。
- JSON artifact 使用 `O_NOFOLLOW` 打开并限制为 1 MiB。
- 必需的 `session.json` 必须可解析且 id 匹配；可选 JSON artifact 如果内容损坏，会按缺失处理并允许历史 session 部分加载。
- symlink、路径逃逸、超大 JSON 和非受管路径仍属于安全错误，不能被降级为缺失。
- 技能包预览文件使用受管技能包目录递归读取，拒绝 symlink 和非普通文件。
- 单个技能包预览文件限制为 512 KiB。
- 历史技能包预览最多读取 128 个文件，避免异常目录耗尽内存。
- 技能包预览超出大小或数量上限时，历史 session 仍可打开，只是不返回技能包预览。
- 删除只接受受管 session root 下的 session id，不接受任意路径。

## 当前实现状态

已完成：

- 后端受管历史列表、加载、验证保存和删除命令。
- 历史列表稳定排序，并在后端提供默认上限、limit 和 offset 分页入口，避免大量 session 一次性返回。
- 历史列表 artifact index。
- 历史加载恢复 trace、task model、capability plan、skill package、generation report、verification。
- 历史加载对损坏的可选 JSON artifact 做部分恢复：损坏的 task/capability/generation/verification 视为缺失，session 本身和其它健康 artifact 仍可打开。
- 历史技能包预览超出大小或数量限制时按缺失处理，避免单个异常技能包阻断整个历史会话。
- 历史技能包重新验证。
- 历史任务重新生成技能包。
- 删除历史 session 后隐藏列表项，并清理已打开 session 的技能页状态。
- 前端防御性 normalizer 对后端列表做无效项过滤和更新时间排序。
- 后端大小、数量、symlink 和路径边界测试。

后续增强：

- 当前仍以文件系统扫描作为索引；后端已有默认返回上限和分页命令，后续大量 session 时可增加轻量索引文件。
- 损坏的可选 JSON artifact 已可部分加载；但 UI 目前只表现为对应 artifact 缺失，还没有展示“该 artifact 损坏”的诊断标签或修复入口。
- 技能包预览超限已可部分加载；但 UI 目前只表现为“技能包预览缺失”，还没有展示具体超限原因。
- 重新生成沿用当前模型配置，不保证与历史生成时配置完全一致。
- 删除是硬删除；未来应考虑移入废纸篓或可恢复删除。
- 历史列表刷新目前只在应用启动时自动发生；删除会本地更新，外部文件变化不会实时同步。

## 测试覆盖

- `apps/desktop-host/tests/task04.rs`
  - 多 session 列表和 artifact index。
  - id mismatch 忽略/拒绝。
  - 历史 artifact 加载。
  - 历史列表稳定排序、limit 和 offset 分页。
  - 损坏可选 JSON artifact 的部分加载。
  - 技能包预览超限时的部分加载。
  - 删除后不可列表/不可加载。
  - JSON symlink 拒绝。
  - JSON 大小上限。
  - 技能文件大小上限。
  - 技能包文件数量上限。
- `tests/ut/historyStore.test.ts`
  - 后端历史 payload normalizer。
  - 无效历史项过滤。
  - 按更新时间倒序。
  - loaded artifact normalizer。
- `tests/ut/app.test.tsx`
  - 多条历史展示。
  - 历史加载失败提示。
  - 慢请求不能覆盖新打开 session。
  - 删除期间慢请求不能恢复已删除 session。
  - 打开历史 session 后重新验证和重新生成。
  - 缺少技能包时仍可重新生成。
  - 删除历史 session 后列表和技能页状态清理。

## 完成标准

- 启动/刷新能列出多条受管历史 session，按更新时间排序。
- 无效、不匹配或伪造 session 不进入历史列表。
- 打开历史 session 能恢复审查和技能页必要状态。
- 历史技能包可重新验证，验证结果可保存。
- 历史任务可重新生成技能包。
- 删除历史 session 后不能从应用入口继续打开，当前技能页状态清理。
- 历史加载遵守 Rust 受管 root 和 artifact 安全限制。
