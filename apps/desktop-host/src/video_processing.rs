use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreprocessVideoInput {
    pub session_id: String,
    pub video_path: String,
    pub video_source_kind: String,
    pub goal_description: String,
    pub frame_sample_rate: f64,
    pub max_video_seconds: u64,
    #[serde(default)]
    pub context_events: Vec<ContextTraceInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextTraceInput {
    pub id: String,
    pub timestamp_ms: u64,
    pub source: String,
    pub summary: String,
    pub payload: serde_json::Value,
    pub sensitivity: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyframeArtifact {
    pub id: String,
    pub timestamp_ms: u64,
    pub path: String,
    pub summary: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrItem {
    pub id: String,
    pub timestamp_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_path: Option<String>,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence_summary: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrReport {
    pub status: String,
    pub adapter: String,
    pub items: Vec<OcrItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceEvidence {
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_path: Option<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceEvent {
    pub id: String,
    pub timestamp_ms: u64,
    pub kind: String,
    pub summary: String,
    pub evidence: Vec<TraceEvidence>,
    pub sensitivity: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPreprocessResult {
    pub session_id: String,
    pub keyframes_dir: String,
    pub keyframes: Vec<KeyframeArtifact>,
    pub ocr_path: String,
    pub ocr: OcrReport,
    pub trace_path: String,
    pub trace_events: Vec<TraceEvent>,
    pub degradations: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum VideoToolStatus {
    Available,
    Unavailable(String),
}

impl VideoToolStatus {
    pub fn unavailable(message: String) -> VideoToolStatus {
        VideoToolStatus::Unavailable(message)
    }
}

#[derive(Debug, Clone)]
pub enum OcrAdapterStatus {
    Available,
    Unavailable(String),
}

pub trait VideoProcessingAdapter {
    fn ffmpeg_status(&self) -> VideoToolStatus;

    fn extract_keyframes(
        &self,
        video_path: &Path,
        keyframes_dir: &Path,
        frame_sample_rate: f64,
        max_video_seconds: u64,
    ) -> Result<Vec<KeyframeArtifact>, String>;

    fn ocr_status(&self) -> OcrAdapterStatus;

    fn extract_ocr(&self, keyframes: &[KeyframeArtifact]) -> Result<Vec<OcrItem>, String>;
}

pub struct SystemVideoProcessingAdapter;

const FFMPEG_TIMEOUT: Duration = Duration::from_secs(30);
const TESSERACT_TIMEOUT: Duration = Duration::from_secs(15);
const TOOL_STATUS_TIMEOUT: Duration = Duration::from_secs(5);
const STDERR_SUMMARY_LIMIT: usize = 1200;

impl VideoProcessingAdapter for SystemVideoProcessingAdapter {
    fn ffmpeg_status(&self) -> VideoToolStatus {
        let mut command = Command::new("ffmpeg");
        command.arg("-version");
        match run_command_status(command, TOOL_STATUS_TIMEOUT, "ffmpeg -version") {
            Ok(status) if status.success() => VideoToolStatus::Available,
            Ok(status) => {
                VideoToolStatus::unavailable(format!("ffmpeg exited with status {status}"))
            }
            Err(err) => VideoToolStatus::unavailable(format!("ffmpeg unavailable: {err}")),
        }
    }

    fn extract_keyframes(
        &self,
        video_path: &Path,
        keyframes_dir: &Path,
        frame_sample_rate: f64,
        max_video_seconds: u64,
    ) -> Result<Vec<KeyframeArtifact>, String> {
        fs::create_dir_all(keyframes_dir).map_err(|err| {
            format!(
                "failed to create keyframes directory {}: {err}",
                keyframes_dir.display()
            )
        })?;
        let output_pattern = keyframes_dir.join("frame-%06d.png");
        let fps = sanitize_frame_sample_rate(frame_sample_rate);
        let seconds = max_video_seconds.max(1).to_string();
        let stderr_path = keyframes_dir.join("ffmpeg-stderr.log");
        reject_existing_symlink(&stderr_path, "ffmpeg stderr log")?;
        let stderr_file = fs::File::create(&stderr_path)
            .map_err(|err| format!("failed to create ffmpeg stderr log: {err}"))?;
        let mut child = Command::new("ffmpeg")
            .arg("-y")
            .arg("-i")
            .arg(video_path)
            .arg("-t")
            .arg(seconds)
            .arg("-vf")
            .arg(format!("fps={fps}"))
            .arg(output_pattern)
            .stdout(Stdio::null())
            .stderr(Stdio::from(stderr_file))
            .spawn()
            .map_err(|err| format!("failed to run ffmpeg: {err}"))?;

        let started = Instant::now();
        let status = loop {
            if let Some(status) = child
                .try_wait()
                .map_err(|err| format!("failed to wait for ffmpeg: {err}"))?
            {
                break status;
            }
            if started.elapsed() >= FFMPEG_TIMEOUT {
                let _ = child.kill();
                let _ = child.wait();
                let stderr = read_stderr_summary(&stderr_path);
                let _ = fs::remove_file(&stderr_path);
                return Err(format!("ffmpeg keyframe extraction timed out: {stderr}"));
            }
            thread::sleep(Duration::from_millis(50));
        };

        let stderr = read_stderr_summary(&stderr_path);
        let _ = fs::remove_file(&stderr_path);
        if !status.success() {
            return Err(format!("ffmpeg keyframe extraction failed: {stderr}"));
        }

        read_keyframe_artifacts(keyframes_dir, fps)
    }

    fn ocr_status(&self) -> OcrAdapterStatus {
        tesseract_status_for(Path::new("tesseract"))
    }

    fn extract_ocr(&self, keyframes: &[KeyframeArtifact]) -> Result<Vec<OcrItem>, String> {
        extract_ocr_with_tesseract(Path::new("tesseract"), keyframes, TESSERACT_TIMEOUT)
    }
}

pub fn preprocess_video_in_session_dir(
    session_dir: &Path,
    input: PreprocessVideoInput,
) -> Result<VideoPreprocessResult, String> {
    preprocess_video_in_session_dir_with_adapter(session_dir, input, &SystemVideoProcessingAdapter)
}

pub fn preprocess_video_in_session_dir_with_adapter(
    session_dir: &Path,
    input: PreprocessVideoInput,
    adapter: &dyn VideoProcessingAdapter,
) -> Result<VideoPreprocessResult, String> {
    reject_existing_symlink(session_dir, "video preprocessing session directory")?;
    fs::create_dir_all(session_dir).map_err(|err| {
        format!(
            "failed to create session directory {}: {err}",
            session_dir.display()
        )
    })?;
    let canonical_session =
        canonicalize_existing(session_dir, "video preprocessing session directory")?;
    let video_path = validate_source_video_path(&canonical_session, &input.video_path)?;

    let keyframes_dir = prepare_keyframes_dir(&canonical_session)?;
    let mut degradations = Vec::new();
    let keyframes = match adapter.ffmpeg_status() {
        VideoToolStatus::Available => adapter.extract_keyframes(
            &video_path,
            &keyframes_dir,
            input.frame_sample_rate,
            input.max_video_seconds,
        )?,
        VideoToolStatus::Unavailable(message) => {
            return Err(format!(
                "ffmpeg unavailable for video preprocessing: {message}"
            ));
        }
    };
    let keyframes = validate_keyframe_artifacts(&canonical_session, &keyframes_dir, keyframes)?;

    let ocr = match adapter.ocr_status() {
        OcrAdapterStatus::Available => match adapter.extract_ocr(&keyframes) {
            Ok(items) => OcrReport {
                status: "succeeded".to_string(),
                adapter: "macos-vision".to_string(),
                items,
                reason: None,
            },
            Err(reason) => {
                degradations.push(reason.clone());
                OcrReport {
                    status: "degraded".to_string(),
                    adapter: "macos-vision".to_string(),
                    items: Vec::new(),
                    reason: Some(reason),
                }
            }
        },
        OcrAdapterStatus::Unavailable(reason) => {
            degradations.push(reason.clone());
            OcrReport {
                status: "degraded".to_string(),
                adapter: "none".to_string(),
                items: Vec::new(),
                reason: Some(reason),
            }
        }
    };

    let ocr_path = canonical_session.join("ocr.json");
    write_json_without_following_symlink(&ocr_path, &ocr)?;

    let trace_events = build_trace_events(
        &input,
        &video_path,
        &keyframes,
        &ocr,
        &ocr_path,
        &degradations,
    );
    let trace_path = canonical_session.join("trace.json");
    write_json_without_following_symlink(&trace_path, &trace_events)?;

    Ok(VideoPreprocessResult {
        session_id: input.session_id,
        keyframes_dir: keyframes_dir.to_string_lossy().to_string(),
        keyframes,
        ocr_path: ocr_path.to_string_lossy().to_string(),
        ocr,
        trace_path: trace_path.to_string_lossy().to_string(),
        trace_events,
        degradations,
    })
}

fn build_trace_events(
    input: &PreprocessVideoInput,
    video_path: &Path,
    keyframes: &[KeyframeArtifact],
    ocr: &OcrReport,
    ocr_path: &Path,
    degradations: &[String],
) -> Vec<TraceEvent> {
    let mut events = Vec::new();
    if keyframes.is_empty() {
        events.push(TraceEvent {
            id: "trace-1".to_string(),
            timestamp_ms: 0,
            kind: "video-frame".to_string(),
            summary: if degradations.is_empty() {
                "视频已预处理，但未抽取到关键帧。".to_string()
            } else {
                format!(
                    "视频已预处理，但未抽取到关键帧：{}",
                    degradations.join("；")
                )
            },
            evidence: vec![TraceEvidence {
                source: "video".to_string(),
                event_id: None,
                frame_path: Some(video_path.to_string_lossy().to_string()),
                summary: format!(
                    "{}视频路径 {}",
                    if input.video_source_kind == "upload" {
                        "上传"
                    } else {
                        "录制"
                    },
                    video_path.display()
                ),
            }],
            sensitivity: "normal".to_string(),
        });
    } else {
        for keyframe in keyframes {
            events.push(TraceEvent {
                id: format!("trace-{}", events.len() + 1),
                timestamp_ms: keyframe.timestamp_ms,
                kind: "video-frame".to_string(),
                summary: keyframe.summary.clone(),
                evidence: vec![TraceEvidence {
                    source: "video".to_string(),
                    event_id: None,
                    frame_path: Some(keyframe.path.clone()),
                    summary: format!("关键帧 {} {}", keyframe.id, keyframe.path),
                }],
                sensitivity: "normal".to_string(),
            });
        }
    }

    let goal = input.goal_description.trim();
    if !goal.is_empty() {
        events.push(TraceEvent {
            id: format!("trace-{}", events.len() + 1),
            timestamp_ms: 1,
            kind: "user-note".to_string(),
            summary: format!("用户目标描述：{goal}"),
            evidence: vec![TraceEvidence {
                source: "accessibility".to_string(),
                event_id: None,
                frame_path: None,
                summary: "目标描述文本".to_string(),
            }],
            sensitivity: "normal".to_string(),
        });
    }

    for context in &input.context_events {
        events.push(TraceEvent {
            id: format!("trace-{}", events.len() + 1),
            timestamp_ms: context.timestamp_ms,
            kind: infer_trace_kind(&context.source, &context.summary),
            summary: context.summary.clone(),
            evidence: vec![TraceEvidence {
                source: context.source.clone(),
                event_id: Some(context.id.clone()),
                frame_path: None,
                summary: context.summary.clone(),
            }],
            sensitivity: context.sensitivity.clone(),
        });
    }

    if ocr.status == "succeeded" {
        for item in &ocr.items {
            events.push(TraceEvent {
                id: format!("trace-{}", events.len() + 1),
                timestamp_ms: item.timestamp_ms,
                kind: "ocr".to_string(),
                summary: format!("OCR：{}", item.text),
                evidence: vec![TraceEvidence {
                    source: "video".to_string(),
                    event_id: Some(item.id.clone()),
                    frame_path: item.frame_path.clone(),
                    summary: build_ocr_evidence_summary(item),
                }],
                sensitivity: "normal".to_string(),
            });
        }
    } else if ocr.status == "degraded" {
        events.push(TraceEvent {
            id: format!("trace-{}", events.len() + 1),
            timestamp_ms: u64::MAX,
            kind: "ocr".to_string(),
            summary: format!(
                "OCR 降级：{}",
                ocr.reason.as_deref().unwrap_or("未配置可用 OCR adapter")
            ),
            evidence: vec![TraceEvidence {
                source: "video".to_string(),
                event_id: None,
                frame_path: None,
                summary: format!("OCR 报告 {}", ocr_path.display()),
            }],
            sensitivity: "normal".to_string(),
        });
    }

    events.sort_by(|left, right| left.timestamp_ms.cmp(&right.timestamp_ms));
    for (index, event) in events.iter_mut().enumerate() {
        event.id = format!("trace-{}", index + 1);
    }
    events
}

fn build_ocr_evidence_summary(item: &OcrItem) -> String {
    if let Some(summary) = &item.evidence_summary {
        return summary.clone();
    }

    let frame = item
        .frame_id
        .as_deref()
        .or(item.frame_path.as_deref())
        .unwrap_or("未关联关键帧");
    format!(
        "OCR {} @ {} 关联 {}：{}",
        item.id,
        format_timestamp(item.timestamp_ms),
        frame,
        item.text
    )
}

fn infer_trace_kind(source: &str, summary: &str) -> String {
    let lower = summary.to_lowercase();
    if source == "window-title" || lower.contains("窗口") {
        "window".to_string()
    } else if source == "browser-url" || lower.contains("url") {
        "url".to_string()
    } else if source == "file-event" || lower.contains("文件") {
        "file".to_string()
    } else if source == "clipboard" || lower.contains("剪贴板") {
        "clipboard".to_string()
    } else if source == "terminal" || lower.contains("命令") {
        "command".to_string()
    } else if source == "accessibility" {
        "input".to_string()
    } else {
        "context".to_string()
    }
}

fn read_keyframe_artifacts(
    keyframes_dir: &Path,
    fps: f64,
) -> Result<Vec<KeyframeArtifact>, String> {
    let canonical_keyframes = canonicalize_existing(keyframes_dir, "keyframes directory")?;
    let mut entries = fs::read_dir(keyframes_dir)
        .map_err(|err| {
            format!(
                "failed to read keyframes {}: {err}",
                keyframes_dir.display()
            )
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("failed to read keyframes entry: {err}"))?;
    entries.sort_by_key(|entry| entry.file_name());
    let mut keyframes = Vec::new();
    for (index, entry) in entries.into_iter().enumerate() {
        let path = entry.path();
        reject_existing_symlink(&path, "keyframe artifact")?;
        if path.extension().and_then(|value| value.to_str()) != Some("png") {
            continue;
        }
        let canonical_path = canonicalize_existing(&path, "keyframe artifact")?;
        ensure_child_path(&canonical_keyframes, &canonical_path, "keyframe artifact")?;
        let timestamp_ms = ((index as f64 / fps) * 1000.0).round() as u64;
        keyframes.push(KeyframeArtifact {
            id: format!("kf-{:06}", index + 1),
            timestamp_ms,
            path: canonical_path.to_string_lossy().to_string(),
            summary: format!("关键帧 {}", format_timestamp(timestamp_ms)),
        });
    }
    Ok(keyframes)
}

fn validate_source_video_path(session_dir: &Path, video_path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(video_path);
    reject_existing_symlink(&path, "source video")?;
    if !path.is_file() {
        return Err(format!("source video does not exist: {}", path.display()));
    }
    let canonical_video = canonicalize_existing(&path, "source video")?;
    ensure_child_path(session_dir, &canonical_video, "source video")?;
    let extension = canonical_video
        .extension()
        .and_then(|value| value.to_str())
        .ok_or_else(|| {
            format!(
                "source video must be a managed video artifact with an extension: {}",
                canonical_video.display()
            )
        })?;
    if !is_supported_video_extension(extension) {
        return Err(format!(
            "source video extension is not supported for {}",
            canonical_video.display()
        ));
    }
    Ok(canonical_video)
}

fn prepare_keyframes_dir(session_dir: &Path) -> Result<PathBuf, String> {
    let keyframes_dir = session_dir.join("keyframes");
    reject_existing_symlink(&keyframes_dir, "keyframes directory")?;
    fs::create_dir_all(&keyframes_dir).map_err(|err| {
        format!(
            "failed to create keyframes directory {}: {err}",
            keyframes_dir.display()
        )
    })?;
    let canonical_keyframes = canonicalize_existing(&keyframes_dir, "keyframes directory")?;
    ensure_child_path(session_dir, &canonical_keyframes, "keyframes directory")?;
    clear_keyframes_dir_without_following_symlinks(&canonical_keyframes)?;
    Ok(canonical_keyframes)
}

fn clear_keyframes_dir_without_following_symlinks(keyframes_dir: &Path) -> Result<(), String> {
    for entry in fs::read_dir(keyframes_dir).map_err(|err| {
        format!(
            "failed to read keyframes directory {}: {err}",
            keyframes_dir.display()
        )
    })? {
        let entry = entry.map_err(|err| format!("failed to read keyframes entry: {err}"))?;
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|err| {
            format!(
                "failed to inspect keyframes entry {}: {err}",
                path.display()
            )
        })?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "keyframe output directory contains symlink: {}",
                path.display()
            ));
        }
        if metadata.is_dir() {
            fs::remove_dir_all(&path).map_err(|err| {
                format!(
                    "failed to remove stale keyframes directory {}: {err}",
                    path.display()
                )
            })?;
        } else if metadata.is_file() {
            fs::remove_file(&path).map_err(|err| {
                format!(
                    "failed to remove stale keyframes file {}: {err}",
                    path.display()
                )
            })?;
        } else {
            return Err(format!(
                "keyframe output directory contains unsupported entry: {}",
                path.display()
            ));
        }
    }
    Ok(())
}

fn validate_keyframe_artifacts(
    session_dir: &Path,
    keyframes_dir: &Path,
    keyframes: Vec<KeyframeArtifact>,
) -> Result<Vec<KeyframeArtifact>, String> {
    let mut safe_keyframes = Vec::new();
    for keyframe in keyframes {
        let path = PathBuf::from(&keyframe.path);
        reject_existing_symlink(&path, "keyframe artifact")?;
        if !path.is_file() {
            return Err(format!(
                "keyframe artifact does not exist: {}",
                path.display()
            ));
        }
        let canonical_path = canonicalize_existing(&path, "keyframe artifact")?;
        ensure_child_path(session_dir, &canonical_path, "keyframe artifact")?;
        ensure_child_path(keyframes_dir, &canonical_path, "keyframe artifact")?;
        safe_keyframes.push(KeyframeArtifact {
            path: canonical_path.to_string_lossy().to_string(),
            ..keyframe
        });
    }
    Ok(safe_keyframes)
}

fn tesseract_status_for(executable: &Path) -> OcrAdapterStatus {
    let mut command = Command::new(executable);
    command.arg("--version");
    match run_command_status(command, TOOL_STATUS_TIMEOUT, "tesseract --version") {
        Ok(status) if status.success() => OcrAdapterStatus::Available,
        Ok(status) => {
            OcrAdapterStatus::Unavailable(format!("tesseract exited with status {status}"))
        }
        Err(err) => OcrAdapterStatus::Unavailable(format!("tesseract unavailable: {err}")),
    }
}

fn run_command_status(
    mut command: Command,
    timeout: Duration,
    label: &str,
) -> Result<ExitStatus, String> {
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| format!("failed to spawn {label}: {err}"))?;

    let started = Instant::now();
    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|err| format!("failed to wait for {label}: {err}"))?
        {
            return Ok(status);
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{label} timed out"));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn extract_ocr_with_tesseract(
    executable: &Path,
    keyframes: &[KeyframeArtifact],
    timeout: Duration,
) -> Result<Vec<OcrItem>, String> {
    let mut items = Vec::new();

    for keyframe in keyframes {
        let frame_path = PathBuf::from(&keyframe.path);
        let parent = frame_path
            .parent()
            .ok_or_else(|| format!("keyframe path has no parent: {}", frame_path.display()))?;
        let stdout_path = parent.join(format!("tesseract-{}-stdout.txt", keyframe.id));
        let stderr_path = parent.join(format!("tesseract-{}-stderr.log", keyframe.id));
        let mut command = Command::new(executable);
        command.arg(&frame_path).arg("stdout").arg("--psm").arg("6");
        let output = run_command_with_output_files(command, timeout, &stdout_path, &stderr_path)
            .map_err(|err| format!("tesseract OCR failed for {}: {err}", frame_path.display()))?;

        if !output.status_success {
            return Err(format!(
                "tesseract OCR failed for {}: {}",
                frame_path.display(),
                output.stderr
            ));
        }

        let text = output.stdout.trim().to_string();
        if text.is_empty() {
            continue;
        }

        items.push(OcrItem {
            id: format!("ocr-{}", keyframe.id.trim_start_matches("kf-")),
            timestamp_ms: keyframe.timestamp_ms,
            frame_id: Some(keyframe.id.clone()),
            frame_path: Some(keyframe.path.clone()),
            text: text.clone(),
            confidence: None,
            evidence_summary: Some(format!(
                "OCR {} @ {} 关联 {}：{}",
                keyframe.id,
                format_timestamp(keyframe.timestamp_ms),
                keyframe.path,
                text
            )),
        });
    }

    Ok(items)
}

struct CommandOutputSummary {
    status_success: bool,
    stdout: String,
    stderr: String,
}

fn run_command_with_output_files(
    mut command: Command,
    timeout: Duration,
    stdout_path: &Path,
    stderr_path: &Path,
) -> Result<CommandOutputSummary, String> {
    reject_existing_symlink(stdout_path, "command stdout log")?;
    reject_existing_symlink(stderr_path, "command stderr log")?;
    let stdout_file = fs::File::create(stdout_path)
        .map_err(|err| format!("failed to create command stdout log: {err}"))?;
    let stderr_file = fs::File::create(stderr_path)
        .map_err(|err| format!("failed to create command stderr log: {err}"))?;
    let mut child = command
        .stdout(Stdio::from(stdout_file))
        .stderr(Stdio::from(stderr_file))
        .spawn()
        .map_err(|err| format!("failed to spawn command: {err}"))?;

    let started = Instant::now();
    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|err| format!("failed to wait for command: {err}"))?
        {
            break status;
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            let stderr = read_stderr_summary(stderr_path);
            cleanup_command_logs(stdout_path, stderr_path);
            return Err(format!("command timed out: {stderr}"));
        }
        thread::sleep(Duration::from_millis(50));
    };

    let stdout = read_stderr_summary(stdout_path);
    let stderr = read_stderr_summary(stderr_path);
    cleanup_command_logs(stdout_path, stderr_path);
    Ok(CommandOutputSummary {
        status_success: status.success(),
        stdout,
        stderr,
    })
}

fn cleanup_command_logs(stdout_path: &Path, stderr_path: &Path) {
    let _ = fs::remove_file(stdout_path);
    let _ = fs::remove_file(stderr_path);
}

fn is_supported_video_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "mov" | "mp4" | "m4v" | "webm"
    )
}

