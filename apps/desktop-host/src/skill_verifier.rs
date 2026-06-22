use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(unix)]
use std::os::unix::process::CommandExt;

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 20 * 1024 * 1024;
const OUTPUT_LIMIT: usize = 8 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 10_000;
static UNIQUE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifySkillInput {
    pub session_id: String,
    pub package_name: String,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub verification_model_config: Option<serde_json::Value>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationReportArtifacts {
    pub json_path: String,
    pub markdown_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationExecutionResult {
    pub status: String,
    pub summary: String,
    pub logs: Vec<String>,
    pub command: Option<String>,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationResult {
    pub id: String,
    pub status: String,
    pub mode: String,
    pub verification_model_config: Option<serde_json::Value>,
    pub command: String,
    pub test_input: Vec<String>,
    pub execution_result: VerificationExecutionResult,
    pub checked_outputs: Vec<String>,
    pub report_artifacts: VerificationReportArtifacts,
    pub message: String,
    pub error_message: Option<String>,
    pub suggestions: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone)]
enum VerificationEntry {
    Script {
        relative_path: &'static str,
        program: &'static str,
        args: Vec<&'static str>,
    },
    Fixture(&'static str),
}

pub fn verify_skill_package_from_session(
    sessions_root: &Path,
    input: VerifySkillInput,
) -> Result<VerificationResult, String> {
    validate_safe_name(&input.session_id, "session id")?;
    validate_safe_name(&input.package_name, "package name")?;
    let mode = normalize_verification_mode(input.mode.as_deref())?;
    reject_existing_symlink(sessions_root, "session base directory")?;
    let sessions_root = canonicalize_existing(sessions_root, "session base directory")?;
    let session_dir = sessions_root.join(&input.session_id);
    reject_existing_symlink(&session_dir, "session directory")?;
    let session_dir = canonicalize_existing(&session_dir, "session directory")?;
    ensure_child_path(&sessions_root, &session_dir, "session directory")?;
    let skill_dir = resolve_managed_skill_dir(&session_dir, &input.package_name)?;

    let created_at = unix_ms_id();
    let mut checked_outputs = Vec::new();
    let mut failures = Vec::new();
    let mut suggestions = Vec::new();
    let mut logs = Vec::new();

    validate_structure(
        &skill_dir,
        &mut checked_outputs,
        &mut failures,
        &mut suggestions,
    )?;
    let entry = find_verification_entry(
        &skill_dir,
        &mut checked_outputs,
        &mut failures,
        &mut suggestions,
    )?;

    let timeout_ms = input
        .timeout_ms
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(1_000, 30_000);
    let (status, message, error_message, execution_result) = if failures.is_empty() {
        if mode == "basic" {
            logs.push("基础验证：已确认结构和验证入口，未执行脚本。".to_string());
            (
                "passed".to_string(),
                "基础验证通过：结构和验证入口存在，未执行沙箱脚本。".to_string(),
                None,
                VerificationExecutionResult {
                    status: "passed".to_string(),
                    summary: "基础验证通过：结构和验证入口存在，未执行沙箱脚本。".to_string(),
                    logs,
                    command: None,
                    exit_code: Some(0),
                    stdout: "".to_string(),
                    stderr: "".to_string(),
                    timed_out: false,
                },
            )
        } else {
            match entry {
                Some(VerificationEntry::Fixture(path)) => {
                    logs.push(format!("fixture 验证通过：{path}"));
                    (
                        "passed".to_string(),
                        "沙盒验证通过：fixture 输入可读取，未执行外部命令。".to_string(),
                        None,
                        VerificationExecutionResult {
                            status: "passed".to_string(),
                            summary: format!("使用 {path} 完成 fixture-only 验证。"),
                            logs,
                            command: None,
                            exit_code: Some(0),
                            stdout: "".to_string(),
                            stderr: "".to_string(),
                            timed_out: false,
                        },
                    )
                }
                Some(VerificationEntry::Script {
                    relative_path,
                    program,
                    args,
                }) => {
                    let original_script = skill_dir.join(relative_path);
                    let script_content = read_small_text_file(&original_script, relative_path)?;
                    let copied = copy_skill_to_isolated_workspace(&skill_dir)?;
                    let script_path = copied.skill_dir.join(relative_path);
                    let mut command_args = vec![script_path.to_string_lossy().to_string()];
                    command_args.extend(args.iter().map(|arg| (*arg).to_string()));
                    let command_text = std::iter::once(program.to_string())
                        .chain(command_args.iter().cloned())
                        .collect::<Vec<_>>()
                        .join(" ");
                    if let Some(reason) = detect_network_intent(&script_content) {
                        logs.push(format!("执行命令：{command_text}"));
                        logs.push(format!("阻止联网行为：{reason}"));
                        (
                            "failed".to_string(),
                            "沙盒验证失败：验证脚本包含联网行为，已阻止执行。".to_string(),
                            Some(reason.clone()),
                            VerificationExecutionResult {
                                status: "failed".to_string(),
                                summary: "验证脚本包含联网行为，未执行 dry-run 命令。".to_string(),
                                logs,
                                command: Some(command_text),
                                exit_code: None,
                                stdout: "".to_string(),
                                stderr: reason,
                                timed_out: false,
                            },
                        )
                    } else {
                        match run_allowed_command(
                            program,
                            &command_args,
                            &copied.skill_dir,
                            &copied.work_dir,
                            timeout_ms,
                        ) {
                            Err(err) => {
                                let network_isolation_unavailable =
                                    err.contains("无法提供网络隔离");
                                logs.push(format!("执行命令：{command_text}"));
                                logs.push(if network_isolation_unavailable {
                                    format!("未执行脚本验证：{err}")
                                } else {
                                    format!("启动失败：{err}")
                                });
                                (
                                    "failed".to_string(),
                                    if network_isolation_unavailable {
                                        "沙盒验证失败：无法提供网络隔离，未执行脚本验证。"
                                            .to_string()
                                    } else {
                                        "沙盒验证失败：验证命令无法启动。".to_string()
                                    },
                                    Some(err.clone()),
                                    VerificationExecutionResult {
                                        status: "failed".to_string(),
                                        summary: if network_isolation_unavailable {
                                            "无法提供网络隔离，未执行脚本验证。".to_string()
                                        } else {
                                            format!("{command_text} 启动失败。")
                                        },
                                        logs,
                                        command: Some(command_text),
                                        exit_code: None,
                                        stdout: "".to_string(),
                                        stderr: err,
                                        timed_out: false,
                                    },
                                )
                            }
                            Ok(output) => {
                                let passed = output.exit_code == Some(0) && !output.timed_out;
                                logs.push(format!("执行命令：{command_text}"));
                                logs.push(format!(
                                    "退出码：{}",
                                    output
                                        .exit_code
                                        .map_or("timeout".to_string(), |code| code.to_string())
                                ));
                                if output.timed_out {
                                    logs.push("命令超时。".to_string());
                                }
                                (
                                    if passed { "passed" } else { "failed" }.to_string(),
                                    if passed {
                                        "沙盒验证通过：允许的 dry-run 命令执行成功。".to_string()
                                    } else {
                                        "沙盒验证失败：允许的 dry-run 命令未成功完成。".to_string()
                                    },
                                    if passed {
                                        None
                                    } else if output.timed_out {
                                        Some("验证命令超时。".to_string())
                                    } else {
                                        Some(format!(
                                            "验证命令退出码为 {}。",
                                            output
                                                .exit_code
                                                .map_or("unknown".to_string(), |code| code
                                                    .to_string())
                                        ))
                                    },
                                    VerificationExecutionResult {
                                        status: if passed { "passed" } else { "failed" }
                                            .to_string(),
                                        summary: if passed {
                                            format!("{command_text} 执行成功。")
                                        } else {
                                            format!("{command_text} 执行失败。")
                                        },
                                        logs,
                                        command: Some(command_text),
                                        exit_code: output.exit_code,
                                        stdout: output.stdout,
                                        stderr: output.stderr,
                                        timed_out: output.timed_out,
                                    },
                                )
                            }
                        }
                    }
                }
                None => {
                    unreachable!("structure validation records a failure when entry is missing")
                }
            }
        }
    } else {
        suggestions.push("补齐缺失文件后重新运行沙盒验证。".to_string());
        (
            "failed".to_string(),
            "结构验证失败：未进入沙盒命令执行阶段。".to_string(),
            Some(failures.join("；")),
            VerificationExecutionResult {
                status: "not_run".to_string(),
                summary: "结构验证未通过，因此没有执行外部命令。".to_string(),
                logs: failures
                    .iter()
                    .map(|failure| format!("失败：{failure}"))
                    .collect(),
                command: None,
                exit_code: None,
                stdout: "".to_string(),
                stderr: "".to_string(),
                timed_out: false,
            },
        )
    };

    if error_message
        .as_deref()
        .is_some_and(|message| message.contains("无法提供网络隔离"))
    {
        suggestions.push(
            "改用 fixture-only 验证、启用可用的 deny-network 沙盒，或在授权测试环境中验证。"
                .to_string(),
        );
    } else if status == "failed" && suggestions.is_empty() {
        suggestions.push("查看 stdout/stderr 后修复 dry-run 脚本，再重新验证。".to_string());
    }

    let json_path = session_dir.join("verification.json");
    let markdown_path = session_dir.join("verification-report.md");
    let mut result = VerificationResult {
        id: format!("verification-{}-{created_at}", input.package_name),
        status,
        mode,
        verification_model_config: input.verification_model_config.clone(),
        command: "后端结构验证 + 隔离工作区 dry-run/fixture 验证".to_string(),
        test_input: vec![
            "SKILL.md frontmatter".to_string(),
            "references/task-model.json".to_string(),
            "references/capability-plan.json".to_string(),
            "允许的 scripts/verify.*、scripts/run.* --dry-run 或 fixture".to_string(),
        ],
        execution_result,
        checked_outputs,
        report_artifacts: VerificationReportArtifacts {
            json_path: json_path.to_string_lossy().to_string(),
            markdown_path: markdown_path.to_string_lossy().to_string(),
        },
        message,
        error_message,
        suggestions,
        created_at,
    };

    write_verification_artifacts(&json_path, &markdown_path, &result)?;
    result.report_artifacts.json_path = json_path.to_string_lossy().to_string();
    result.report_artifacts.markdown_path = markdown_path.to_string_lossy().to_string();
    Ok(result)
}

fn normalize_verification_mode(mode: Option<&str>) -> Result<String, String> {
    match mode.unwrap_or("basic") {
        "basic" => Ok("basic".to_string()),
        "sandbox" => Ok("sandbox".to_string()),
        other => Err(format!("unsupported verification mode: {other}")),
    }
}

fn validate_structure(
    skill_dir: &Path,
    checked_outputs: &mut Vec<String>,
    failures: &mut Vec<String>,
    suggestions: &mut Vec<String>,
) -> Result<(), String> {
    let skill_file = skill_dir.join("SKILL.md");
    match read_small_text_file(&skill_file, "SKILL.md") {
        Ok(content) => {
            checked_outputs.push("SKILL.md".to_string());
            let frontmatter = parse_frontmatter(&content);
            if frontmatter
                .iter()
                .any(|(key, value)| key == "name" && !value.trim().is_empty())
            {
                checked_outputs.push("SKILL.md frontmatter:name".to_string());
            } else {
                failures.push("SKILL.md frontmatter 缺少 name".to_string());
            }
            if frontmatter
                .iter()
                .any(|(key, value)| key == "description" && !value.trim().is_empty())
            {
                checked_outputs.push("SKILL.md frontmatter:description".to_string());
            } else {
                failures.push("SKILL.md frontmatter 缺少 description".to_string());
            }
        }
        Err(err) => {
            failures.push(err);
            suggestions.push("生成或恢复 SKILL.md 后重新验证。".to_string());
        }
    }

    for relative in [
        "references/task-model.json",
        "references/capability-plan.json",
    ] {
        match read_small_text_file(&skill_dir.join(relative), relative) {
            Ok(_) => checked_outputs.push(relative.to_string()),
            Err(_) => failures.push(format!("缺少 {relative}")),
        }
    }
    if failures
        .iter()
        .any(|failure| failure.contains("references/"))
    {
        suggestions.push(
            "恢复 references/task-model.json 和 references/capability-plan.json 后重新验证。"
                .to_string(),
        );
    }
    Ok(())
}

fn find_verification_entry(
    skill_dir: &Path,
    checked_outputs: &mut Vec<String>,
    failures: &mut Vec<String>,
    suggestions: &mut Vec<String>,
) -> Result<Option<VerificationEntry>, String> {
    let entries = [
        VerificationEntry::Script {
            relative_path: "scripts/verify.py",
            program: "python3",
            args: vec![],
        },
        VerificationEntry::Script {
            relative_path: "scripts/verify.js",
            program: "node",
            args: vec![],
        },
        VerificationEntry::Script {
            relative_path: "scripts/run.py",
            program: "python3",
            args: vec!["--dry-run"],
        },
        VerificationEntry::Script {
            relative_path: "scripts/run.js",
            program: "node",
            args: vec!["--dry-run"],
        },
        VerificationEntry::Fixture("tests/fixture.json"),
        VerificationEntry::Fixture("tests/fixtures.json"),
    ];
    for entry in entries {
        let relative_path = match &entry {
            VerificationEntry::Script { relative_path, .. } => relative_path,
            VerificationEntry::Fixture(relative_path) => relative_path,
        };
        let path = skill_dir.join(relative_path);
        reject_existing_symlink(&path, "verification entry")?;
        if path.is_file() {
            read_small_text_file(&path, relative_path)?;
            checked_outputs.push((*relative_path).to_string());
            return Ok(Some(entry));
        }
    }
    failures.push("缺少 scripts/ 或 tests/ 中的最小验证入口".to_string());
    suggestions.push(
        "添加 scripts/verify.py、scripts/run.py 或 tests/fixture.json 作为沙盒验证入口。"
            .to_string(),
    );
    Ok(None)
}

struct IsolatedCopy {
    work_dir: PathBuf,
    skill_dir: PathBuf,
}

impl Drop for IsolatedCopy {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.work_dir);
    }
}

fn copy_skill_to_isolated_workspace(skill_dir: &Path) -> Result<IsolatedCopy, String> {
    let work_dir = std::env::temp_dir().join(format!("mimic-skill-verify-{}", unix_ms_id()));
    fs::create_dir_all(&work_dir).map_err(|err| {
        format!(
            "failed to create verification workspace {}: {err}",
            work_dir.display()
        )
    })?;
    let skill_copy = work_dir.join("skill");
    fs::create_dir_all(&skill_copy).map_err(|err| {
        format!(
            "failed to create skill verification copy {}: {err}",
            skill_copy.display()
        )
    })?;
    copy_tree_checked(skill_dir, &skill_copy, skill_dir, &mut 0)?;
    Ok(IsolatedCopy {
        work_dir,
        skill_dir: skill_copy,
    })
}

fn copy_tree_checked(
    source_root: &Path,
    target_root: &Path,
    current: &Path,
    total: &mut u64,
) -> Result<(), String> {
    reject_existing_symlink(current, "skill package entry")?;
    let canonical_current = canonicalize_existing(current, "skill package entry")?;
    ensure_child_path(source_root, &canonical_current, "skill package entry")?;
    for entry in fs::read_dir(&canonical_current).map_err(|err| {
        format!(
            "failed to read skill package entry {}: {err}",
            canonical_current.display()
        )
    })? {
        let entry = entry.map_err(|err| format!("failed to read skill package entry: {err}"))?;
        let source_path = entry.path();
        reject_existing_symlink(&source_path, "skill package entry")?;
        let metadata = entry
            .metadata()
            .map_err(|err| format!("failed to inspect {}: {err}", source_path.display()))?;
        let relative = source_path
            .strip_prefix(source_root)
            .map_err(|err| format!("failed to relativize {}: {err}", source_path.display()))?;
        let target_path = target_root.join(relative);
        ensure_child_path(target_root, &target_path, "verification copy")?;
        if metadata.is_dir() {
            fs::create_dir_all(&target_path).map_err(|err| {
                format!(
                    "failed to create verification copy directory {}: {err}",
                    target_path.display()
                )
            })?;
            copy_tree_checked(source_root, target_root, &source_path, total)?;
        } else if metadata.is_file() {
            let mut source_file = open_regular_file_without_following_symlink(
                &source_path,
                "skill package file",
                MAX_FILE_BYTES,
            )?;
            let source_metadata = source_file
                .metadata()
                .map_err(|err| format!("failed to inspect {}: {err}", source_path.display()))?;
            *total += source_metadata.len();
            if *total > MAX_TOTAL_BYTES {
                return Err("skill package is too large for sandbox verification".to_string());
            }
            let mut target_file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target_path)
                .map_err(|err| {
                    format!(
                        "failed to create verification copy {}: {err}",
                        target_path.display()
                    )
                })?;
            std::io::copy(&mut source_file, &mut target_file).map_err(|err| {
                format!(
                    "failed to copy {} for verification: {err}",
                    source_path.display()
                )
            })?;
        } else {
            return Err(format!(
                "unsupported skill package entry: {}",
                source_path.display()
            ));
        }
    }
    Ok(())
}

