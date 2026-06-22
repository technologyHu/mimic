# macOS MVP 冒烟测试

## 目的和适用范围

本文用于把 Mimic MVP 从单元测试通过推进到真实 macOS 机器可验收。验收覆盖从上传样例视频到模型理解、能力计划、技能生成、验证、导出、安装确认和删除会话的主路径。

适用范围：

- 第一版 macOS 桌面应用。
- 手动录屏或上传本地 `.mov` / `.mp4` 演示视频。
- 生成本地 Agent skill package，并在用户确认后导出或安装到 Codex / Claude Code。
- 不覆盖 Windows/Linux、自动 GUI 回放、未授权凭据读取或静默安装。

## 环境准备

基础工具：

- Node.js 与 npm：用于 `npm test`、`npm run build`、`npm run test:e2e:mock`。
- Rust stable 与 Cargo：用于 `cargo fmt`、`cargo test` 和 Tauri build。
- Tauri CLI：仓库依赖提供 `tauri` 脚本，MVP 默认打包 `.app`，命令使用 `npm run build:macos -- --debug` 或 `npm run tauri:build -- --debug`。
- Python 3 与可选 venv：用于 Python Agent 编排层和技能验证脚本。

可选工具：

- `ffmpeg`：真实视频预处理、关键帧抽取或格式排查。
- `tesseract`：OCR 排查或本地 OCR 路径。
- Agent runtime：Codex / Claude Code 及可用的 `skill-creator` skill。

模型与安装目标：

- local/mock 路径不需要真实模型 key。
- OpenAI / Anthropic / custom provider 需要显式配置 provider、model、endpoint、API key 引用，以及视频和上下文上传许可。
- Codex / Claude Code 安装目录必须由用户确认，不允许生成完成后自动安装。

## macOS 权限准备

真实冒烟前在系统设置中确认：

- 屏幕录制：允许 Mimic 或运行 Tauri dev/build 的终端访问屏幕录制。
- 辅助功能：允许 Mimic 或终端读取前台 App、窗口和控件元数据。
- 文件访问：样例视频所在目录、受管 session 目录、exports 目录和目标 skill 目录可读写。
- 浏览器 URL / AppleScript：启用时只采集用户允许的 Safari/Chrome URL，首次访问可能触发自动化授权。
- 剪贴板：启用时仅在用户确认采集边界后记录摘要，遇到敏感内容应取消或删除会话。
- 终端历史：只允许显式导入或摘要采集，不静默读取 shell history。

敏感确认：

- 使用模型前确认视频、关键帧、OCR、URL、剪贴板、文件路径和命令内容是否允许上传。
- 外部工具安装、凭据使用、导出、打开目录、安装和删除都必须展示确认。

## mock 验收路径

mock 路径用于 CI 或开发机快速验收，不打开 GUI、不联网、不安装、不需要真实模型 key。

```sh
npm test -- --run
npm run test:e2e:mock
npm run build
$HOME/.cargo/bin/cargo fmt --manifest-path apps/desktop-host/Cargo.toml -- --check
$HOME/.cargo/bin/cargo test --manifest-path apps/desktop-host/Cargo.toml
```

`npm run test:e2e:mock` 会检查：

- `package.json` 是否暴露 mock E2E、QA/smoke 和 macOS build 脚本。
- `apps/desktop-host/tauri.conf.json` 是否启用 bundle 并包含 macOS `.app`、图标、类别和描述元数据。
- 本文档是否覆盖真实 macOS 验收、权限准备、通过/失败判定和排查。
- 源码是否保留上传视频、模型理解、能力计划、技能生成、验证、导出、安装确认和删除会话的可验收入口。

报告输出：

- `tests/e2e/.artifacts/macos-mvp-smoke.json`
- `tests/e2e/.artifacts/macos-mvp-smoke.md`

## 真实模型路径

真实 macOS 冒烟路径：