fn canonicalize_existing(path: &Path, label: &str) -> Result<PathBuf, String> {
    reject_existing_symlink(path, label)?;
    path.canonicalize()
        .map_err(|err| format!("failed to canonicalize {label} {}: {err}", path.display()))
}

fn ensure_child_path(parent: &Path, child: &Path, label: &str) -> Result<(), String> {
    if child.starts_with(parent) {
        Ok(())
    } else {
        Err(format!(
            "{label} must stay inside session directory: {}",
            child.display()
        ))
    }
}

fn read_stderr_summary(path: &Path) -> String {
    match fs::read_to_string(path) {
        Ok(content) => truncate_summary(&content),
        Err(_) => "no stderr captured".to_string(),
    }
}

fn truncate_summary(value: &str) -> String {
    let compact = value.trim().replace('\n', " ");
    if compact.chars().count() <= STDERR_SUMMARY_LIMIT {
        return compact;
    }
    format!(
        "{}...",
        compact
            .chars()
            .take(STDERR_SUMMARY_LIMIT)
            .collect::<String>()
    )
}

fn sanitize_frame_sample_rate(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value
    } else {
        1.0
    }
}

fn format_timestamp(timestamp_ms: u64) -> String {
    let seconds = timestamp_ms / 1000;
    let minutes = seconds / 60;
    let remaining_seconds = seconds % 60;
    format!("{minutes:02}:{remaining_seconds:02}")
}