struct ProcessOutput {
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
    timed_out: bool,
}

#[cfg(unix)]
fn configure_process_group(command: &mut Command) {
    unsafe {
        command.pre_exec(|| {
            if libc::setpgid(0, 0) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(not(unix))]
fn configure_process_group(_command: &mut Command) {}

#[cfg(unix)]
fn kill_process_tree(child: &mut std::process::Child) {
    let pid = child.id() as i32;
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
}

#[cfg(not(unix))]
fn kill_process_tree(child: &mut std::process::Child) {
    let _ = child.kill();
}

fn run_allowed_command(
    program: &str,
    args: &[String],
    current_dir: &Path,
    temp_home: &Path,
    timeout_ms: u64,
) -> Result<ProcessOutput, String> {
    let (runner, runner_args) = sandboxed_command_required(program, args)?;
    let mut command = Command::new(&runner);
    command
        .args(&runner_args)
        .current_dir(current_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear()
        .env(
            "PATH",
            std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin:/usr/local/bin".to_string()),
        )
        .env("HOME", temp_home)
        .env("TMPDIR", temp_home);
    configure_process_group(&mut command);
    let mut child = command
        .spawn()
        .map_err(|err| format!("failed to start verification command {program}: {err}"))?;

    let start = Instant::now();
    let timeout = Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() >= timeout => {
                timed_out = true;
                kill_process_tree(&mut child);
                break child.wait().map_err(|err| {
                    format!("failed to wait for timed out verification command: {err}")
                })?;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(err) => return Err(format!("failed to wait for verification command: {err}")),
        }
    };

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_end(&mut stdout);
    }
    if let Some(mut pipe) = child.stderr.take() {
        let _ = pipe.read_to_end(&mut stderr);
    }
    Ok(ProcessOutput {
        exit_code: if timed_out { None } else { status.code() },
        stdout: sanitize_output(&stdout),
        stderr: sanitize_output(&stderr),
        timed_out,
    })
}

fn sandboxed_command_required(
    program: &str,
    args: &[String],
) -> Result<(String, Vec<String>), String> {
    #[cfg(target_os = "macos")]
    {
        let sandbox = Path::new("/usr/bin/sandbox-exec");
        let policy = "(version 1)\n(allow default)\n(deny network*)";
        if sandbox.is_file()
            && Command::new(sandbox)
                .arg("-p")
                .arg(policy)
                .arg("/usr/bin/true")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        {
            let mut sandbox_args = vec!["-p".to_string(), policy.to_string(), program.to_string()];
            sandbox_args.extend(args.iter().cloned());
            return Ok((sandbox.to_string_lossy().to_string(), sandbox_args));
        }
        return Err(
            "无法提供网络隔离，未执行脚本验证：macOS sandbox-exec 不可用或 sandbox_apply 被系统拒绝。"
                .to_string(),
        );
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (program, args);
        Err("无法提供网络隔离，未执行脚本验证：当前平台没有可用的 deny-network 沙盒。".to_string())
    }
}

fn open_regular_file_without_following_symlink(
    path: &Path,
    label: &str,
    max_bytes: u64,
) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(path)
        .map_err(|err| format!("failed to safely open {label} {}: {err}", path.display()))?;
    let metadata = file
        .metadata()
        .map_err(|err| format!("failed to inspect {label} {}: {err}", path.display()))?;
    if !metadata.is_file() {
        return Err(format!("{label} 不是普通文件"));
    }
    if metadata.len() > max_bytes {
        return Err(format!("{label} 文件过大"));
    }
    Ok(file)
}

fn detect_network_intent(script_content: &str) -> Option<String> {
    let lowered = script_content.to_ascii_lowercase();
    let patterns = [
        "import socket",
        "from socket",
        "__import__('socket')",
        "__import__(\"socket\")",
        "import urllib",
        "from urllib",
        "import http.client",
        "from http.client",
        "import requests",
        "from requests",
        "import aiohttp",
        "from aiohttp",
        "import websockets",
        "from websockets",
        "net.createconnection",
        "net.connect",
        "http.request",
        "https.request",
        "fetch(",
        "xmlhttprequest",
        "ws://",
        "wss://",
        "http://",
        "https://",
    ];
    patterns
        .iter()
        .find(|pattern| lowered.contains(**pattern))
        .map(|pattern| {
            format!("verification command is not allowed to use network APIs ({pattern})")
        })
}

fn write_verification_artifacts(
    json_path: &Path,
    markdown_path: &Path,
    result: &VerificationResult,
) -> Result<(), String> {
    reject_existing_symlink(json_path, "verification artifact")?;
    reject_existing_symlink(markdown_path, "verification report")?;
    let json = serde_json::to_vec_pretty(result)
        .map_err(|err| format!("failed to serialize verification result: {err}"))?;
    write_file_without_following_symlink(json_path, &json)?;
    let exit_code = result
        .execution_result
        .exit_code
        .map_or("not_run".to_string(), |code| code.to_string());
    let markdown = format!(
        "# Verification Report\n\n- Status: {}\n- Mode: {}\n- Execution: {}\n- Command: {}\n- Exit Code: {}\n- Timed Out: {}\n\n## Message\n{}\n\n## Failure\n{}\n\n## Stdout\n```text\n{}\n```\n\n## Stderr\n```text\n{}\n```\n\n## Checked Outputs\n{}\n\n## Suggestions\n{}\n",
        result.status,
        result.mode,
        result.execution_result.status,
        result.execution_result.command.as_deref().unwrap_or("fixture-only"),
        exit_code,
        result.execution_result.timed_out,
        result.message,
        result.error_message.as_deref().unwrap_or("none"),
        result.execution_result.stdout,
        result.execution_result.stderr,
        result.checked_outputs.join("\n"),
        result.suggestions.join("\n")
    );
    write_file_without_following_symlink(markdown_path, markdown.as_bytes())?;
    Ok(())
}

fn read_small_text_file(path: &Path, label: &str) -> Result<String, String> {
    let file = open_regular_file_without_following_symlink(path, label, MAX_FILE_BYTES).map_err(
        |err| {
            if err.contains("No such file") {
                format!("缺少 {label}")
            } else {
                err
            }
        },
    )?;
    let mut content = String::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_string(&mut content)
        .map_err(|err| format!("无法读取 {label}: {err}"))?;
    if content.len() as u64 > MAX_FILE_BYTES {
        return Err(format!("{label} 文件过大"));
    }
    Ok(content)
}

fn parse_frontmatter(content: &str) -> Vec<(String, String)> {
    if !content.starts_with("---\n") {
        return Vec::new();
    }
    let Some(end) = content[4..].find("\n---") else {
        return Vec::new();
    };
    content[4..4 + end]
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            Some((key.trim().to_string(), value.trim().to_string()))
        })
        .collect()
}

