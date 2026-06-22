# Task 17：真实 macOS 权限中心详细设计

## 状态

首版完成。

Task17 现在提供一个真实、结构化、可测试的权限中心闭环：Rust host 只负责返回权限报告，前端只消费结构化状态并展示授权/降级说明，不在 TypeScript 中调用危险系统 API。

## 目标

- Screen Recording 和 Accessibility 使用平台相关查询结果，不再把权限中心当作 pending stub。
- 非 macOS 或无法判断时返回明确的 `unknown` / `restricted`，避免假装 `granted`。
- 浏览器 URL、文件事件、剪贴板、终端历史等采集器有可解释状态、用途、访问范围和降级路径。
- 权限缺失或权限命令失败不能中断录制、上传、分析和技能生成流程。
- Collector 的 `authorized` 状态由权限报告同步，只有真实 `granted` 才自动授权系统级采集器；剪贴板仍由 Mimic 开关控制。

## Host 设计

入口：

- `check_permissions() -> PermissionReport`
- `check_screen_recording_permission() -> PermissionState`

结构：

- `name`: native permission key，例如 `screenCapture`、`accessibility`
- `granted`: 只有平台 API 明确可用时才为 `true`
- `status`: `granted`、`denied`、`restricted`、`unknown`、`pending`
- `reason`: 人可读状态解释
- `accessScope`: 采集边界
- `usage`: 用途
- `dataLeavesDevice`: 采集器本身是否导致数据离开本机
- `degradation`: 未授权或不可用时的降级路径

macOS 查询：

- Screen Recording 使用 `CGPreflightScreenCaptureAccess()`
- Accessibility 使用 `AXIsProcessTrusted()`

平台 fallback：

- 非 macOS Screen Recording 返回 `unknown`
- 非 macOS Accessibility 返回 `restricted`
- Browser URL 当前为 `unknown`
- File events 和 terminal history 当前为 `restricted`
- Clipboard 当前为 `unknown`，并说明无独立 TCC 权限、受 Mimic 开关控制

## UI 设计

权限中心展示两层状态：

- Collector 开关：用户是否希望启用采集器。
- System permission：系统或平台授权状态。

权限刷新成功时：

- `App.refreshNativePermissionState()` 调用 `checkNativePermissions()`
- 每个权限写入 `PermissionStates`
- 映射到 collector 后，同步 `authorized = status === "granted"`
- 剪贴板不自动同步授权，因为它没有独立系统授权且默认不开启敏感采集

权限刷新失败时：

- 设置页展示“权限状态暂不可用”摘要
- 现有 permission state 保持 `unknown` / `restricted`
- 录制、上传、分析和技能生成流程继续执行，依赖各阶段自己的错误处理和降级路径

授权引导：

- Screen Recording 和 Accessibility 提示用户前往系统设置 > 隐私与安全性授权
- Browser URL、文件事件、剪贴板、终端历史说明需要 Mimic 开关、显式目录授权或显式导入

## 测试覆盖

- `tests/ut/nativePermissions.test.ts`
  - native permission name 到前端 permission key 映射
  - `pending`、`denied`、`restricted`、`unknown` 状态映射
  - 不信任 `status: "granted"`，必须 `granted: true` 才映射为授权
  - 保留 access scope、usage、degradation 等解释字段

- `tests/ut/app.test.tsx`
  - 设置页展示真实权限查询结果
  - 剪贴板即使 native 返回 granted 也不会自动授权 collector
  - 权限查询失败时展示降级说明，不阻断 UI

- `apps/desktop-host/tests/task04.rs`
  - `check_permissions()` 返回六类权限/采集器边界
  - Screen Recording 返回真实或平台 fallback 状态
  - 非 macOS Screen Recording 为 `unknown`
  - 非 macOS Accessibility 为 `restricted`
  - Clipboard、terminal 等非 TCC 采集器有明确解释和降级路径

## 剩余风险

- macOS API 对 Screen Recording / Accessibility 的未请求、拒绝、MDM 策略限制区分能力有限；首版统一解释为未授权或不可用。
- Browser URL 还没有真实浏览器适配器或扩展，仅报告边界。
- 文件事件目录授权还依赖用户输入目录，未接入系统级目录 picker 的持久授权模型。
- 终端历史不做静默读取，后续需要设计显式导入或命令摘要授权工作流。
- 权限刷新发生在启动时；后续可加手动刷新按钮或监听 app focus 后刷新。
