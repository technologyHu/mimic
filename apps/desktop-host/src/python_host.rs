use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[derive(Debug, Clone)]
pub struct PythonCoreProcessConfig {
    pub executable: PathBuf,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PythonCoreCommand {
    pub subcommand: String,
    pub session_dir: PathBuf,
    pub config_path: Option<PathBuf>,
    pub output_dir: Option<PathBuf>,
    pub report_path: PathBuf,
    pub timeout_seconds: u64,
    #[serde(default)]
    pub allowed_roots: Vec<PathBuf>,
}

pub fn default_python_core_config() -> PythonCoreProcessConfig {
    PythonCoreProcessConfig {
        executable: PathBuf::from("python3"),
        args: vec!["-m".to_string(), "mimic_core".to_string()],
    }
}

pub fn command_with_subcommand(config: &PythonCoreProcessConfig, subcommand: &str) -> Command {
    let mut command = Command::new(&config.executable);
    command.args(&config.args).arg(subcommand);
    if let Some(python_path) = local_python_path_env() {
        command.env("PYTHONPATH", python_path);
    }
    command
}

pub fn run_command_with_timeout(
    command: &mut Command,
    timeout: Duration,
) -> Result<Output, std::io::Error> {
    configure_process_group(command);
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let started = Instant::now();
    loop {
        if child.try_wait()?.is_some() {
            return child.wait_with_output();
        }
        if started.elapsed() >= timeout {
            kill_process_tree(&mut child);
            return child.wait_with_output();
        }
        thread::sleep(Duration::from_millis(100));
    }
}

pub fn run_command_with_timeout_and_stdout_lines<F>(
    command: &mut Command,
    timeout: Duration,
    mut on_stdout_line: F,
) -> Result<Output, std::io::Error>
where
    F: FnMut(&str),
{
    configure_process_group(command);
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (sender, receiver) = mpsc::channel::<ProcessChunk>();
    let stdout_handle =
        stdout.map(|pipe| spawn_pipe_reader(pipe, ProcessStream::Stdout, sender.clone()));
    let stderr_handle = stderr.map(|pipe| spawn_pipe_reader(pipe, ProcessStream::Stderr, sender));

    let started = Instant::now();
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let status = loop {
        drain_process_chunks(
            &receiver,
            &mut on_stdout_line,
            Some(&mut stdout),
            Some(&mut stderr),
        );
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() >= timeout {
            kill_process_tree(&mut child);
            break child.wait()?;
        }
        thread::sleep(Duration::from_millis(100));
    };

    if let Some(handle) = stdout_handle {
        let _ = handle.join();
    }
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }

    drain_process_chunks(
        &receiver,
        &mut on_stdout_line,
        Some(&mut stdout),
        Some(&mut stderr),
    );

    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

#[derive(Clone, Copy)]
enum ProcessStream {
    Stdout,
    Stderr,
}

struct ProcessChunk {
    stream: ProcessStream,
    bytes: Vec<u8>,
}

fn spawn_pipe_reader<R: Read + Send + 'static>(
    pipe: R,
    stream: ProcessStream,
    sender: mpsc::Sender<ProcessChunk>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(pipe);
        loop {
            let mut bytes = Vec::new();
            match reader.read_until(b'\n', &mut bytes) {
                Ok(0) => break,
                Ok(_) => {
                    if sender.send(ProcessChunk { stream, bytes }).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    })
}

fn drain_process_chunks<F>(
    receiver: &mpsc::Receiver<ProcessChunk>,
    on_stdout_line: &mut F,
    mut stdout: Option<&mut Vec<u8>>,
    mut stderr: Option<&mut Vec<u8>>,
) where
    F: FnMut(&str),
{
    while let Ok(chunk) = receiver.try_recv() {
        match chunk.stream {
            ProcessStream::Stdout => {
                if let Ok(line) = std::str::from_utf8(&chunk.bytes) {
                    on_stdout_line(line.trim_end_matches(['\r', '\n']));
                }
                if let Some(buffer) = stdout.as_deref_mut() {
                    buffer.extend_from_slice(&chunk.bytes);
                }
            }
            ProcessStream::Stderr => {
                if let Some(buffer) = stderr.as_deref_mut() {
                    buffer.extend_from_slice(&chunk.bytes);
                }
            }
        }
    }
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

pub fn summarize_stdio(value: &str) -> String {
    let normalized = value.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = normalized.trim();
    let redacted = redact_sensitive(trimmed);
    if redacted.len() <= 4000 {
        return redacted;
    }
    let truncated: String = redacted.chars().take(4000).collect();
    format!("{truncated}...[truncated]")
}

pub fn redact_sensitive(value: &str) -> String {
    let mut redacted = value.to_string();
    for prefix in ["api_key=", "apiKey=", "password=", "token "] {
        redacted = redact_after_prefix(&redacted, prefix);
    }
    redacted = redact_token_like(&redacted, "sk-");
    redacted = redact_token_like(&redacted, "ghp_");
    redacted
}

pub fn format_python_start_error(executable: &PathBuf, err: std::io::Error) -> String {
    format!(
        "无法启动 Python core 能力包 {}: {err}. 请确认已安装 Python 3，并在项目环境中安装 mimic_core 依赖后重试。",
        executable.display()
    )
}

fn local_python_path_env() -> Option<OsString> {
    let local_python = local_python_path()?;
    let mut paths = vec![local_python];
    if let Some(existing) = std::env::var_os("PYTHONPATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(paths).ok()
}

fn local_python_path() -> Option<PathBuf> {
    find_local_python_path(local_python_candidates())
}

fn find_local_python_path(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates
        .into_iter()
        .find(|path| path.join("mimic_core").is_dir())
}

fn local_python_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(current_dir) = std::env::current_dir() {
        candidates.push(current_dir.join("python"));
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("python"));
    if let Some(parent) = manifest_dir.parent() {
        candidates.push(parent.join("python"));
        if let Some(grandparent) = parent.parent() {
            candidates.push(grandparent.join("python"));
        }
    }

    let mut unique = Vec::new();
    for candidate in candidates {
        if !unique.iter().any(|existing| existing == &candidate) {
            unique.push(candidate);
        }
    }
    unique
}

fn redact_after_prefix(value: &str, prefix: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(index) = rest.find(prefix) {
        output.push_str(&rest[..index + prefix.len()]);
        output.push_str("[REDACTED]");
        let after = &rest[index + prefix.len()..];
        let end = after.find(char::is_whitespace).unwrap_or(after.len());
        rest = &after[end..];
    }
    output.push_str(rest);
    output
}

fn redact_token_like(value: &str, prefix: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(index) = rest.find(prefix) {
        output.push_str(&rest[..index]);
        let after_prefix = &rest[index + prefix.len()..];
        let token_len = after_prefix
            .chars()
            .take_while(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
            .map(char::len_utf8)
            .sum::<usize>();
        if token_len >= 8 {
            output.push_str("[REDACTED]");
            rest = &after_prefix[token_len..];
        } else {
            output.push_str(prefix);
            rest = after_prefix;
        }
    }
    output.push_str(rest);
    output
}

#[cfg(test)]
mod tests {
    use super::{find_local_python_path, local_python_path, run_command_with_timeout};
    use std::fs;
    use std::process::Command;
    use std::time::Duration;
    use tempfile::tempdir;

    #[cfg(unix)]
    #[test]
    fn timeout_kills_descendant_processes() {
        let temp = tempdir().unwrap();
        let marker = temp.path().join("descendant-survived");
        let script = temp.path().join("spawn-descendant.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\n(sleep 1; printf survived > '{}') &\nsleep 20\n",
                marker.display()
            ),
        )
        .unwrap();
        let mut permissions = fs::metadata(&script).unwrap().permissions();
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode(0o700);
        fs::set_permissions(&script, permissions).unwrap();

        let mut command = Command::new(&script);
        let _ = run_command_with_timeout(&mut command, Duration::from_millis(100)).unwrap();
        std::thread::sleep(Duration::from_millis(1_500));

        assert!(
            !marker.exists(),
            "timed-out Python host command left a descendant process running"
        );
    }

    #[test]
    fn local_python_path_falls_back_after_missing_candidate() {
        let temp = tempdir().unwrap();
        let missing = temp.path().join("missing-python");
        let local_python = temp.path().join("repo").join("python");
        fs::create_dir_all(local_python.join("mimic_core")).unwrap();

        assert_eq!(
            find_local_python_path(vec![missing, local_python.clone()]),
            Some(local_python)
        );
    }

    #[test]
    fn local_python_path_finds_workspace_python_package() {
        let path = local_python_path().expect("workspace python/mimic_core should be discoverable");
        assert!(
            path.join("mimic_core").is_dir(),
            "resolved Python path should contain mimic_core: {}",
            path.display()
        );
    }
}
