# Task 25：端到端验收、真实 macOS 冒烟测试和打包详细设计

## 目标

把 Mimic MVP 从“单元测试和局部集成测试通过”推进到“真实 macOS 机器可验收”。Task 25 交付一条可重复执行的验收路径：从上传样例视频或真实录屏开始，经过模型理解、能力计划、技能生成、沙盒验证、导出或安装确认，到历史重新打开和删除会话，并补齐 macOS bundle 元数据和 debug 打包/签名说明。

## 范围

- 半自动 mock 冒烟脚本：`tests/e2e/macos-mvp-smoke.mjs`
- mock 输入和验收步骤 fixture：`tests/e2e/fixtures/mock-upload-session.json`
- E2E 使用说明：`tests/e2e/README.md`
- 真实 macOS QA 手册和执行记录：`docs/superpowers/qa/macos-mvp-smoke-test.md`
- npm 脚本入口：`package.json`
- Tauri bundle 配置：`apps/desktop-host/tauri.conf.json`
- debug `.app` ad-hoc 签名辅助：`scripts/sign-mimic-debug.mjs`

## 非目标

- 不实现自动 GUI 回放框架；真实路径由人工或半自动方式执行并记录。
- 不在 CI 中请求真实 macOS Screen Recording、Accessibility、浏览器自动化或文件事件权限。
- 不静默安装到 Codex / Claude Code；安装目标和写入位置仍必须由用户确认。
- 不要求本任务提供真实模型 key 或真实样例视频；缺失时必须在验收记录中说明跳过原因。
- 不引入发布级 notarization、Developer ID 签名或自动更新流程；Task 25 只要求 debug/本地验收打包可启动。

## 验收路径

端到端路径分为 mock 和真实 macOS 两层。

mock 路径用于开发机和 CI 快速判断仓库是否暴露完整主流程：

1. 检查 `package.json` 暴露 `test:e2e:mock`、`qa:macos`、`smoke:macos`、`tauri:build` 和 `build:macos`。
2. 检查 Tauri bundle 已启用，并包含 `.app` target、图标、DeveloperTool 类别、描述、minimumSystemVersion 和 hardened runtime。
3. 检查 QA 文档包含环境准备、macOS 权限准备、mock 路径、真实路径、失败排查、通过/失败判定和真实验收记录模板。
4. 检查 fixture 覆盖上传视频、模型理解、能力计划、技能生成、沙盒验证、导出、安装确认和删除会话。
5. 检查源码中仍存在每个流程步骤的入口和确认守卫。

真实 macOS 路径用于发布前人工验收：

1. 启动开发态或 debug 打包后的 Mimic `.app`。
2. 在权限中心确认 Screen Recording、Accessibility、浏览器 URL/AppleScript、文件访问、剪贴板和终端历史的授权边界。
3. 配置 local/mock 或真实模型 provider，并确认视频和上下文上传许可。
4. 上传本地 `.mov` / `.mp4` 样例视频，或执行真实录屏并结束录制。
5. 输入任务目标，运行分析并审查 `task-model.json` 代表的任务理解。
6. 审查能力计划，确认复用、建议安装、生成 adapter、授权和拒绝路径可解释。
7. 生成技能包并预览 `SKILL.md`、references、scripts/tests 和 `generation-report.json`。
8. 运行真实沙盒验证；失败时记录报告并确认普通安装仍被阻断。
9. 验证通过后导出技能包，确认归档写入受管 exports 目录。
10. 选择 Codex 或 Claude Code 安装目标，确认目标路径后执行安装。
11. 从运行历史打开会话，执行重新验证或重新生成。
12. 删除会话，确认历史不可见且应用入口不能再访问对应本地产物。

## macOS 权限和安全要求