1. 启动应用：开发态使用 `npm run tauri dev`，打包态使用 `npm run build:macos -- --debug` 后启动生成的 `.app`。
2. 在模型配置中选择 provider、model、endpoint、API key 引用，显式确认视频和上下文上传许可。
3. 上传一个清晰的本地样例视频，或手动录屏并结束录制。
4. 填写任务目标描述，运行分析。
5. 审查模型理解结果：任务目的、输入、输出、关键动作、风险、置信度和证据。
6. 审查能力计划：本机复用、建议安装、生成 adapter、授权请求和拒绝路径都要有来源、风险和验证方式。
7. 生成技能包，确认 `SKILL.md`、references、scripts/tests 和 generation report 可预览。
8. 运行真实验证。验证失败时不得直接普通安装，页面必须显示失败原因和下一步建议。
9. 验证通过后执行导出，确认压缩包写入受管 exports 目录并可打开目录。
10. 点击安装到 Codex 或 Claude Code，确认目标和写入位置后再安装。
11. 从运行历史打开该会话，重新验证或重新生成。
12. 删除会话，确认历史中不再展示该会话，应用入口不能再访问对应本地产物目录。

## 通过/失败判定

| 项目 | 通过 | 失败 |
| --- | --- | --- |
| 上传/录屏 | 创建受管 session，视频来源记录为 upload 或 recording | 视频格式错误无提示，或没有 session 产物 |
| 模型理解 | 生成结构化任务模型，并说明上传/降级边界 | key 缺失时继续请求，或上传未授权数据 |
| 能力计划 | 区分复用、建议安装、生成、授权、拒绝 | 把建议安装当成已执行安装 |
| 技能生成 | 生成 skill package 和 generation report | 半成品仍出现普通安装入口 |
| 验证 | 成功/失败都有报告；失败含建议 | 验证失败后仍无提示安装 |
| 导出 | 生成归档并保留确认记录 | 导出到非受管路径或无确认 |
| 安装 | 用户确认目标后才写入 Codex/Claude Code | 未确认自动安装 |
| 历史/删除 | 可打开历史会话；删除后不可见不可访问 | 删除后历史仍展示或入口仍可打开 |
| 打包启动 | `.app` 可启动并完成核心流程 | bundle 启动失败或资源缺失 |

## 失败排查

- 模型 key 缺失：检查 provider 配置、API key 引用和环境变量，不要在日志或报告中明文写入 key。
- 视频格式不支持：换 `.mov` / `.mp4`，用 `ffmpeg` 检查编码、时长和是否损坏。
- `ffmpeg` / `tesseract` 缺失：确认 PATH，或关闭对应预处理/OCR 路径后重试。
- `sandbox-exec: Operation not permitted`：真实验证后端会安全失败；确认 macOS 版本、sandbox profile 和命令是否被系统策略阻止。
- 验证失败阻断安装：查看 `verification.json` / `verification-report.md`，修复脚本或 fixture 后重新验证。
- Agent runtime 失败：确认 Codex/Claude Code 可运行，`skill-creator` skill 可用，Python venv 依赖已安装。
- 外部工具安装失败：查看 installation record 的 stdout/stderr、exit code、回滚建议和 allowlist。
- macOS 权限缺失：重新打开系统设置授权，重启应用或终端后再试。
- bundle 启动失败：先运行 `npm run build`，再运行 `npm run build:macos -- --debug`；检查 `apps/desktop-host/tauri.conf.json`、图标资源和 Tauri CLI 输出。

## 测试分层：真实 key、真实权限与 mock

可 mock：

- local task understanding provider。
- capability plan 启发式路径。
- fixture-only sandbox verification。
- export/install/delete 的确认守卫和命令入口。
- QA 脚本中的配置、文档和源码入口检查。

需要真实 key：

- OpenAI / Anthropic / custom provider 的真实多模态理解。
- 需要远程模型处理视频、关键帧、OCR 或上下文的分析请求。

需要真实 macOS 权限：

- Screen Recording 录屏。
- Accessibility 前台窗口/控件采集。
- Safari/Chrome URL AppleScript 或浏览器授权。
- 用户选择目录的文件事件采集。
- 真实 Codex / Claude Code 技能目录写入。