fn write_json_without_following_symlink<T: Serialize>(
    path: &Path,
    value: &T,
) -> Result<(), String> {
    reject_existing_symlink(path, "video preprocessing artifact")?;
    let content = serde_json::to_vec_pretty(value)
        .map_err(|err| format!("failed to serialize {}: {err}", path.display()))?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(path)
        .map_err(|err| format!("failed to write {}: {err}", path.display()))?;
    file.write_all(&content)
        .map_err(|err| format!("failed to write {}: {err}", path.display()))
}

fn reject_existing_symlink(path: &Path, label: &str) -> Result<(), String> {
    if let Ok(metadata) = fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(format!("unsafe {label}: {} is a symlink", path.display()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn build_trace_events_preserves_successful_ocr_items() {
        let keyframe = KeyframeArtifact {
            id: "kf-000001".to_string(),
            timestamp_ms: 1000,
            path: "/session/keyframes/frame-000001.png".to_string(),
            summary: "关键帧 00:01".to_string(),
        };
        let ocr = OcrReport {
            status: "succeeded".to_string(),
            adapter: "fixture".to_string(),
            items: vec![OcrItem {
                id: "ocr-000001".to_string(),
                timestamp_ms: 1000,
                frame_id: Some("kf-000001".to_string()),
                frame_path: Some("/session/keyframes/frame-000001.png".to_string()),
                text: "Build succeeded".to_string(),
                confidence: Some(0.92),
                evidence_summary: None,
            }],
            reason: None,
        };

        let trace = build_trace_events(
            &PreprocessVideoInput {
                session_id: "session-001".to_string(),
                video_path: "/session/source-video.mov".to_string(),
                video_source_kind: "recording".to_string(),
                goal_description: "生成技能".to_string(),
                frame_sample_rate: 1.0,
                max_video_seconds: 30,
                context_events: vec![],
            },
            Path::new("/session/source-video.mov"),
            &[keyframe],
            &ocr,
            Path::new("/session/ocr.json"),
            &[],
        );

        let ocr_event = trace
            .iter()
            .find(|event| event.kind == "ocr")
            .expect("OCR item should become a trace event");
        assert_eq!(ocr_event.timestamp_ms, 1000);
        assert!(ocr_event.summary.contains("Build succeeded"));
        assert_eq!(
            ocr_event.evidence[0].frame_path.as_deref(),
            Some("/session/keyframes/frame-000001.png")
        );
        assert!(ocr_event.evidence[0].summary.contains("ocr-000001"));
    }

    #[cfg(unix)]
    #[test]
    fn tesseract_command_success_creates_ocr_items() {
        let temp = tempfile::tempdir().unwrap();
        let executable = temp.path().join("fake-tesseract");
        fs::write(
            &executable,
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\nprintf 'Detected text\\n'\n",
        )
        .unwrap();
        let mut permissions = fs::metadata(&executable).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&executable, permissions).unwrap();
        let frame_path = temp.path().join("frame-000001.png");
        fs::write(&frame_path, b"png").unwrap();

        let status = tesseract_status_for(&executable);
        assert!(matches!(status, OcrAdapterStatus::Available));
        let items = extract_ocr_with_tesseract(
            &executable,
            &[KeyframeArtifact {
                id: "kf-000001".to_string(),
                timestamp_ms: 1200,
                path: frame_path.to_string_lossy().to_string(),
                summary: "关键帧 00:01".to_string(),
            }],
            Duration::from_secs(2),
        )
        .unwrap();

        assert_eq!(items.len(), 1);
        assert_eq!(items[0].text, "Detected text");
        assert_eq!(items[0].frame_id.as_deref(), Some("kf-000001"));
        assert_eq!(items[0].timestamp_ms, 1200);
    }

    #[test]
    fn missing_tesseract_reports_unavailable() {
        let status = tesseract_status_for(Path::new("/definitely/missing/tesseract"));

        assert!(matches!(status, OcrAdapterStatus::Unavailable(_)));
    }
}