- 所有真实权限都必须在系统设置或应用内确认步骤中显式授权。
- 使用模型前必须说明视频、关键帧、OCR、URL、剪贴板、文件路径和命令摘要是否会上传。
- 外部工具安装、凭据使用、导出、打开目录、安装和删除都必须保留确认动作。
- mock 脚本不得联网、不得打开 GUI、不得安装技能、不得读取真实模型 key。
- 真实验收失败时必须优先保留报告和跳过原因，而不是用 mock 结果替代真实结论。

## 打包和应用元数据

Tauri 配置必须满足：

- `productName = "Mimic"`，`identifier = "com.mimic.desktop"`。
- `bundle.active = true`。
- `bundle.targets` 至少包含 `app`。
- 图标文件存在于 `apps/desktop-host/icons/`。
- `category = "DeveloperTool"`。
- `shortDescription` 和 `longDescription` 说明 Mimic 从 macOS 任务演示生成本地 Agent skill 的用途。
- macOS `minimumSystemVersion` 明确记录，debug 验收开启 hardened runtime。

本地 debug 打包入口：

```sh
npm run build:macos -- --debug
```

如本地 debug `.app` 需要重新 ad-hoc 签名，可使用：

```sh
npm run sign:macos:debug
```

正式发布前仍需要单独补齐 Developer ID 签名、notarization、更新渠道和发布说明；这些不属于 Task 25 的完成标准。

## 结果和报告契约

`npm run test:e2e:mock` 写入：

- `tests/e2e/.artifacts/macos-mvp-smoke.json`
- `tests/e2e/.artifacts/macos-mvp-smoke.md`

报告必须包含：

- 执行模式、时间和仓库路径。
- 每项配置/文档/源码入口检查的通过或失败状态。
- mock fixture 路径。
- 真实验收记录所在文档和当前状态。
- 完整 acceptance flow 及每一步真实路径依赖。

真实 QA 文档必须保留执行记录表，记录 `.app` 路径、启动结果、样例视频、session id、模型 provider、权限状态、验证/导出/安装结果、删除结果、跳过原因、失败排查和最终判定。

## 测试策略

优先验证命令：

```sh
npm run test:e2e:mock
```

必要时补充：

```sh
npm run build
$HOME/.cargo/bin/cargo fmt --manifest-path apps/desktop-host/Cargo.toml -- --check
$HOME/.cargo/bin/cargo test --manifest-path apps/desktop-host/Cargo.toml
```

真实打包和 GUI 验收只在主线程或人工确认具备条件时执行：

```sh
npm run build:macos -- --debug
```

## 风险和失败排查

- 真实模型 key 缺失：使用 local/mock 路径，并在真实验收记录中标注未覆盖真实模型。
- macOS 权限缺失：重新授权 Screen Recording、Accessibility、AppleScript 或文件访问，重启应用后重试。
- 视频格式不支持：换用 `.mov` / `.mp4`，必要时用 `ffmpeg` 检查编码和损坏情况。
- `sandbox-exec` 不可用或被系统策略阻止：真实验证应安全失败，普通安装继续阻断。
- Agent runtime 或 `skill-creator` 不可用：技能生成失败必须给出安装/配置建议，不允许进入普通安装路径。
- `.app` 启动失败：先确认 `npm run build`、Tauri bundle 配置、图标资源和签名输出。

## 完成标准

- Task25 设计文档不再是占位，并清楚描述 mock、真实 macOS、权限、打包、报告和失败排查。
- `docs/superpowers/task-designs/README.md` 将 Task25 标为可验收准备完成，而不是未完成占位。
- `npm run test:e2e:mock` 通过，并生成 JSON/Markdown 报告。
- `package.json` 暴露 mock smoke、QA/smoke 别名和 macOS build 入口。
- `apps/desktop-host/tauri.conf.json` 具备可构建 debug `.app` 的 bundle 元数据。
- `docs/superpowers/qa/macos-mvp-smoke-test.md` 提供真实人工验收路径和执行记录模板。
- 如未执行真实 GUI、真实模型、真实权限或真实安装，必须在最终状态中明确交给主线程/人工验收。
