use std::env;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

const MAX_CAPTURED_OUTPUT_BYTES: usize = 4_096;
const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 120_000;

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ToolInstallKind {
    Brew,
    Npm,
    Pip,
    Uv,
    Cargo,
    CustomAdapter,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCommandPlan {
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterWritePlan {
    pub relative_path: String,
    pub content: String,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallationPlan {
    pub id: String,
    pub session_id: String,
    pub name: String,
    pub kind: ToolInstallKind,
    pub source: String,
    pub version: String,
    pub checksum: Option<String>,
    pub checksum_description: String,
    pub command: Option<ToolCommandPlan>,
    pub write_locations: Vec<String>,
    pub uninstall: String,
    pub risks: Vec<String>,
    pub rollback: Vec<String>,
    pub adapter: Option<AdapterWritePlan>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteToolInstallationInput {
    pub plan: ToolInstallationPlan,
    pub user_confirmed: bool,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallationRecord {
    pub id: String,
    pub plan_id: String,
    pub status: String,
    pub command: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub failure_reason: Option<String>,
    pub installed_path: String,
    pub rollback: Vec<String>,
    pub review_required: bool,
    pub record_path: String,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

pub trait CommandRunner {
    fn run(&self, command: &ToolCommandPlan, timeout_ms: u64) -> Result<CommandOutput, String>;
}

pub struct SystemCommandRunner;

impl CommandRunner for SystemCommandRunner {
    fn run(&self, command: &ToolCommandPlan, timeout_ms: u64) -> Result<CommandOutput, String> {
        let mut child = Command::new(&command.program)
            .args(&command.args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| format!("failed to spawn installer command: {err}"))?;
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            if let Some(status) = child
                .try_wait()
                .map_err(|err| format!("failed to poll installer command: {err}"))?
            {
                let output = child
                    .wait_with_output()
                    .map_err(|err| format!("failed to collect installer output: {err}"))?;
                return Ok(CommandOutput {
                    exit_code: status.code(),
                    stdout: String::from_utf8_lossy(&output.stdout).to_string(),
                    stderr: String::from_utf8_lossy(&output.stderr).to_string(),
                    timed_out: false,
                });
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let output = child.wait_with_output().map_err(|err| {
                    format!("failed to collect timed out installer output: {err}")
                })?;
                return Ok(CommandOutput {
                    exit_code: None,
                    stdout: String::from_utf8_lossy(&output.stdout).to_string(),
                    stderr: String::from_utf8_lossy(&output.stderr).to_string(),
                    timed_out: true,
                });
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

pub fn execute_tool_installation(
    app: tauri::AppHandle,
    input: ExecuteToolInstallationInput,
) -> Result<ToolInstallationRecord, String> {
    let sessions_root = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("failed to resolve app data directory: {err}"))?
        .join("sessions");
    std::fs::create_dir_all(&sessions_root).map_err(|err| {
        format!(
            "failed to create sessions root {}: {err}",
            sessions_root.display()
        )
    })?;
    execute_tool_installation_from_root(
        &sessions_root,
        input.plan,
        input.user_confirmed,
        input.dry_run,
        clamp_timeout_ms(input.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS)),
        &SystemCommandRunner,
    )
}

pub fn preview_tool_installation_plan(plan: &ToolInstallationPlan) -> Result<String, String> {
    validate_plan_identity(plan)?;
    match plan.kind {
        ToolInstallKind::CustomAdapter => {
            let adapter = plan
                .adapter
                .as_ref()
                .ok_or_else(|| "custom adapter plan requires adapter write details".to_string())?;
            validate_adapter_relative_path(&adapter.relative_path)?;
            Ok(format!("write adapter {}", adapter.relative_path))
        }
        _ => {
            let command = plan
                .command
                .as_ref()
                .ok_or_else(|| "installer plan requires a structured command".to_string())?;
            validate_command_for_kind(&plan.kind, command)?;
            Ok(format_command(command))
        }
    }
}

pub fn execute_tool_installation_from_root(
    sessions_root: &Path,
    plan: ToolInstallationPlan,
    user_confirmed: bool,
    dry_run: bool,
    timeout_ms: u64,
    runner: &dyn CommandRunner,
) -> Result<ToolInstallationRecord, String> {
    let path_env = env::var("PATH").unwrap_or_default();
    execute_tool_installation_from_root_with_path_env(
        sessions_root,
        plan,
        user_confirmed,
        dry_run,
        timeout_ms,
        &path_env,
        runner,
    )
}

pub fn execute_tool_installation_from_root_with_path_env(
    sessions_root: &Path,
    plan: ToolInstallationPlan,
    user_confirmed: bool,
    dry_run: bool,
    timeout_ms: u64,
    path_env: &str,
    runner: &dyn CommandRunner,
) -> Result<ToolInstallationRecord, String> {
    let command_preview = preview_tool_installation_plan(&plan)?;
    if !user_confirmed && !dry_run {
        return Err("tool installation requires explicit user confirmation".to_string());
    }
    let timeout_ms = clamp_timeout_ms(timeout_ms);

    let sessions_root = canonicalize_existing(sessions_root, "sessions root")?;
    let session_dir =
        canonicalize_existing(&sessions_root.join(&plan.session_id), "session directory")?;
    ensure_child_path(&sessions_root, &session_dir, "session directory")?;

    let created_at = timestamp_string();
    let mut record = ToolInstallationRecord {
        id: format!("tool-installation-{}-{created_at}", plan.id),
        plan_id: plan.id.clone(),
        status: "running".to_string(),
        command: command_preview.clone(),
        exit_code: None,
        stdout: String::new(),
        stderr: String::new(),
        failure_reason: None,
        installed_path: plan.write_locations.join("; "),
        rollback: plan.rollback.clone(),
        review_required: plan.kind == ToolInstallKind::CustomAdapter,
        record_path: String::new(),
        created_at,
    };

    if dry_run {
        record.status = "preview".to_string();
        record.stdout = format!("dry-run preview: {command_preview}");
        return persist_record(&session_dir, record);
    }

    if plan.kind == ToolInstallKind::CustomAdapter {
        let adapter = plan
            .adapter
            .as_ref()
            .ok_or_else(|| "custom adapter plan requires adapter write details".to_string())?;
        let adapter_path = write_adapter_file(&session_dir, adapter)?;
        record.status = "succeeded".to_string();
        record.installed_path = adapter_path.to_string_lossy().to_string();
        record.stdout =
            "adapter written; review or verification required before execution".to_string();
        return persist_record(&session_dir, record);
    }

    let mut command = plan
        .command
        .clone()
        .ok_or_else(|| "installer plan requires a structured command".to_string())?;
    let canonical_program = match resolve_tool_program_path(&command.program, path_env) {
        Ok(path) => path,
        Err(error) => {
            record.status = "failed".to_string();
            record.stderr = truncate_and_redact(&error);
            record.failure_reason = Some(error);
            return persist_record(&session_dir, record);
        }
    };
    command.program = canonical_program.to_string_lossy().to_string();
    match runner.run(&command, timeout_ms) {
        Ok(output) => {
            record.exit_code = output.exit_code;
            record.stdout = truncate_and_redact(&output.stdout);
            record.stderr = truncate_and_redact(&output.stderr);
            if output.timed_out {
                record.status = "failed".to_string();
                record.failure_reason = Some("command timed out".to_string());
            } else if output.exit_code == Some(0) {
                record.status = "succeeded".to_string();
            } else {
                record.status = "failed".to_string();
                record.failure_reason = Some(format!(
                    "command exited with code {}",
                    output
                        .exit_code
                        .map(|code| code.to_string())
                        .unwrap_or_else(|| "unknown".to_string())
                ));
            }
        }
        Err(error) => {
            record.status = "failed".to_string();
            record.stderr = truncate_and_redact(&error);
            record.failure_reason = Some("failed to run installer command".to_string());
        }
    }
    persist_record(&session_dir, record)
}

pub fn resolve_tool_program_path(program: &str, path_env: &str) -> Result<PathBuf, String> {
    if program.contains('/') || program.contains('\\') || Path::new(program).is_absolute() {
        return Err(
            "installer program must be an allowlisted name, not an absolute or relative path"
                .to_string(),
        );
    }
    validate_safe_name(program, "installer program")?;
    for directory in env::split_paths(path_env) {
        if directory.as_os_str().is_empty() {
            continue;
        }
        let candidate = directory.join(program);
        if !candidate.exists() {
            continue;
        }
        reject_existing_symlink(&candidate, "installer program")?;
        let metadata = std::fs::metadata(&candidate).map_err(|err| {
            format!(
                "failed to inspect installer program {}: {err}",
                candidate.display()
            )
        })?;
        if !metadata.is_file() {
            continue;
        }
        return candidate
            .canonicalize()
            .map_err(|err| format!("failed to canonicalize installer program: {err}"));
    }
    Err(format!("installer program {program} was not found on PATH"))
}

fn validate_plan_identity(plan: &ToolInstallationPlan) -> Result<(), String> {
    validate_safe_name(&plan.id, "plan id")?;
    validate_safe_name(&plan.session_id, "session id")?;
    if plan.name.trim().is_empty()
        || plan.source.trim().is_empty()
        || plan.version.trim().is_empty()
    {
        return Err("tool installation plan is missing source, name, or version".to_string());
    }
    Ok(())
}

fn validate_command_for_kind(
    kind: &ToolInstallKind,
    command: &ToolCommandPlan,
) -> Result<(), String> {
    let allowed_program = match kind {
        ToolInstallKind::Brew => "brew",
        ToolInstallKind::Npm => "npm",
        ToolInstallKind::Pip => "pip",
        ToolInstallKind::Uv => "uv",
        ToolInstallKind::Cargo => "cargo",
        ToolInstallKind::CustomAdapter => {
            return Err("adapter plans cannot execute commands".to_string())
        }
    };
    if command.program != allowed_program {
        return Err(format!(
            "installer program {} is not allowed for {:?}",
            command.program, kind
        ));
    }
    if command.args.is_empty() {
        return Err("installer command requires arguments".to_string());
    }
    for arg in &command.args {
        validate_safe_command_arg(arg)?;
    }
    match kind {
        ToolInstallKind::Brew if command.args.first().map(String::as_str) == Some("install") => {
            Ok(())
        }
        ToolInstallKind::Npm
            if command
                .args
                .starts_with(&["install".to_string(), "--global".to_string()]) =>
        {
            Ok(())
        }
        ToolInstallKind::Pip if command.args.starts_with(&["install".to_string()]) => Ok(()),
        ToolInstallKind::Uv
            if command
                .args
                .starts_with(&["tool".to_string(), "install".to_string()]) =>
        {
            Ok(())
        }
        ToolInstallKind::Cargo if command.args.starts_with(&["install".to_string()]) => Ok(()),
        _ => Err("installer command shape is not allowlisted".to_string()),
    }
}

fn validate_safe_name(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.contains('/')
        || value.contains('\\')
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(format!("unsafe {label}: {value:?}"));
    }
    Ok(())
}

fn validate_safe_command_arg(arg: &str) -> Result<(), String> {
    if arg.is_empty()
        || arg.len() > 256
        || arg.starts_with('/')
        || arg.starts_with('-') && !matches!(arg, "--global" | "--user" | "--locked")
        || !arg.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'-' | b'_' | b'@' | b'/' | b':' | b'=' | b'+')
        })
        || arg.contains("..")
        || arg.contains("//")
    {
        return Err(format!("unsafe command argument: {arg:?}"));
    }
    Ok(())
}

fn validate_adapter_relative_path(relative_path: &str) -> Result<(), String> {
    let path = Path::new(relative_path);
    if path.is_absolute() {
        return Err("unsafe adapter path: absolute paths are not allowed".to_string());
    }
    let mut components = path.components();
    let Some(Component::Normal(first)) = components.next() else {
        return Err("unsafe adapter path".to_string());
    };
    if first != "adapters" && first != "tool-adapters" {
        return Err("unsafe adapter path: must be under adapters/ or tool-adapters/".to_string());
    }
    for component in components {
        match component {
            Component::Normal(value) => {
                let text = value
                    .to_str()
                    .ok_or_else(|| "unsafe adapter path: non-utf8 component".to_string())?;
                validate_safe_path_component(text, "adapter path component")?;
            }
            _ => return Err("unsafe adapter path: path traversal is not allowed".to_string()),
        }
    }
    Ok(())
}

fn validate_safe_path_component(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(format!("unsafe {label}: {value:?}"));
    }
    Ok(())
}

fn write_adapter_file(session_dir: &Path, adapter: &AdapterWritePlan) -> Result<PathBuf, String> {
    validate_adapter_relative_path(&adapter.relative_path)?;
    let target = session_dir.join(&adapter.relative_path);
    let parent = target
        .parent()
        .ok_or_else(|| "unsafe adapter path: missing parent directory".to_string())?;
    ensure_no_symlink_ancestors(session_dir, parent)?;
    std::fs::create_dir_all(parent).map_err(|err| {
        format!(
            "failed to create adapter directory {}: {err}",
            parent.display()
        )
    })?;
    ensure_no_symlink_ancestors(session_dir, parent)?;
    reject_existing_symlink(&target, "adapter file")?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(&target)
        .map_err(|err| format!("failed to write adapter {}: {err}", target.display()))?;
    file.write_all(adapter.content.as_bytes())
        .map_err(|err| format!("failed to write adapter {}: {err}", target.display()))?;
    let canonical_parent = canonicalize_existing(parent, "adapter directory")?;
    ensure_child_path(session_dir, &canonical_parent, "adapter directory")?;
    canonicalize_existing(&target, "adapter file")
}

fn ensure_no_symlink_ancestors(root: &Path, target_parent: &Path) -> Result<(), String> {
    let relative = target_parent
        .strip_prefix(root)
        .map_err(|_| "unsafe adapter path: parent escapes session directory".to_string())?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component);
        reject_existing_symlink(&current, "adapter directory")?;
    }
    Ok(())
}