fn resolve_managed_skill_dir(session_dir: &Path, package_name: &str) -> Result<PathBuf, String> {
    for base in ["generated", "skill-package"] {
        let candidate = session_dir.join(base).join(package_name);
        reject_existing_symlink(&candidate, "managed skill package directory")?;
        if candidate.is_dir() {
            let canonical = canonicalize_existing(&candidate, "managed skill package directory")?;
            ensure_child_path(session_dir, &canonical, "managed skill package directory")?;
            return Ok(canonical);
        }
    }
    Err(format!(
        "managed skill package directory not found for package {package_name:?}"
    ))
}

fn sanitize_output(bytes: &[u8]) -> String {
    let mut text = String::from_utf8_lossy(bytes).to_string();
    text = redact_secret_values(&text);
    truncate_utf8(&text, OUTPUT_LIMIT)
}

fn redact_secret_values(input: &str) -> String {
    input
        .lines()
        .map(redact_secret_line)
        .collect::<Vec<_>>()
        .join("\n")
}

fn redact_secret_line(line: &str) -> String {
    let mut redacted = line.to_string();
    redacted = redact_bearer_tokens(&redacted);
    for key in [
        "api_key",
        "apikey",
        "x-api-key",
        "token",
        "secret",
        "password",
        "_authtoken",
        "authtoken",
        "npm_token",
    ] {
        redacted = redact_key_values(&redacted, key);
    }
    redacted
}

