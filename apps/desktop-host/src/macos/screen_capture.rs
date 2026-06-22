use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTarget {
    pub kind: String,
    #[serde(default)]
    pub display_id: Option<String>,
    #[serde(default)]
    pub window_id: Option<String>,
    #[serde(default)]
    pub app_bundle_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRecordingInput {
    pub session_id: String,
    #[serde(default)]
    pub target: Option<CaptureTarget>,
    #[serde(default)]
    pub session_dir: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSessionResult {
    pub session_id: String,
    pub status: String,
    #[serde(default)]
    pub video_path: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
}

struct ActiveRecording {
    session_dir: PathBuf,
    started_at: String,
    target: Option<CaptureTarget>,
    video_path: PathBuf,
    process_id: u32,
    process: Box<dyn RecordingProcess + Send>,
}

pub trait RecordingProcess {
    fn id(&self) -> u32;
    fn try_wait(&mut self) -> Result<Option<ExitStatus>, String>;
    fn request_stop(&mut self) -> Result<(), String>;
    fn kill(&mut self) -> Result<(), String>;
    fn wait(&mut self) -> Result<ExitStatus, String>;
}

pub trait RecordingProcessRunner {
    fn spawn(
        &self,
        target: Option<&CaptureTarget>,
        output_path: &Path,
    ) -> Result<Box<dyn RecordingProcess + Send>, String>;
}

pub struct ScreencaptureRunner;

fn active_recordings() -> &'static Mutex<HashMap<String, ActiveRecording>> {
    static ACTIVE_RECORDINGS: OnceLock<Mutex<HashMap<String, ActiveRecording>>> = OnceLock::new();
    ACTIVE_RECORDINGS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn starting_recordings() -> &'static Mutex<HashSet<String>> {
    static STARTING_RECORDINGS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    STARTING_RECORDINGS.get_or_init(|| Mutex::new(HashSet::new()))
}

struct RecordingStartReservation {
    session_id: String,
    released: bool,
}

impl RecordingStartReservation {
    fn release(mut self) {
        self.released = true;
        if let Ok(mut starting) = starting_recordings().lock() {
            starting.remove(&self.session_id);
        }
    }
}

impl Drop for RecordingStartReservation {
    fn drop(&mut self) {
        if !self.released {
            if let Ok(mut starting) = starting_recordings().lock() {
                starting.remove(&self.session_id);
            }
        }
    }
}

pub fn list_capture_targets() -> Result<Vec<CaptureTarget>, String> {
    let targets = platform_display_targets();
    Ok(if targets.is_empty() {
        fallback_display_targets()
    } else {
        targets
    })
}

pub fn start_recording_session(
    input: StartRecordingInput,
) -> Result<RecordingSessionResult, String> {
    if !cfg!(target_os = "macos") {
        return Err("当前平台不支持 macOS 录屏；请在 macOS 上运行或上传已有视频。".to_string());
    }
    start_recording_session_with_runner(input, &ScreencaptureRunner)
}

pub fn start_recording_session_with_runner(
    input: StartRecordingInput,
    runner: &dyn RecordingProcessRunner,
) -> Result<RecordingSessionResult, String> {
    if input.session_id.trim().is_empty() {
        return Err("会话 ID 不能为空。".to_string());
    }
    if input.session_dir.trim().is_empty() {
        return Err("录屏会话目录不能为空。".to_string());
    }
    let start_reservation = reserve_recording_start(&input.session_id)?;

    let session_dir = PathBuf::from(&input.session_dir);
    reject_existing_symlink(&session_dir, "录屏会话目录")?;
    fs::create_dir_all(&session_dir)
        .map_err(|err| format!("无法创建录屏会话目录 {}：{err}", session_dir.display()))?;
    reject_existing_symlink(&session_dir, "录屏会话目录")?;
    let started_at = current_timestamp_string();
    let video_path = session_dir.join("source-video.mov");
    reject_existing_symlink(&video_path, "录屏输出文件")?;
    reject_existing_symlink(&session_dir.join("session.json"), "录屏会话元数据")?;
    reject_existing_symlink(
        &session_dir.join("recording-session.json"),
        "录屏进程元数据",
    )?;
    let mut process = runner.spawn(input.target.as_ref(), &video_path)?;
    std::thread::sleep(Duration::from_millis(100));
    let immediate_status = match process.try_wait() {
        Ok(status) => status,
        Err(message) => {
            cleanup_process_after_start_error(&mut *process);
            return Err(message);
        }
    };
    if let Some(status) = immediate_status {
        let message = format!(
            "录屏进程启动后立即退出（状态：{status}），未创建可分析视频。请重试录制，或先上传已有视频继续分析。"
        );
        cleanup_process_after_start_error(&mut *process);
        if let Err(write_error) = write_session_json(
            &session_dir,
            &input.session_id,
            "failed",
            &started_at,
            Some(&current_timestamp_string()),
            input.target.as_ref(),
            None,
            Some(&message),
        ) {
            return Err(format!("{message} 同时无法写入失败状态：{write_error}"));
        }
        return Err(message);
    }

    let process_id = process.id();
    let mut active = ActiveRecording {
        session_dir: session_dir.clone(),
        started_at: started_at.clone(),
        target: input.target.clone(),
        video_path: video_path.clone(),
        process_id,
        process,
    };
    if let Err(message) = write_recording_metadata(&input.session_id, &active, "recording", None) {
        cleanup_process_after_start_error(&mut *active.process);
        return Err(message);
    }
    if let Err(message) = write_session_json(
        &session_dir,
        &input.session_id,
        "recording",
        &started_at,
        None,
        input.target.as_ref(),
        None,
        None,
    ) {
        cleanup_process_after_start_error(&mut *active.process);
        let failed_message = format!("录屏已启动但无法写入会话状态，已停止录屏进程：{message}");
        let _ =
            write_recording_metadata(&input.session_id, &active, "failed", Some(&failed_message));
        return Err(failed_message);
    }
    let mut recordings = active_recordings()
        .lock()
        .map_err(|_| "无法锁定录屏会话状态。".to_string())?;
    if recordings.contains_key(&input.session_id) {
        cleanup_process_after_start_error(&mut *active.process);
        return Err(format!(
            "录屏会话已在运行，不能覆盖已有进程：{}",
            input.session_id
        ));
    }
    recordings.insert(input.session_id.clone(), active);
    start_reservation.release();

    Ok(RecordingSessionResult {
        session_id: input.session_id,
        status: "recording".to_string(),
        video_path: Some(video_path.to_string_lossy().to_string()),
        message: Some("录屏已开始，正在写入受管会话目录。".to_string()),
    })
}

fn reserve_recording_start(session_id: &str) -> Result<RecordingStartReservation, String> {
    let active = active_recordings()
        .lock()
        .map_err(|_| "无法锁定录屏会话状态。".to_string())?;
    if active.contains_key(session_id) {
        return Err(format!("录屏会话已在运行，不能重复启动：{session_id}"));
    }
    let mut starting = starting_recordings()
        .lock()
        .map_err(|_| "无法锁定录屏启动状态。".to_string())?;
    if starting.contains(session_id) {
        return Err(format!("录屏会话正在启动，不能重复启动：{session_id}"));
    }
    starting.insert(session_id.to_string());
    Ok(RecordingStartReservation {
        session_id: session_id.to_string(),
        released: false,
    })
}

pub fn stop_recording_session(session_id: &str) -> Result<RecordingSessionResult, String> {
    stop_recording_session_with_timeout(session_id, Duration::from_secs(5))
}

pub fn stop_recording_session_with_timeout(
    session_id: &str,
    graceful_timeout: Duration,
) -> Result<RecordingSessionResult, String> {
    let mut active = active_recordings()
        .lock()
        .map_err(|_| "无法锁定录屏会话状态。".to_string())?
        .remove(session_id)
        .ok_or_else(|| format!("找不到正在运行的录屏会话：{session_id}"))?;
    let ended_at = current_timestamp_string();

    let stop_status = stop_process(&mut *active.process, graceful_timeout);
    match stop_status {
        Ok(status) => {
            if video_file_is_nonempty(&active.video_path) {
                if let Err(message) = persist_completed_recording(session_id, &active, &ended_at) {
                    mark_stop_persistence_failure(session_id, &active, &ended_at, &message);
                    return Err(format!(
                        "录屏已保存到 {}，但无法写入完成状态：{message}",
                        active.video_path.display()
                    ));
                }
                Ok(RecordingSessionResult {
                    session_id: session_id.to_string(),
                    status: "completed".to_string(),
                    video_path: Some(active.video_path.to_string_lossy().to_string()),
                    message: Some("录屏已保存，准备进入分析。".to_string()),
                })
            } else {
                let message = if status.success() {
                    format!(
                    "录屏进程已退出，但未生成非空视频文件：{}。请重试录制，或先上传已有视频继续分析。",
                        active.video_path.display()
                    )
                } else {
                    format!("录屏进程退出失败（状态：{status}），未生成可分析视频。")
                };
                write_recording_metadata(session_id, &active, "failed", Some(&message))?;
                write_session_json(
                    &active.session_dir,
                    session_id,
                    "failed",
                    &active.started_at,
                    Some(&ended_at),
                    active.target.as_ref(),
                    None,
                    Some(&message),
                )?;
                Err(message)
            }
        }
        Err(message) => {
            write_recording_metadata(session_id, &active, "failed", Some(&message))?;
            write_session_json(
                &active.session_dir,
                session_id,
                "failed",
                &active.started_at,
                Some(&ended_at),
                active.target.as_ref(),
                None,
                Some(&message),
            )?;
            Err(message)
        }
    }
}

fn stop_process(
    process: &mut dyn RecordingProcess,
    graceful_timeout: Duration,
) -> Result<ExitStatus, String> {
    if let Some(status) = process.try_wait()? {
        return Ok(status);
    }
    let stop_error = process.request_stop().err();
    let started = Instant::now();
    loop {
        if let Some(status) = process.try_wait()? {
            return Ok(status);
        }
        if started.elapsed() >= graceful_timeout {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    if let Some(status) = process.try_wait()? {
        return Ok(status);
    }
    let kill_result = process.kill();
    match process.wait() {
        Ok(status) => Ok(status),
        Err(wait_error) => {
            let prefix = stop_error
                .map(|message| format!("请求正常结束失败：{message}；"))
                .unwrap_or_default();
            let kill_message = kill_result
                .err()
                .map(|message| format!("强制结束也失败：{message}；"))
                .unwrap_or_default();
            Err(format!(
                "{prefix}{kill_message}无法回收录屏进程：{wait_error}"
            ))
        }
    }
}

fn cleanup_process_after_start_error(process: &mut dyn RecordingProcess) {
    let _ = process.try_wait();
    let _ = process.request_stop();
    let _ = process.kill();
    let _ = process.wait();
}

fn persist_completed_recording(
    session_id: &str,
    active: &ActiveRecording,
    ended_at: &str,
) -> Result<(), String> {
    write_recording_metadata(session_id, active, "completed", None)?;
    write_session_json(
        &active.session_dir,
        session_id,
        "analyzing",
        &active.started_at,
        Some(ended_at),
        active.target.as_ref(),
        Some(&active.video_path),
        None,
    )
}

fn mark_stop_persistence_failure(
    session_id: &str,
    active: &ActiveRecording,
    ended_at: &str,
    message: &str,
) {
    let failed_message = format!("录屏已停止，但完成状态写入失败；请检查会话文件：{message}");
    let _ = write_recording_metadata(session_id, active, "failed", Some(&failed_message));
    let _ = write_session_json(
        &active.session_dir,
        session_id,
        "failed",
        &active.started_at,
        Some(ended_at),
        active.target.as_ref(),
        None,
        Some(&failed_message),
    );
}

impl RecordingProcessRunner for ScreencaptureRunner {
    fn spawn(
        &self,
        target: Option<&CaptureTarget>,
        output_path: &Path,
    ) -> Result<Box<dyn RecordingProcess + Send>, String> {
        let executable = resolve_screencapture_executable()?;
        let mut command = Command::new(&executable);
        command.arg("-v");
        if let Some(display_id) = target
            .filter(|target| target.kind == "display")
            .and_then(|target| target.display_id.as_deref())
            .filter(|display_id| display_id.parse::<u32>().is_ok())
        {
            command.arg(format!("-D{display_id}"));
        }
        command.arg(output_path);
        let child = command.spawn().map_err(|err| {
            format!(
                "无法启动 macOS 录屏命令 {}：{err}。请确认 screencapture 可用，或先上传已有视频继续分析。",
                executable.display()
            )
        })?;
        Ok(Box::new(ChildRecordingProcess { child }))
    }
}

struct ChildRecordingProcess {
    child: Child,
}

impl RecordingProcess for ChildRecordingProcess {
    fn id(&self) -> u32 {
        self.child.id()
    }

    fn try_wait(&mut self) -> Result<Option<ExitStatus>, String> {
        self.child
            .try_wait()
            .map_err(|err| format!("无法检查录屏进程状态：{err}"))
    }

    fn request_stop(&mut self) -> Result<(), String> {
        #[cfg(unix)]
        {
            let pid = self.child.id() as i32;
            let result = unsafe { libc::kill(pid, libc::SIGINT) };
            if result == 0 {
                Ok(())
            } else {
                Err(format!(
                    "无法请求录屏进程正常结束：{}",
                    std::io::Error::last_os_error()
                ))
            }
        }

        #[cfg(not(unix))]
        {
            self.kill()
        }
    }

    fn kill(&mut self) -> Result<(), String> {
        self.child
            .kill()
            .map_err(|err| format!("无法强制结束录屏进程：{err}"))
    }

    fn wait(&mut self) -> Result<ExitStatus, String> {
        self.child
            .wait()
            .map_err(|err| format!("无法等待录屏进程退出：{err}"))
    }
}

#[cfg(target_os = "macos")]
fn platform_display_targets() -> Vec<CaptureTarget> {
    type CGDirectDisplayID = u32;
    type CGError = i32;
    const K_CG_ERROR_SUCCESS: CGError = 0;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn CGGetActiveDisplayList(
            max_displays: u32,
            active_displays: *mut CGDirectDisplayID,
            display_count: *mut u32,
        ) -> CGError;
        fn CGMainDisplayID() -> CGDirectDisplayID;
    }

    let mut display_count = 0;
    let status = unsafe { CGGetActiveDisplayList(0, std::ptr::null_mut(), &mut display_count) };
    if status != K_CG_ERROR_SUCCESS || display_count == 0 {
        return fallback_display_targets();
    }

    let mut displays = vec![0; display_count as usize];
    let status =
        unsafe { CGGetActiveDisplayList(display_count, displays.as_mut_ptr(), &mut display_count) };
    if status != K_CG_ERROR_SUCCESS {
        return fallback_display_targets();
    }

    let main_display = unsafe { CGMainDisplayID() };
    displays
        .into_iter()
        .take(display_count as usize)
        .enumerate()
        .map(|(index, display_id)| CaptureTarget {
            kind: "display".to_string(),
            display_id: Some((index + 1).to_string()),
            window_id: None,
            app_bundle_id: None,
            title: Some(if display_id == main_display {
                "主显示器".to_string()
            } else {
                format!("显示器 {}", index + 1)
            }),
        })
        .collect()
}

#[cfg(not(target_os = "macos"))]
fn platform_display_targets() -> Vec<CaptureTarget> {
    fallback_display_targets()
}

pub fn fallback_display_targets() -> Vec<CaptureTarget> {
    vec![CaptureTarget {
        kind: "display".to_string(),
        display_id: Some("1".to_string()),
        window_id: None,
        app_bundle_id: None,
        title: Some("主显示器（窗口枚举暂不可用，已降级为整屏录制）".to_string()),
    }]
}

fn write_recording_metadata(
    session_id: &str,
    active: &ActiveRecording,
    status: &str,
    message: Option<&str>,
) -> Result<(), String> {
    let metadata = serde_json::json!({
        "sessionId": session_id,
        "status": status,
        "startedAt": active.started_at,
        "target": active.target,
        "processId": active.process_id,
        "videoPath": active.video_path,
        "message": message
    });
    write_json_file(
        &active.session_dir.join("recording-session.json"),
        &metadata,
    )
}

fn write_session_json(
    session_dir: &Path,
    session_id: &str,
    status: &str,
    started_at: &str,
    ended_at: Option<&str>,
    target: Option<&CaptureTarget>,
    video_path: Option<&Path>,
    error_message: Option<&str>,
) -> Result<(), String> {
    let session_path = session_dir.join("session.json");
    let root_path = session_dir.to_string_lossy().to_string();
    let session = serde_json::json!({
        "id": session_id,
        "status": status,
        "createdAt": started_at,
        "updatedAt": ended_at.unwrap_or(started_at),
        "startedAt": started_at,
        "endedAt": ended_at,
        "target": target,
        "videoSource": video_path.map(|path| serde_json::json!({
            "kind": "recording",
            "recordingPath": path.to_string_lossy().to_string()
        })),
        "goalDescription": "",
        "modelConfigId": null,
        "collectors": {
            "screen": {"enabled": true, "authorized": false},
            "accessibility": {"enabled": false, "authorized": false},
            "window-title": {"enabled": false, "authorized": false},
            "browser-url": {"enabled": false, "authorized": false},
            "file-event": {"enabled": false, "authorized": false},
            "clipboard": {"enabled": false, "authorized": false},
            "terminal": {"enabled": false, "authorized": false}
        },
        "artifacts": {
            "rootPath": root_path,
            "sessionPath": session_path.to_string_lossy().to_string(),
            "videoPath": video_path.map(|path| path.to_string_lossy().to_string()),
            "contextEventsPath": null,
            "tracePath": null,
            "taskModelPath": null,
            "capabilityPlanPath": null,
            "generationReportPath": null,
            "skillPackagePath": null,
            "verificationPath": null
        },
        "errorMessage": error_message
    });
    write_json_file(&session_path, &session)
}

fn write_json_file(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    let content = serde_json::to_vec_pretty(value)
        .map_err(|err| format!("无法序列化 {}：{err}", path.display()))?;
    reject_existing_symlink(path, "JSON 元数据文件")?;
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(path)
        .map_err(|err| format!("无法安全写入 {}：{err}", path.display()))?;
    file.write_all(&content)
        .map_err(|err| format!("无法写入 {}：{err}", path.display()))
}

fn video_file_is_nonempty(path: &Path) -> bool {
    path.is_file()
        && fs::metadata(path)
            .map(|metadata| metadata.len() > 0)
            .unwrap_or(false)
}

fn resolve_screencapture_executable() -> Result<PathBuf, String> {
    let system_path = PathBuf::from("/usr/sbin/screencapture");
    if system_path.is_file() {
        return Ok(system_path);
    }
    Err("找不到 macOS 录屏命令 /usr/sbin/screencapture，无法开始录屏。".to_string())
}

fn reject_existing_symlink(path: &Path, label: &str) -> Result<(), String> {
    if let Ok(metadata) = fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(format!("unsafe {label}: {} is a symlink", path.display()));
        }
    }
    Ok(())
}

fn current_timestamp_string() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    format!("unix-ms-{millis}")
}
