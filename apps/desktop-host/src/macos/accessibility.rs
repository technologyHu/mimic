use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionState {
    pub name: String,
    pub granted: bool,
    pub status: String,
    pub reason: String,
    pub access_scope: String,
    pub usage: String,
    pub data_leaves_device: bool,
    pub degradation: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionReport {
    pub permissions: Vec<PermissionState>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilitySnapshotEvent {
    pub app_name: String,
    pub window_title: Option<String>,
}

pub fn check_permissions() -> Result<PermissionReport, String> {
    Ok(PermissionReport {
        permissions: vec![
            screen_recording_permission(),
            accessibility_permission(),
            browser_url_permission(),
            file_events_permission(),
            clipboard_permission(),
            terminal_permission(),
        ],
    })
}

pub fn check_screen_recording_permission() -> PermissionState {
    screen_recording_permission()
}

fn permission(
    name: &str,
    granted: bool,
    status: &str,
    reason: &str,
    access_scope: &str,
    usage: &str,
    data_leaves_device: bool,
    degradation: &str,
) -> PermissionState {
    PermissionState {
        name: name.to_string(),
        granted,
        status: status.to_string(),
        reason: reason.to_string(),
        access_scope: access_scope.to_string(),
        usage: usage.to_string(),
        data_leaves_device,
        degradation: degradation.to_string(),
    }
}

fn screen_recording_permission() -> PermissionState {
    let granted = screen_recording_is_granted();
    permission(
        "screenCapture",
        granted,
        if granted {
            "granted"
        } else if cfg!(target_os = "macos") {
            "denied"
        } else {
            "unknown"
        },
        if granted {
            "macOS Screen Recording 已授权，录屏可以写入受管会话目录。"
        } else if cfg!(target_os = "macos") {
            "macOS Screen Recording 未授权或不可用；系统 API 不能区分未请求、已拒绝和策略限制。"
        } else {
            "当前平台不是 macOS，无法查询 Screen Recording TCC 状态。"
        },
        "录制用户选择的显示器或窗口视频，不读取其它文件。",
        "生成可审查时间线和任务模型的基础视频输入。",
        false,
        "未授权时不能录屏；用户仍可上传已有演示视频继续分析。",
    )
}

fn accessibility_permission() -> PermissionState {
    let granted = accessibility_is_granted();
    permission(
        "accessibility",
        granted,
        if granted {
            "granted"
        } else if cfg!(target_os = "macos") {
            "denied"
        } else {
            "restricted"
        },
        if granted {
            "Accessibility API 已授权，可读取前台应用、窗口和控件元数据。"
        } else if cfg!(target_os = "macos") {
            "Accessibility API 未授权或不可用；系统 API 不能区分未请求、已拒绝和策略限制。"
        } else {
            "当前平台不是 macOS，无法查询 Accessibility 授权状态。"
        },
        "前台应用、窗口标题、焦点控件和可访问性结构摘要。",
        "帮助解释用户点击了哪个按钮、菜单或文本控件。",
        false,
        "未授权时跳过控件树和焦点元数据，仅使用视频、OCR 和用户备注分析。",
    )
}

fn browser_url_permission() -> PermissionState {
    permission(
        "browserUrl",
        false,
        "unknown",
        "浏览器 URL 采集需要后续浏览器适配器、扩展或 AppleScript 自动化授权；Task17 只报告支持边界，不启动监听。",
        "仅限用户启用后支持的浏览器当前标签 URL 和标题摘要。",
        "为网页任务保留引用来源，辅助生成可追溯步骤。",
        false,
        "未启用或未授权时不采集 URL；时间线保留视频/OCR 证据，用户可手动补充链接。",
    )
}

fn file_events_permission() -> PermissionState {
    permission(
        "fileEvents",
        false,
        "restricted",
        "文件事件采集需要用户明确选择监听目录；当前没有授权目录，不能静默监听文件系统。",
        "仅限用户后续明确授权的目录内文件创建、修改、删除摘要。",
        "还原任务输入输出文件变化，帮助识别生成物和依赖文件。",
        false,
        "未选择目录时跳过文件事件；分析流程继续使用视频、OCR 和用户描述。",
    )
}

fn clipboard_permission() -> PermissionState {
    permission(
        "clipboard",
        false,
        "unknown",
        "macOS 不提供剪贴板读取的独立 TCC 状态；无需系统授权，但受 Mimic 开关控制，默认不采集完整敏感内容。",
        "用户启用后读取剪贴板变化摘要，避免默认保存完整秘密内容。",
        "辅助识别复制粘贴的输入、命令片段或输出摘要。",
        false,
        "关闭时不读取剪贴板；分析可依赖视频/OCR 和用户备注继续。",
    )
}

fn terminal_permission() -> PermissionState {
    permission(
        "terminal",
        false,
        "restricted",
        "终端历史不应被静默读取；需要用户后续显式导入或批准命令摘要采集。",
        "仅限用户明确授权的命令摘要或导入记录。",
        "发现可复用 CLI 能力和验证命令。",
        false,
        "未授权时不读取 shell 历史；能力计划可从视频、OCR 和用户描述推断并要求确认。",
    )
}

pub fn snapshot_frontmost_app() -> Result<Option<AccessibilitySnapshotEvent>, String> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }
    if !accessibility_is_granted() {
        return Ok(None);
    }

    let script = r#"tell application "System Events"
  set frontProcess to first application process whose frontmost is true
  set appName to name of frontProcess
  set windowTitle to ""
  if (count of windows of frontProcess) is greater than 0 then
    set windowTitle to name of front window of frontProcess
  end if
  return appName & linefeed & windowTitle
end tell"#;
    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|err| format!("无法采样前台应用摘要：{err}"))?;
    if !output.status.success() {
        return Err(format!(
            "前台应用摘要采样失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut lines = stdout.lines();
    let app_name = lines.next().unwrap_or_default().trim();
    if app_name.is_empty() {
        return Ok(None);
    }
    let window_title = lines
        .next()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);

    Ok(Some(AccessibilitySnapshotEvent {
        app_name: app_name.to_string(),
        window_title,
    }))
}

#[cfg(target_os = "macos")]
fn screen_recording_is_granted() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

#[cfg(not(target_os = "macos"))]
fn screen_recording_is_granted() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub fn screen_recording_is_usable() -> bool {
    screen_recording_is_granted()
}

#[cfg(not(target_os = "macos"))]
pub fn screen_recording_is_usable() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn accessibility_is_granted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

#[cfg(not(target_os = "macos"))]
fn accessibility_is_granted() -> bool {
    false
}