fn redact_bearer_tokens(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let Some(index) = lower.find("bearer ") else {
        return line.to_string();
    };
    let value_start = index + "bearer ".len();
    let value_end = find_secret_value_end(line, value_start);
    let mut output = String::new();
    output.push_str(&line[..value_start]);
    output.push_str("[REDACTED]");
    output.push_str(&line[value_end..]);
    output
}

fn redact_key_values(line: &str, key: &str) -> String {
    let mut output = line.to_string();
    let mut search_start = 0;
    loop {
        let lower = output.to_ascii_lowercase();
        let Some(relative_index) = lower[search_start..].find(key) else {
            break;
        };
        let key_start = search_start + relative_index;
        let mut cursor = key_start + key.len();
        while output
            .as_bytes()
            .get(cursor)
            .is_some_and(|byte| byte.is_ascii_whitespace())
        {
            cursor += 1;
        }
        let Some(separator) = output.as_bytes().get(cursor).copied() else {
            break;
        };
        if separator != b'=' && separator != b':' {
            search_start = cursor;
            continue;
        }
        cursor += 1;
        while output
            .as_bytes()
            .get(cursor)
            .is_some_and(|byte| byte.is_ascii_whitespace())
        {
            cursor += 1;
        }
        let value_start = cursor;
        let value_end = find_secret_value_end(&output, value_start);
        if value_start == value_end {
            search_start = value_end;
            continue;
        }
        output.replace_range(value_start..value_end, "[REDACTED]");
        search_start = value_start + "[REDACTED]".len();
    }
    output
}