fn persist_record(
    session_dir: &Path,
    mut record: ToolInstallationRecord,
) -> Result<ToolInstallationRecord, String> {
    let records_dir = session_dir.join("tool-installation-records");
    std::fs::create_dir_all(&records_dir).map_err(|err| {
        format!(
            "failed to create tool installation records directory {}: {err}",
            records_dir.display()
        )
    })?;
    reject_existing_symlink(&records_dir, "tool installation records directory")?;
    let record_path = records_dir.join(format!("{}.json", record.id));
    reject_existing_symlink(&record_path, "tool installation record")?;
    record.record_path = record_path.to_string_lossy().to_string();
    let bytes = serde_json::to_vec_pretty(&record)
        .map_err(|err| format!("failed to serialize tool installation record: {err}"))?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(&record_path)
        .map_err(|err| format!("failed to write {}: {err}", record_path.display()))?;
    file.write_all(&bytes)
        .map_err(|err| format!("failed to write {}: {err}", record_path.display()))?;
    Ok(record)
}

fn canonicalize_existing(path: &Path, label: &str) -> Result<PathBuf, String> {
    reject_existing_symlink(path, label)?;
    path.canonicalize()
        .map_err(|err| format!("failed to canonicalize {label}: {err}"))
}

fn ensure_child_path(root: &Path, target: &Path, label: &str) -> Result<(), String> {
    if !target.starts_with(root) {
        return Err(format!("unsafe {label}"));
    }
    Ok(())
}