必须人工确认：

- 上传敏感视频或上下文到模型。
- 使用 API key、账号或私有资源。
- 下载、安装或执行外部工具。
- 导出技能包。
- 安装到 Codex / Claude Code。
- 删除会话及其本地产物。

## 真实验收记录/执行记录

当前 Task25 状态：可验收准备完成，debug `.app` 内部二进制启动已验证；真实 GUI 核心流程待人工执行/部分待真实 key 执行。

本记录用于证明“打包后的 macOS 应用能启动并完成核心流程”。仅运行 `npm run test:e2e:mock`、`npm run build`、`cargo test` 或 `npm run build:macos -- --debug` 不能替代本记录；这些命令只证明 mock/半自动路径和 `.app` 可构建。

### 本轮执行记录

| 字段 | 记录 |
| --- | --- |
| 执行人 | Codex Task25 subagent |
| 执行时间 | 2026-06-02 |
| .app 路径 | `/Users/henry/code/personal/mimic/apps/desktop-host/target/debug/bundle/macos/Mimic.app` |
| 启动结果 | `open Mimic.app` 未保持可查询进程；直接运行 `Mimic.app/Contents/MacOS/Mimic` 后进程保持运行，并可通过 `tell application "Mimic" to quit` 正常退出。记录为 debug `.app` 二进制启动通过，完整 GUI 人工操作待执行。 |
| 上传样例视频步骤 | 未执行；需人工在 GUI 中选择真实 `.mov` / `.mp4` 样例视频并记录 session id。 |
| 模型 key/真实权限是否使用 | 未使用真实模型 key；未请求或验证真实 Screen Recording / Accessibility / 浏览器 URL / 文件事件权限。 |
| 验证/导出/安装确认结果 | 未执行真实 GUI 验证、导出和安装确认；mock 脚本仅校验命令入口与确认守卫存在。 |
| 删除会话结果 | 未执行真实 GUI 删除；需人工确认删除后运行历史不可见且应用入口不可访问产物。 |
| 跳过项和跳过原因 | 真实 GUI 启动、真实模型理解、真实安装到 Codex/Claude Code 均跳过；原因是本轮没有用户提供样例视频、真实模型 key、真实权限确认和安装目标确认。 |

### 人工真实验收记录模板

| 字段 | 记录 |
| --- | --- |
| 执行人 |  |
| 执行时间 |  |
| Git commit / 工作区标识 |  |
| .app 路径 |  |
| 启动结果 |  |
| macOS 版本 |  |
| 样例视频路径 |  |
| 上传样例视频步骤 |  |
| 生成的 session id |  |
| 模型 provider / model |  |
| 模型 key/真实权限是否使用 |  |
| 视频上传许可 |  |
| 上下文上传许可 |  |
| 权限状态：Screen Recording |  |
| 权限状态：Accessibility |  |
| 权限状态：Browser URL / AppleScript |  |
| 权限状态：文件访问 / 文件事件 |  |
| 权限状态：剪贴板 / 终端历史 |  |
| 模型理解结果 |  |
| 能力计划结果 |  |
| 技能生成结果 |  |
| 验证/导出/安装确认结果 |  |
| 导出归档路径 |  |
| 安装目标与安装路径 |  |
| 运行历史打开/重新验证结果 |  |
| 删除会话结果 |  |
| 跳过项和跳过原因 |  |
| 失败项和排查记录 |  |
| 最终判定 |  |

最终判定建议：

- `PASS`：真实 `.app` 已启动，上传样例视频到导出或安装确认的核心路径完成，且删除会话结果符合预期。
- `PASS_WITH_LIMITATIONS`：真实 `.app` 已启动并完成 local/mock 或部分真实路径，但真实模型 key、真实权限或真实安装目标有明确跳过原因。
- `FAIL`：`.app` 无法启动，或上传、生成、验证、导出、安装确认、删除中的核心步骤无可接受降级。