fn find_secret_value_end(value: &str, start: usize) -> usize {
    value[start..]
        .char_indices()
        .find_map(|(index, ch)| {
            if ch.is_whitespace() || matches!(ch, ',' | ';') {
                Some(start + index)
            } else {
                None
            }
        })
        .unwrap_or(value.len())
}

fn truncate_utf8(value: &str, max_len: usize) -> String {
    if value.len() <= max_len {
        return value.to_string();
    }
    let mut end = max_len;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…[truncated]", &value[..end])
}

fn validate_safe_name(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        return Err(format!("unsafe {label}: {value:?}"));
    }
    Ok(())
}

fn ensure_child_path(root: &Path, target: &Path, label: &str) -> Result<(), String> {
    if !target.starts_with(root) {
        return Err(format!("unsafe {label}: {}", target.display()));
    }
    Ok(())
}

fn canonicalize_existing(path: &Path, label: &str) -> Result<PathBuf, String> {
    path.canonicalize()
        .map_err(|err| format!("failed to canonicalize {label} {}: {err}", path.display()))
}

fn reject_existing_symlink(path: &Path, label: &str) -> Result<(), String> {
    if let Ok(metadata) = fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(format!("unsafe {label}: {} is a symlink", path.display()));
        }
    }
    Ok(())
}

fn write_file_without_following_symlink(path: &Path, content: &[u8]) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)
            .map_err(|err| format!("failed to write {}: {err}", path.display()))?;
        file.write_all(content)
            .map_err(|err| format!("failed to write {}: {err}", path.display()))?;
    }
    #[cfg(not(unix))]
    {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)
            .map_err(|err| format!("failed to write {}: {err}", path.display()))?;
        file.write_all(content)
            .map_err(|err| format!("failed to write {}: {err}", path.display()))?;
    }
    Ok(())
}

fn unix_ms_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    let counter = UNIQUE_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("unix-ms-{millis}-{counter}")
}
