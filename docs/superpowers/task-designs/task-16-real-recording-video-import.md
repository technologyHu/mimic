# Task 16：真实 macOS 录屏和视频上传导入详细设计

## 目标

让 Mimic 的输入源脱离前端 mock：用户可以在 macOS 上开始/停止真实录屏，也可以导入已有本地视频；两种来源都写入受管 session 目录，并以同一 `RecordingSession.videoSource` 契约进入后续 Python core 视频分析流水线。

## 当前实现状态

Task 16 当前已基本实现，剩余工作主要是实机验收和与权限中心的联动增强。

已实现：

- Rust `apps/desktop-host/src/macos/screen_capture.rs` 提供真实录屏会话边界。
- `list_capture_targets` 返回 display 目标，并在无法枚举真实目标时提供 display fallback。
- `start_recording_session` 在受管 session 目录下创建 `source-video.mov`、`session.json` 和 `recording-session.json`。
- `stop_recording_session` 停止录屏进程，检查视频文件非空，并把 `videoSource.kind` 写为 `recording`。
- 录屏实现使用 macOS `/usr/sbin/screencapture` 作为 MVP runner；不支持平台返回中文降级错误。
- Rust `import_video` 命令把用户选择的真实视频复制到受管 session 目录。
- 支持 `mov`、`mp4`、`m4v`、`webm` 导入。
- 上传导入写入 `session.json`，并把 `videoSource.kind` 写为 `upload`。
- UI 已调用 `list_capture_targets`、`start_recording_session`、`stop_recording_session` 和 `import_video`，不再使用 mock path 作为产品路径。
- Rust 和 TS 测试覆盖导入、录屏 start/stop、重复会话、空视频、symlink、防覆盖和 UI 状态。

## 范围

包含：

- 真实 display 录屏启动和停止。
- 录屏输出写入受管 session。
- 上传视频复制到受管 session。
- session 元数据记录视频来源。
- 录屏失败、权限不足、平台不支持和视频格式错误的用户可读提示。
- 录屏和上传进入同一分析入口。

不包含：

- 完整 ScreenCaptureKit 原生 API 实现。
- 稳定窗口级录制目标选择。
- 麦克风音频录制。
- 真实权限中心状态查询；Task 17 负责。
- 上下文采集器启动和持续监听；Task 18 负责。

## 主要文件

- `apps/desktop-host/src/macos/screen_capture.rs`
- `apps/desktop-host/src/skill_package.rs`
- `apps/desktop-host/src/commands.rs`
- `apps/desktop-ui/src/App.tsx`
- `apps/desktop-ui/src/components/RecordingWorkspace.tsx`
- `apps/desktop-host/tests/task04.rs`
- `tests/ut/app.test.tsx`

## 模块边界

### Rust

Rust 负责真实本机能力和文件安全：

- 启动/停止 macOS 录屏进程。
- 创建受管 session 目录。
- 拒绝 symlink、越界路径和不安全 session id。
- 导入本地视频文件。
- 写入 `session.json`、`recording-session.json` 和视频产物。

### TypeScript

TypeScript 负责 UI 和用户状态：

- 展示录屏目标、录制状态、失败提示和上传状态。
- 调用 Tauri command。
- 在开始、停止、导入、保存和分析之间维护前端 session 状态。
- 不直接执行录屏、复制文件或访问任意本地路径。

### Python

Python 不参与 Task 16 的录屏/导入实现。Python core 从后续命令中读取受管 session 目录和视频路径，并负责视频分析。

## 数据契约

录屏成功后的 `session.json` 必须包含：

```json
{
  "id": "session-id",
  "status": "completed",
  "videoSource": {
    "kind": "recording",
    "recordingPath": "/managed/session/source-video.mov"
  },
  "artifacts": {
    "videoPath": "/managed/session/source-video.mov"
  }
}
```

上传导入后的 `session.json` 必须包含：

```json
{
  "id": "session-id",
  "status": "analyzing",
  "videoSource": {
    "kind": "upload",
    "originalPath": "/user/chosen/video.mp4",
    "importedPath": "/managed/session/source-video.mp4",
    "importedAt": "unix-ms-..."
  },
  "artifacts": {
    "videoPath": "/managed/session/source-video.mp4"
  }
}
```

## 录屏流程

```mermaid
sequenceDiagram
  actor U as 用户
  participant UI as React UI
  participant Rust as Tauri/Rust
  participant Mac as macOS screencapture
  participant Store as Session Store

  U->>UI: 点击开始录屏
  UI->>Rust: list_capture_targets
  Rust-->>UI: display/window 候选或 fallback
  UI->>Rust: start_recording_session(sessionId,target)
  Rust->>Store: 创建 session 目录和 recording-session.json
  Rust->>Mac: 启动 screencapture 写 source-video.mov
  Rust-->>UI: status=recording
  U->>UI: 点击结束录制
  UI->>Rust: stop_recording_session(sessionId)
  Rust->>Mac: 请求停止并等待退出
  Rust->>Store: 写 session.json, videoSource.kind=recording
  Rust-->>UI: status=completed, videoPath
```

## 上传流程

```mermaid
sequenceDiagram
  actor U as 用户
  participant UI as React UI
  participant Rust as Tauri/Rust
  participant Store as Session Store

  U->>UI: 选择本地视频
  UI->>Rust: import_video(sessionId, sourcePath)
  Rust->>Rust: 校验扩展名、路径和 symlink
  Rust->>Store: 复制到 source-video.ext
  Rust->>Store: 写 session.json, videoSource.kind=upload
  Rust-->>UI: importedPath
```

## 风险和约束

- `/usr/sbin/screencapture` 是 MVP runner，不等同于完整 ScreenCaptureKit。它足够提供真实 macOS 录屏路径，但窗口级目标和更细录制控制需要后续增强。
- macOS Screen Recording 权限缺失时，录屏进程可能立即失败；UI 必须提示用户到系统设置手动授权。
- stop 以后如果视频为空，必须标记失败并提示用户改用上传视频或重试。
- 上传视频必须复制到受管 session，不能直接把用户原始路径作为分析主输入。
- 所有输出文件和 JSON 元数据写入前必须拒绝 symlink。

## 测试策略

- Rust 使用 fake `RecordingProcessRunner` 覆盖 start/stop 成功、立即退出、重复 session、空视频、非零退出、有视频输出、停止 fallback 和元数据写入失败。
- Rust 覆盖 `import_video_to_session` 和 `import_video_to_managed_session` 的扩展名、symlink、session 安全路径和 `session.json` 契约。
- TS 测试 mock Tauri command，覆盖 UI 调用 `list_capture_targets`、`start_recording_session`、`stop_recording_session` 和 `import_video`。
- 实机验收使用 macOS 手动流程，验证系统 Screen Recording 授权后可以生成非空 `source-video.mov`。

## 剩余补强

- 用真实 macOS 机器记录一次录屏冒烟结果，补到 `docs/superpowers/qa/macos-mvp-smoke-test.md`。
- 将 Task 17 的真实权限状态接入开始录屏前后的 UI 提示，但不要在权限 preflight 阶段阻止用户尝试启动录屏。
- 如需更稳定窗口级目标，后续可把 `screencapture` runner 替换或增强为 ScreenCaptureKit runner。
- 补充上传导入后直接进入 `analyze_video` 的端到端实机验收记录。

## 完成标准

- 用户不用 mock path 即可完成录屏或上传。
- 录屏和上传都写入受管 session 目录。
- `session.json` 明确记录 `videoSource.kind`。
- 后续分析命令可以读取同一 `artifacts.videoPath`。
- 单元测试和 mock E2E 通过。