fn reject_existing_symlink(path: &Path, label: &str) -> Result<(), String> {
    if let Ok(metadata) = std::fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(format!("unsafe {label}: {} is a symlink", path.display()));
        }
    }
    Ok(())
}

fn format_command(command: &ToolCommandPlan) -> String {
    std::iter::once(command.program.as_str())
        .chain(command.args.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ")
}

fn truncate_and_redact(value: &str) -> String {
    let redacted = redact_secrets(value);
    if redacted.len() <= MAX_CAPTURED_OUTPUT_BYTES {
        return redacted;
    }
    let mut end = 0;
    for (index, character) in redacted.char_indices() {
        let next = index + character.len_utf8();
        if next > MAX_CAPTURED_OUTPUT_BYTES {
            break;
        }
        end = next;
    }
    format!(
        "{}\n[truncated {} bytes]",
        &redacted[..end],
        redacted.len() - end
    )
}

fn redact_secrets(value: &str) -> String {
    value.split_inclusive('\n').map(redact_line).collect()
}

fn redact_line(line: &str) -> String {
    let newline = if line.ends_with('\n') { "\n" } else { "" };
    let content = line.trim_end_matches('\n');
    let lower = content.to_ascii_lowercase();
    if lower.starts_with("authorization: bearer ") {
        return format!("Authorization: Bearer [REDACTED]{newline}");
    }
    if lower.starts_with("x-api-key:") {
        let label = content.split(':').next().unwrap_or("x-api-key");
        return format!("{label}: [REDACTED]{newline}");
    }

    let redacted = content
        .split(' ')
        .map(redact_token)
        .collect::<Vec<_>>()
        .join(" ");
    format!("{redacted}{newline}")
}

fn redact_token(token: &str) -> String {
    if let Some((key, value)) = token.split_once('=') {
        let lower_key = key.to_ascii_lowercase();
        if lower_key.contains("password")
            || lower_key.contains("token")
            || lower_key.contains("auth")
            || lower_key.contains("api_key")
            || looks_secret_value(value)
        {
            return format!("{key}=[REDACTED]");
        }
    }
    if looks_secret_value(token) {
        return "[REDACTED]".to_string();
    }
    token.to_string()
}

fn looks_secret_value(value: &str) -> bool {
    let trimmed = value.trim_matches(|character: char| matches!(character, '"' | '\'' | ',' | ';'));
    trimmed.starts_with("sk-")
        || trimmed.starts_with("npm_")
        || trimmed.to_ascii_lowercase().contains("secret")
}

fn clamp_timeout_ms(timeout_ms: u64) -> u64 {
    timeout_ms.clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
}

fn timestamp_string() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    format!("unix-ns-{nanos}")
}
