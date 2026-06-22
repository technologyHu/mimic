use flate2::read::GzDecoder;
use mimic_lib::agent_orchestrator::{
    analyze_video_with_config, generate_skill_with_config, plan_capabilities_with_config,
    register_model_secret, AgentRuntimeConfig, AnalyzeVideoRequest, GenerateSkillProcessConfig,
    GenerateSkillRequest, PlanCapabilitiesRequest, PythonCoreProcessConfig,
};
use mimic_lib::capability_discovery::{
    discover_capabilities_from_roots, discover_cli_resources_from_path, scan_project_sdk_resources,
    scan_skill_roots, CapabilityDiscoveryOptions, CommandRunner, CommandVersionResult,
};
use mimic_lib::commands::{
    install_skill_from_managed_session, load_agent_runtime_config_from_path,
    load_model_config_file_from_path, read_model_media_artifact_from_root,
    read_model_video_artifact_from_root, redact_agent_model_config_for_artifact,
    runtime_config_for_generation_input, write_imported_video_session_json,
    GenerateSkillCommandInput,
};
use mimic_lib::commands::{
    snapshot_context_collectors_in_session_dir, ContextCollectorCommandInput,
};
use mimic_lib::macos::accessibility::check_permissions;
use mimic_lib::macos::screen_capture::{
    fallback_display_targets, list_capture_targets, start_recording_session_with_runner,
    stop_recording_session_with_timeout, CaptureTarget, RecordingProcess, RecordingProcessRunner,
    StartRecordingInput,
};
use mimic_lib::skill_package::{
    create_session_dir, delete_session_artifacts, export_skill_package,
    import_video_to_managed_session, import_video_to_session, install_skill_package,
    list_managed_sessions, list_managed_sessions_page, list_managed_sessions_with_limit,
    load_managed_session_artifacts, managed_export_archive_path, managed_skill_dir_from_session,
    save_session_verification_result, write_skill_package, InstallTarget, SkillFile, SkillPackage,
};
use mimic_lib::skill_verifier::{verify_skill_package_from_session, VerifySkillInput};
use mimic_lib::tool_installation::{
    execute_tool_installation_from_root, execute_tool_installation_from_root_with_path_env,
    preview_tool_installation_plan, resolve_tool_program_path, CommandOutput,
    CommandRunner as ToolCommandRunner, ToolCommandPlan, ToolInstallKind, ToolInstallationPlan,
};
use mimic_lib::video_processing::{
    preprocess_video_in_session_dir_with_adapter, ContextTraceInput, OcrAdapterStatus, OcrItem,
    PreprocessVideoInput, VideoProcessingAdapter, VideoToolStatus,
};
use std::fs;
use std::path::Path;
use std::process::{Command as ProcessCommand, ExitStatus};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tar::Archive;
use tempfile::tempdir;

#[cfg(unix)]
use std::os::unix::fs::symlink;
#[cfg(unix)]
use std::os::unix::process::ExitStatusExt;

fn package(name: &str, files: Vec<(&str, &str)>) -> SkillPackage {
    SkillPackage {
        name: name.to_string(),
        files: files
            .into_iter()
            .map(|(path, content)| SkillFile {
                path: path.to_string(),
                content: content.to_string(),
            })
            .collect(),
        id: None,
        created_at: None,
        metadata: None,
    }
}

fn create_verifiable_generated_skill(
    sessions_root: &Path,
    session_id: &str,
    skill_name: &str,
    script: &str,
    include_script: bool,
) {
    let skill_dir = sessions_root
        .join(session_id)
        .join("generated")
        .join(skill_name);
    fs::create_dir_all(skill_dir.join("references")).unwrap();
    fs::write(
        skill_dir.join("SKILL.md"),
        format!("---\nname: {skill_name}\ndescription: Demo skill.\n---\n# Demo\n"),
    )
    .unwrap();
    fs::write(skill_dir.join("references/task-model.json"), "{}").unwrap();
    fs::write(skill_dir.join("references/capability-plan.json"), "{}").unwrap();
    if include_script {
        fs::create_dir_all(skill_dir.join("scripts")).unwrap();
        fs::write(skill_dir.join("scripts/run.py"), script).unwrap();
    }
    fs::write(
        sessions_root
            .join(session_id)
            .join("generated/generation-report.json"),
        r#"{"status":"succeeded","files":["SKILL.md"]}"#,
    )
    .unwrap();
}

fn network_sandbox_available_for_tests() -> bool {
    #[cfg(target_os = "macos")]
    {
        ProcessCommand::new("/usr/bin/sandbox-exec")
            .arg("-p")
            .arg("(version 1)\n(allow default)\n(deny network*)")
            .arg("/usr/bin/true")
            .status()
            .is_ok_and(|status| status.success())
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

fn assert_network_sandbox_unavailable_failure(
    result: &mimic_lib::skill_verifier::VerificationResult,
) {
    assert_eq!(result.status, "failed");
    assert_eq!(result.execution_result.status, "failed");
    assert!(result
        .error_message
        .as_deref()
        .unwrap_or_default()
        .contains("无法提供网络隔离"));
    assert!(result.message.contains("无法提供网络隔离"));
    assert!(result
        .suggestions
        .iter()
        .any(|suggestion| suggestion.contains("fixture-only")));
    assert!(result
        .execution_result
        .logs
        .iter()
        .any(|log| log.contains("未执行脚本验证")));
}

struct MockToolCommandRunner {
    result: Result<CommandOutput, String>,
}

impl ToolCommandRunner for MockToolCommandRunner {
    fn run(&self, _command: &ToolCommandPlan, _timeout_ms: u64) -> Result<CommandOutput, String> {
        self.result.clone()
    }
}

struct TimeoutRecordingToolCommandRunner {
    timeout_ms: Arc<Mutex<Option<u64>>>,
}

impl ToolCommandRunner for TimeoutRecordingToolCommandRunner {
    fn run(&self, _command: &ToolCommandPlan, timeout_ms: u64) -> Result<CommandOutput, String> {
        *self.timeout_ms.lock().unwrap() = Some(timeout_ms);
        Ok(CommandOutput {
            exit_code: Some(0),
            stdout: "ok".to_string(),
            stderr: "".to_string(),
            timed_out: false,
        })
    }
}

fn tool_plan(kind: ToolInstallKind) -> ToolInstallationPlan {
    ToolInstallationPlan {
        id: "plan-demo".to_string(),
        session_id: "session-1".to_string(),
        name: "demo-tool".to_string(),
        kind,
        source: "npm:demo-tool".to_string(),
        version: "1.2.3".to_string(),
        checksum: Some("sha256:abc123".to_string()),
        checksum_description: "registry integrity metadata".to_string(),
        command: Some(ToolCommandPlan {
            program: "npm".to_string(),
            args: vec![
                "install".to_string(),
                "--global".to_string(),
                "demo-tool@1.2.3".to_string(),
            ],
        }),
        write_locations: vec!["global npm prefix".to_string()],
        uninstall: "npm uninstall --global demo-tool".to_string(),
        risks: vec!["Installs executable code from npm.".to_string()],
        rollback: vec!["Run npm uninstall --global demo-tool.".to_string()],
        adapter: None,
    }
}

fn test_path_with_program(root: &Path, program: &str) -> String {
    let bin_dir = root.join("bin");
    fs::create_dir_all(&bin_dir).unwrap();
    fs::write(bin_dir.join(program), b"#!/bin/sh\n").unwrap();
    bin_dir.to_string_lossy().to_string()
}

struct MockRecordingProcessRunner {
    write_video_on_stop: bool,
    exit_immediately: bool,
    request_stop_error: bool,
    stop_exit_code: i32,
    remove_session_dir_after_spawn: bool,
    state: Option<Arc<Mutex<MockProcessState>>>,
}

struct BlockingRecordingProcessRunner {
    entered_spawn: mpsc::Sender<()>,
    release_spawn: Arc<Mutex<mpsc::Receiver<()>>>,
}

impl RecordingProcessRunner for BlockingRecordingProcessRunner {
    fn spawn(
        &self,
        _target: Option<&CaptureTarget>,
        output_path: &Path,
    ) -> Result<Box<dyn RecordingProcess + Send>, String> {
        self.entered_spawn.send(()).unwrap();
        self.release_spawn.lock().unwrap().recv().unwrap();
        Ok(Box::new(MockRecordingProcess {
            output_path: output_path.to_path_buf(),
            write_video_on_stop: true,
            exit_immediately: false,
            request_stop_error: false,
            stop_exit_code: 0,
            stopped: false,
            state: Arc::new(Mutex::new(MockProcessState::default())),
        }))
    }
}

impl RecordingProcessRunner for MockRecordingProcessRunner {
    fn spawn(
        &self,
        _target: Option<&CaptureTarget>,
        output_path: &Path,
    ) -> Result<Box<dyn RecordingProcess + Send>, String> {
        if self.remove_session_dir_after_spawn {
            if let Some(parent) = output_path.parent() {
                fs::remove_dir_all(parent).unwrap();
            }
        }
        Ok(Box::new(MockRecordingProcess {
            output_path: output_path.to_path_buf(),
            write_video_on_stop: self.write_video_on_stop,
            exit_immediately: self.exit_immediately,
            request_stop_error: self.request_stop_error,
            stop_exit_code: self.stop_exit_code,
            stopped: false,
            state: self.state.clone().unwrap_or_default(),
        }))
    }
}

#[derive(Default)]
struct MockProcessState {
    request_stop_calls: usize,
    kill_calls: usize,
    wait_calls: usize,
}

struct MockRecordingProcess {
    output_path: std::path::PathBuf,
    write_video_on_stop: bool,
    exit_immediately: bool,
    request_stop_error: bool,
    stop_exit_code: i32,
    stopped: bool,
    state: Arc<Mutex<MockProcessState>>,
}

struct MockVideoProcessingAdapter {
    ffmpeg_status: VideoToolStatus,
    ocr_status: OcrAdapterStatus,
    ocr_items: Vec<OcrItem>,
    extract_keyframes_calls: Option<Arc<Mutex<usize>>>,
    extract_keyframes_error: Option<String>,
}

impl VideoProcessingAdapter for MockVideoProcessingAdapter {
    fn ffmpeg_status(&self) -> VideoToolStatus {
        self.ffmpeg_status.clone()
    }

    fn extract_keyframes(
        &self,
        _video_path: &Path,
        keyframes_dir: &Path,
        _frame_sample_rate: f64,
        _max_video_seconds: u64,
    ) -> Result<Vec<mimic_lib::video_processing::KeyframeArtifact>, String> {
        if let Some(calls) = &self.extract_keyframes_calls {
            *calls.lock().unwrap() += 1;
        }
        if let Some(error) = &self.extract_keyframes_error {
            return Err(error.clone());
        }
        fs::create_dir_all(keyframes_dir).unwrap();
        let frame_path = keyframes_dir.join("frame-000001.png");
        fs::write(&frame_path, b"png").unwrap();
        Ok(vec![mimic_lib::video_processing::KeyframeArtifact {
            id: "kf-000001".to_string(),
            timestamp_ms: 0,
            path: frame_path.to_string_lossy().to_string(),
            summary: "关键帧 00:00".to_string(),
        }])
    }

    fn ocr_status(&self) -> OcrAdapterStatus {
        self.ocr_status.clone()
    }

    fn extract_ocr(
        &self,
        _keyframes: &[mimic_lib::video_processing::KeyframeArtifact],
    ) -> Result<Vec<OcrItem>, String> {
        Ok(self.ocr_items.clone())
    }
}

impl RecordingProcess for MockRecordingProcess {
    fn id(&self) -> u32 {
        4242
    }

    fn try_wait(&mut self) -> Result<Option<ExitStatus>, String> {
        if self.exit_immediately {
            Ok(Some(success_status()))
        } else if self.stopped {
            Ok(Some(exit_code_status(self.stop_exit_code)))
        } else {
            Ok(None)
        }
    }

    fn request_stop(&mut self) -> Result<(), String> {
        self.state.lock().unwrap().request_stop_calls += 1;
        if self.request_stop_error {
            return Err("SIGINT mock failure".to_string());
        }
        self.stopped = true;
        if self.write_video_on_stop {
            let _ = fs::write(&self.output_path, b"real video bytes");
        }
        Ok(())
    }

    fn kill(&mut self) -> Result<(), String> {
        self.state.lock().unwrap().kill_calls += 1;
        self.stopped = true;
        if self.write_video_on_stop {
            let _ = fs::write(&self.output_path, b"real video bytes");
        }
        Ok(())
    }

    fn wait(&mut self) -> Result<ExitStatus, String> {
        self.state.lock().unwrap().wait_calls += 1;
        Ok(success_status())
    }
}

#[cfg(unix)]
fn success_status() -> ExitStatus {
    ExitStatus::from_raw(0)
}

#[cfg(unix)]
fn exit_code_status(code: i32) -> ExitStatus {
    ExitStatus::from_raw(code << 8)
}

#[test]
fn write_skill_package_writes_skill_and_nested_references() {
    let temp = tempdir().unwrap();
    let root = write_skill_package(
        temp.path(),
        &package(
            "demo-skill",
            vec![
                ("SKILL.md", "# Demo\n"),
                ("references/context.md", "Context\n"),
            ],
        ),
    )
    .unwrap();

    assert_eq!(root, temp.path().join("demo-skill").canonicalize().unwrap());
    assert_eq!(
        fs::read_to_string(root.join("SKILL.md")).unwrap(),
        "# Demo\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("references/context.md")).unwrap(),
        "Context\n"
    );
}

#[test]
fn write_skill_package_rejects_path_escape_and_unsafe_package_name() {
    let temp = tempdir().unwrap();

    let bad_names = [
        "",
        ".",
        "..",
        "../escape",
        "bad/name",
        "bad\\name",
        "BadName",
        "bad_name",
        "bad.name",
    ];
    for name in bad_names {
        let err =
            write_skill_package(temp.path(), &package(name, vec![("SKILL.md", "")])).unwrap_err();
        assert!(
            err.contains("package name"),
            "unexpected error for {name:?}: {err}"
        );
    }

    let bad_paths = [
        "",
        "/tmp/escape.md",
        "../escape.md",
        "refs/../escape.md",
        "refs\\bad.md",
        "refs//bad.md",
    ];
    for path in bad_paths {
        let err =
            write_skill_package(temp.path(), &package("safe-name", vec![(path, "")])).unwrap_err();
        assert!(
            err.contains("file path"),
            "unexpected error for {path:?}: {err}"
        );
    }

    assert!(!temp.path().join("escape.md").exists());
}

#[test]
fn tool_installation_preview_rejects_unsafe_command_and_args() {
    let mut plan = tool_plan(ToolInstallKind::Npm);
    plan.command = Some(ToolCommandPlan {
        program: "sh".to_string(),
        args: vec!["-c".to_string(), "npm install demo-tool".to_string()],
    });

    let err = preview_tool_installation_plan(&plan).unwrap_err();
    assert!(err.contains("not allowed"), "unexpected error: {err}");

    let mut unsafe_arg_plan = tool_plan(ToolInstallKind::Npm);
    unsafe_arg_plan
        .command
        .as_mut()
        .unwrap()
        .args
        .push("bad;arg".to_string());
    let err = preview_tool_installation_plan(&unsafe_arg_plan).unwrap_err();
    assert!(
        err.contains("unsafe command argument"),
        "unexpected error: {err}"
    );
}

#[test]
fn tool_installation_execute_requires_confirmation_and_supports_dry_run() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let plan = tool_plan(ToolInstallKind::Npm);
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: Some(0),
            stdout: "installed".to_string(),
            stderr: "".to_string(),
            timed_out: false,
        }),
    };

    let err = execute_tool_installation_from_root(
        &sessions_root,
        plan.clone(),
        false,
        false,
        1_000,
        &runner,
    )
    .unwrap_err();
    assert!(
        err.contains("requires explicit user confirmation"),
        "unexpected error: {err}"
    );

    let record =
        execute_tool_installation_from_root(&sessions_root, plan, false, true, 1_000, &runner)
            .unwrap();
    assert_eq!(record.status, "preview");
    assert_eq!(record.exit_code, None);
    assert!(record.stdout.contains("dry-run"));
    assert_eq!(record.installed_path, "global npm prefix");
}

#[test]
fn tool_installation_records_timeout_and_truncates_output() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let plan = tool_plan(ToolInstallKind::Npm);
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: None,
            stdout: format!("token-SECRET {}", "x".repeat(20_000)),
            stderr: "y".repeat(20_000),
            timed_out: true,
        }),
    };

    let path_env = test_path_with_program(temp.path(), "npm");
    let record = execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        plan,
        true,
        false,
        10,
        &path_env,
        &runner,
    )
    .unwrap();
    assert_eq!(record.status, "failed");
    assert_eq!(record.failure_reason.as_deref(), Some("command timed out"));
    assert!(record.stdout.len() < 5_000);
    assert!(record.stderr.len() < 5_000);
    assert!(record.stdout.contains("[REDACTED]"));
    assert!(record
        .record_path
        .contains("tool-installation-records/tool-installation-plan-demo-"));
}

#[test]
fn tool_installation_record_includes_install_path_and_does_not_overwrite_history() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let plan = tool_plan(ToolInstallKind::Npm);
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: Some(0),
            stdout: "installed".to_string(),
            stderr: "".to_string(),
            timed_out: false,
        }),
    };

    let path_env = test_path_with_program(temp.path(), "npm");
    let first = execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        plan.clone(),
        true,
        false,
        1_000,
        &path_env,
        &runner,
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(1));
    let second = execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        plan,
        true,
        false,
        1_000,
        &path_env,
        &runner,
    )
    .unwrap();

    assert_eq!(first.installed_path, "global npm prefix");
    assert_eq!(second.installed_path, "global npm prefix");
    assert_ne!(first.record_path, second.record_path);
    assert!(Path::new(&first.record_path).exists());
    assert!(Path::new(&second.record_path).exists());
}

#[test]
fn tool_installation_resolves_canonical_binary_and_rejects_symlink_or_absolute_program() {
    let temp = tempdir().unwrap();
    let bin_dir = temp.path().join("bin");
    fs::create_dir_all(&bin_dir).unwrap();
    let npm_path = bin_dir.join("npm");
    fs::write(&npm_path, b"#!/bin/sh\n").unwrap();

    let resolved = resolve_tool_program_path("npm", &bin_dir.to_string_lossy()).unwrap();
    assert_eq!(resolved, npm_path.canonicalize().unwrap());

    let err = resolve_tool_program_path("/tmp/npm", &bin_dir.to_string_lossy()).unwrap_err();
    assert!(err.contains("absolute"), "unexpected error: {err}");

    #[cfg(unix)]
    {
        let symlink_dir = temp.path().join("symlink-bin");
        fs::create_dir_all(&symlink_dir).unwrap();
        symlink(&npm_path, symlink_dir.join("npm")).unwrap();
        let err = resolve_tool_program_path("npm", &symlink_dir.to_string_lossy()).unwrap_err();
        assert!(err.contains("symlink"), "unexpected error: {err}");
    }
}

#[test]
fn tool_installation_passes_canonical_program_to_runner_not_path_name() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let bin_dir = temp.path().join("bin");
    fs::create_dir_all(&bin_dir).unwrap();
    let npm_path = bin_dir.join("npm");
    fs::write(&npm_path, b"#!/bin/sh\n").unwrap();
    let seen_program = Arc::new(Mutex::new(String::new()));
    struct RecordingRunner {
        seen_program: Arc<Mutex<String>>,
    }
    impl ToolCommandRunner for RecordingRunner {
        fn run(
            &self,
            command: &ToolCommandPlan,
            _timeout_ms: u64,
        ) -> Result<CommandOutput, String> {
            *self.seen_program.lock().unwrap() = command.program.clone();
            Ok(CommandOutput {
                exit_code: Some(0),
                stdout: "ok".to_string(),
                stderr: "".to_string(),
                timed_out: false,
            })
        }
    }

    execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        tool_plan(ToolInstallKind::Npm),
        true,
        false,
        1_000,
        &bin_dir.to_string_lossy(),
        &RecordingRunner {
            seen_program: seen_program.clone(),
        },
    )
    .unwrap();

    assert_eq!(
        *seen_program.lock().unwrap(),
        npm_path.canonicalize().unwrap().to_string_lossy()
    );
}

#[test]
fn tool_installation_missing_program_returns_failed_record_with_recovery_details() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let empty_path_dir = temp.path().join("empty-bin");
    fs::create_dir_all(&empty_path_dir).unwrap();
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: Some(0),
            stdout: "should not run".to_string(),
            stderr: "".to_string(),
            timed_out: false,
        }),
    };

    let record = execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        tool_plan(ToolInstallKind::Npm),
        true,
        false,
        1_000,
        &empty_path_dir.to_string_lossy(),
        &runner,
    )
    .unwrap();

    assert_eq!(record.status, "failed");
    assert_eq!(record.installed_path, "global npm prefix");
    assert!(record
        .failure_reason
        .as_deref()
        .unwrap_or_default()
        .contains("installer program npm was not found on PATH"));
    assert!(record
        .stderr
        .contains("installer program npm was not found on PATH"));
    assert!(record
        .rollback
        .iter()
        .any(|step| step.contains("npm uninstall")));
    assert!(Path::new(&record.record_path).exists());
}

#[test]
fn tool_installation_timeout_is_clamped_server_side() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let timeout_ms = Arc::new(Mutex::new(None));
    let runner = TimeoutRecordingToolCommandRunner {
        timeout_ms: timeout_ms.clone(),
    };

    let path_env = test_path_with_program(temp.path(), "npm");
    execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        tool_plan(ToolInstallKind::Npm),
        true,
        false,
        1,
        &path_env,
        &runner,
    )
    .unwrap();
    assert_eq!(*timeout_ms.lock().unwrap(), Some(1_000));

    execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        tool_plan(ToolInstallKind::Npm),
        true,
        false,
        999_999_999,
        &path_env,
        &runner,
    )
    .unwrap();
    assert_eq!(*timeout_ms.lock().unwrap(), Some(120_000));
}

#[test]
fn tool_installation_truncates_utf8_safely_and_redacts_common_secret_patterns() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let secrets = [
        "password=hunter2",
        "Authorization: Bearer sk-live-secret",
        "x-api-key: sk-test-secret",
        "_authToken=npm_secret",
        "npm_token=npm_abc123",
        "token=sk-abcdef123456",
    ]
    .join("\n");
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: Some(1),
            stdout: format!("{secrets}\n{}", "输出🙂".repeat(3_000)),
            stderr: "错误🙂".repeat(3_000),
            timed_out: false,
        }),
    };

    let path_env = test_path_with_program(temp.path(), "npm");
    let record = execute_tool_installation_from_root_with_path_env(
        &sessions_root,
        tool_plan(ToolInstallKind::Npm),
        true,
        false,
        1_000,
        &path_env,
        &runner,
    )
    .unwrap();

    assert!(record.stdout.is_char_boundary(record.stdout.len()));
    assert!(record.stderr.is_char_boundary(record.stderr.len()));
    assert!(record.stdout.contains("Authorization: Bearer [REDACTED]"));
    assert!(record.stdout.contains("x-api-key: [REDACTED]"));
    assert!(record.stdout.contains("password=[REDACTED]"));
    assert!(record.stdout.contains("_authToken=[REDACTED]"));
    assert!(record.stdout.contains("npm_token=[REDACTED]"));
    assert!(!record.stdout.contains("hunter2"));
    assert!(!record.stdout.contains("sk-abcdef123456"));
    assert!(record.stdout.contains('\n'));
}

#[test]
fn tool_installation_adapter_write_stays_in_managed_session_directory() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    fs::create_dir_all(sessions_root.join("session-1")).unwrap();
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: Some(0),
            stdout: "".to_string(),
            stderr: "".to_string(),
            timed_out: false,
        }),
    };

    let mut plan = tool_plan(ToolInstallKind::CustomAdapter);
    plan.command = None;
    plan.source = "generated-adapter".to_string();
    plan.adapter = Some(mimic_lib::tool_installation::AdapterWritePlan {
        relative_path: "adapters/demo.ts".to_string(),
        content: "export const name = 'demo';\n".to_string(),
    });

    let record =
        execute_tool_installation_from_root(&sessions_root, plan, true, false, 1_000, &runner)
            .unwrap();
    assert_eq!(record.status, "succeeded");
    assert!(record.review_required);
    assert!(record
        .installed_path
        .ends_with("session-1/adapters/demo.ts"));
    assert_eq!(
        fs::read_to_string(sessions_root.join("session-1/adapters/demo.ts")).unwrap(),
        "export const name = 'demo';\n"
    );

    let mut escape_plan = tool_plan(ToolInstallKind::CustomAdapter);
    escape_plan.command = None;
    escape_plan.adapter = Some(mimic_lib::tool_installation::AdapterWritePlan {
        relative_path: "../escape.ts".to_string(),
        content: "bad".to_string(),
    });
    let err = execute_tool_installation_from_root(
        &sessions_root,
        escape_plan,
        true,
        false,
        1_000,
        &runner,
    )
    .unwrap_err();
    assert!(err.contains("adapter path"), "unexpected error: {err}");
}

#[cfg(unix)]
#[test]
fn tool_installation_adapter_write_rejects_symlink_parent() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let session_dir = sessions_root.join("session-1");
    fs::create_dir_all(&session_dir).unwrap();
    let outside = temp.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    symlink(&outside, session_dir.join("adapters")).unwrap();
    let runner = MockToolCommandRunner {
        result: Ok(CommandOutput {
            exit_code: Some(0),
            stdout: "".to_string(),
            stderr: "".to_string(),
            timed_out: false,
        }),
    };
    let mut plan = tool_plan(ToolInstallKind::CustomAdapter);
    plan.command = None;
    plan.adapter = Some(mimic_lib::tool_installation::AdapterWritePlan {
        relative_path: "adapters/demo.ts".to_string(),
        content: "bad".to_string(),
    });

    let err =
        execute_tool_installation_from_root(&sessions_root, plan, true, false, 1_000, &runner)
            .unwrap_err();
    assert!(err.contains("symlink"), "unexpected error: {err}");
}

#[cfg(unix)]
#[test]
fn write_skill_package_rejects_symlink_escape() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let outside = temp.path().join("outside");
    let root = temp.path().join("demo-skill");
    fs::create_dir_all(&outside).unwrap();
    fs::create_dir_all(&root).unwrap();
    symlink(&outside, root.join("references")).unwrap();

    let err = write_skill_package(
        temp.path(),
        &package("demo-skill", vec![("references/escape.md", "escape")]),
    )
    .unwrap_err();

    assert!(
        err.contains("file parent directory"),
        "unexpected error: {err}"
    );
    assert!(!outside.join("escape.md").exists());
}

#[cfg(unix)]
#[test]
fn write_skill_package_rejects_symlink_base_dir() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let outside = temp.path().join("outside");
    let symlink_base = temp.path().join("skill-package");
    fs::create_dir_all(&outside).unwrap();
    symlink(&outside, &symlink_base).unwrap();

    let err = write_skill_package(
        &symlink_base,
        &package("demo-skill", vec![("SKILL.md", "")]),
    )
    .unwrap_err();

    assert!(
        err.contains("skill package base directory"),
        "unexpected error: {err}"
    );
    assert!(!outside.join("demo-skill/SKILL.md").exists());
}

#[test]
fn write_skill_package_overwrites_target_file_without_deleting_others() {
    let temp = tempdir().unwrap();
    let root = write_skill_package(
        temp.path(),
        &package(
            "demo-skill",
            vec![("SKILL.md", "old"), ("references/keep.md", "keep")],
        ),
    )
    .unwrap();

    write_skill_package(
        temp.path(),
        &package("demo-skill", vec![("SKILL.md", "new")]),
    )
    .unwrap();

    assert_eq!(fs::read_to_string(root.join("SKILL.md")).unwrap(), "new");
    assert_eq!(
        fs::read_to_string(root.join("references/keep.md")).unwrap(),
        "keep"
    );
}

#[test]
fn create_session_dir_and_import_video_to_session() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("sample.mp4");
    fs::write(&source, b"video").unwrap();

    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    let imported = import_video_to_session(&session_dir, &source).unwrap();

    assert_eq!(
        session_dir,
        temp.path().join("session-001").canonicalize().unwrap()
    );
    assert_eq!(imported, session_dir.join("source-video.mp4"));
    assert_eq!(fs::read(imported).unwrap(), b"video");
}

#[test]
fn read_model_media_artifact_returns_data_url_for_managed_keyframe() {
    let temp = tempdir().unwrap();
    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    let keyframes = session_dir.join("keyframes");
    fs::create_dir_all(&keyframes).unwrap();
    let frame = keyframes.join("frame-001.png");
    fs::write(&frame, b"png").unwrap();

    let artifact =
        read_model_media_artifact_from_root(temp.path(), "session-001", frame.to_str().unwrap())
            .unwrap();

    assert_eq!(artifact.mime_type, "image/png");
    assert_eq!(artifact.data_url, "data:image/png;base64,cG5n");
}

#[test]
fn read_model_media_artifact_rejects_paths_outside_managed_keyframes() {
    let temp = tempdir().unwrap();
    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    fs::create_dir_all(session_dir.join("keyframes")).unwrap();
    let outside = temp.path().join("outside.png");
    fs::write(&outside, b"png").unwrap();

    let err =
        read_model_media_artifact_from_root(temp.path(), "session-001", outside.to_str().unwrap())
            .unwrap_err();

    assert!(err.contains("unsafe model media artifact"));
}

#[test]
fn read_model_media_artifact_rejects_unsupported_extension_and_large_file() {
    let temp = tempdir().unwrap();
    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    let keyframes = session_dir.join("keyframes");
    fs::create_dir_all(&keyframes).unwrap();

    let text = keyframes.join("frame-001.txt");
    fs::write(&text, b"text").unwrap();
    let err =
        read_model_media_artifact_from_root(temp.path(), "session-001", text.to_str().unwrap())
            .unwrap_err();
    assert!(err.contains("unsupported"));

    let large = keyframes.join("large.png");
    fs::write(&large, vec![0_u8; 5 * 1024 * 1024 + 1]).unwrap();
    let err =
        read_model_media_artifact_from_root(temp.path(), "session-001", large.to_str().unwrap())
            .unwrap_err();
    assert!(err.contains("too large"));
}

#[test]
fn read_model_video_artifact_returns_data_url_for_managed_video() {
    let temp = tempdir().unwrap();
    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    let video = session_dir.join("source-video.mp4");
    fs::write(&video, b"video").unwrap();

    let artifact =
        read_model_video_artifact_from_root(temp.path(), "session-001", video.to_str().unwrap())
            .unwrap();

    assert_eq!(artifact.mime_type, "video/mp4");
    assert_eq!(artifact.data_url, "data:video/mp4;base64,dmlkZW8=");
}

#[test]
fn read_model_video_artifact_rejects_paths_outside_session_and_non_video() {
    let temp = tempdir().unwrap();
    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    let outside = temp.path().join("outside.mp4");
    fs::write(&outside, b"video").unwrap();

    let err =
        read_model_video_artifact_from_root(temp.path(), "session-001", outside.to_str().unwrap())
            .unwrap_err();
    assert!(err.contains("unsafe model video artifact"));

    let text = session_dir.join("source-video.txt");
    fs::write(&text, b"text").unwrap();
    let err =
        read_model_video_artifact_from_root(temp.path(), "session-001", text.to_str().unwrap())
            .unwrap_err();
    assert!(err.contains("unsupported"));
}

#[test]
fn load_model_config_file_rejects_symlink_and_oversized_files() {
    let temp = tempdir().unwrap();
    let missing = temp.path().join("missing.json");
    assert!(load_model_config_file_from_path(&missing)
        .unwrap()
        .is_none());

    let config = temp.path().join("model-config.json");
    fs::write(&config, "{\"provider\":\"local\"}").unwrap();
    assert_eq!(
        load_model_config_file_from_path(&config).unwrap().unwrap(),
        "{\"provider\":\"local\"}"
    );

    fs::write(&config, vec![b'a'; 64 * 1024 + 1]).unwrap();
    let err = load_model_config_file_from_path(&config).unwrap_err();
    assert!(err.contains("too large"));

    #[cfg(unix)]
    {
        let target = temp.path().join("target.json");
        let link = temp.path().join("link.json");
        fs::write(&target, "{}").unwrap();
        symlink(&target, &link).unwrap();
        let err = load_model_config_file_from_path(&link).unwrap_err();
        assert!(err.contains("symlink"));
    }
}

#[cfg(unix)]
#[test]
fn read_model_media_artifact_rejects_keyframe_symlink() {
    let temp = tempdir().unwrap();
    let session_dir = create_session_dir(temp.path(), "session-001").unwrap();
    let keyframes = session_dir.join("keyframes");
    fs::create_dir_all(&keyframes).unwrap();
    let real = keyframes.join("real.png");
    let link = keyframes.join("link.png");
    fs::write(&real, b"png").unwrap();
    symlink(&real, &link).unwrap();

    let err =
        read_model_media_artifact_from_root(temp.path(), "session-001", link.to_str().unwrap())
            .unwrap_err();

    assert!(err.contains("symlink"));
}

#[cfg(unix)]
#[test]
fn create_session_dir_rejects_existing_symlink_session_dir() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    symlink(outside.path(), temp.path().join("session-001")).unwrap();

    let err = create_session_dir(temp.path(), "session-001").unwrap_err();

    assert!(err.contains("session directory"), "unexpected error: {err}");
}

#[test]
fn import_video_to_managed_session_rejects_unsupported_extensions() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("not-video.txt");
    fs::write(&source, b"secret text").unwrap();

    let err = import_video_to_managed_session(temp.path(), "session-001", &source).unwrap_err();

    assert!(err.contains("unsupported video"), "unexpected error: {err}");
    assert!(!temp.path().join("session-001/source-video.txt").exists());
}

#[test]
fn preprocess_video_writes_keyframes_ocr_and_trace_artifacts() {
    let temp = tempdir().unwrap();
    let video = temp.path().join("source-video.mov");
    fs::write(&video, b"video").unwrap();

    let result = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "生成技能".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![ContextTraceInput {
                id: "ctx-window".to_string(),
                timestamp_ms: 500,
                source: "window-title".to_string(),
                summary: "前台窗口：Terminal".to_string(),
                payload: serde_json::json!({ "appName": "Terminal" }),
                sensitivity: "sensitive".to_string(),
            }],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Available,
            ocr_status: OcrAdapterStatus::Unavailable(
                "macOS Vision OCR adapter not configured".to_string(),
            ),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap();

    assert_eq!(result.keyframes.len(), 1);
    assert!(Path::new(&result.keyframes[0].path).is_file());
    assert!(Path::new(&result.ocr_path).is_file());
    assert!(Path::new(&result.trace_path).is_file());

    let trace: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&result.trace_path).unwrap()).unwrap();
    assert!(trace.as_array().unwrap().iter().any(|event| {
        event["kind"] == "video-frame"
            && event["evidence"][0]["framePath"]
                .as_str()
                .unwrap_or_default()
                .ends_with("frame-000001.png")
    }));
    assert!(trace.as_array().unwrap().iter().any(|event| {
        event["kind"] == "window" && event["evidence"][0]["eventId"] == "ctx-window"
    }));
    assert_eq!(result.ocr.status, "degraded");
}

#[test]
fn preprocess_video_degrades_clearly_when_ffmpeg_is_missing() {
    let temp = tempdir().unwrap();
    let video = temp.path().join("source-video.mov");
    fs::write(&video, b"video").unwrap();

    let err = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "upload".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 2.0,
            max_video_seconds: 60,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Unavailable("ffmpeg not found".to_string()),
            ocr_status: OcrAdapterStatus::Unavailable("OCR adapter unavailable".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap_err();

    assert!(err.contains("ffmpeg not found"), "unexpected error: {err}");
    assert!(!temp.path().join("ocr.json").exists());
    assert!(!temp.path().join("trace.json").exists());
}

#[test]
fn preprocess_video_rejects_video_paths_outside_session_dir() {
    let session = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let video = outside.path().join("source-video.mov");
    fs::write(&video, b"video").unwrap();

    let err = preprocess_video_in_session_dir_with_adapter(
        session.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Unavailable("ffmpeg not needed".to_string()),
            ocr_status: OcrAdapterStatus::Unavailable("OCR not needed".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap_err();

    assert!(err.contains("source video"), "unexpected error: {err}");
    assert!(err.contains("session"), "unexpected error: {err}");
}

#[test]
fn preprocess_video_allows_renamed_managed_videos_but_rejects_unsupported_extensions() {
    let temp = tempdir().unwrap();
    let renamed_video = temp.path().join("demo-recording.mov");
    let wrong_extension = temp.path().join("source-video.txt");
    fs::write(&renamed_video, b"video").unwrap();
    fs::write(&wrong_extension, b"video").unwrap();

    preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: renamed_video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Available,
            ocr_status: OcrAdapterStatus::Unavailable("OCR not needed".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap();

    let err = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: wrong_extension.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Unavailable("ffmpeg not needed".to_string()),
            ocr_status: OcrAdapterStatus::Unavailable("OCR not needed".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap_err();

    assert!(
        err.contains("extension is not supported"),
        "unexpected error: {err}"
    );
}

#[cfg(unix)]
#[test]
fn preprocess_video_rejects_existing_keyframes_symlink() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let video = temp.path().join("source-video.mov");
    fs::write(&video, b"video").unwrap();
    symlink(outside.path(), temp.path().join("keyframes")).unwrap();

    let err = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Unavailable("ffmpeg not needed".to_string()),
            ocr_status: OcrAdapterStatus::Unavailable("OCR not needed".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap_err();

    assert!(err.contains("keyframes"), "unexpected error: {err}");
    assert!(err.contains("symlink"), "unexpected error: {err}");
}

#[cfg(unix)]
#[test]
fn preprocess_video_rejects_preexisting_keyframe_symlink_before_adapter() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let video = temp.path().join("source-video.mov");
    let keyframes_dir = temp.path().join("keyframes");
    fs::write(&video, b"video").unwrap();
    fs::create_dir_all(&keyframes_dir).unwrap();
    fs::write(outside.path().join("target.png"), b"outside").unwrap();
    symlink(
        outside.path().join("target.png"),
        keyframes_dir.join("frame-000001.png"),
    )
    .unwrap();
    let calls = Arc::new(Mutex::new(0));

    let err = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Available,
            ocr_status: OcrAdapterStatus::Unavailable("OCR not needed".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: Some(calls.clone()),
            extract_keyframes_error: None,
        },
    )
    .unwrap_err();

    assert!(err.contains("keyframe"), "unexpected error: {err}");
    assert!(err.contains("symlink"), "unexpected error: {err}");
    assert_eq!(*calls.lock().unwrap(), 0);
}

#[test]
fn preprocess_video_returns_error_when_keyframe_extraction_fails() {
    let temp = tempdir().unwrap();
    let video = temp.path().join("source-video.mov");
    fs::write(&video, b"video").unwrap();

    let err = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Available,
            ocr_status: OcrAdapterStatus::Unavailable("OCR not needed".to_string()),
            ocr_items: vec![],
            extract_keyframes_calls: None,
            extract_keyframes_error: Some("ffmpeg keyframe extraction failed: fixture".to_string()),
        },
    )
    .unwrap_err();

    assert!(
        err.contains("ffmpeg keyframe extraction failed"),
        "unexpected error: {err}"
    );
    assert!(!temp.path().join("ocr.json").exists());
    assert!(!temp.path().join("trace.json").exists());
}

#[test]
fn preprocess_video_trace_includes_successful_ocr_items() {
    let temp = tempdir().unwrap();
    let video = temp.path().join("source-video.mov");
    fs::write(&video, b"video").unwrap();
    let expected_frame_path = temp
        .path()
        .join("keyframes/frame-000001.png")
        .to_string_lossy()
        .to_string();

    let result = preprocess_video_in_session_dir_with_adapter(
        temp.path(),
        PreprocessVideoInput {
            session_id: "session-001".to_string(),
            video_path: video.to_string_lossy().to_string(),
            video_source_kind: "recording".to_string(),
            goal_description: "生成技能".to_string(),
            frame_sample_rate: 1.0,
            max_video_seconds: 30,
            context_events: vec![],
        },
        &MockVideoProcessingAdapter {
            ffmpeg_status: VideoToolStatus::Available,
            ocr_status: OcrAdapterStatus::Available,
            ocr_items: vec![OcrItem {
                id: "ocr-000001".to_string(),
                timestamp_ms: 0,
                frame_id: Some("kf-000001".to_string()),
                frame_path: Some(expected_frame_path.clone()),
                text: "Build succeeded".to_string(),
                confidence: Some(0.91),
                evidence_summary: Some("OCR fixture from frame-000001.png".to_string()),
            }],
            extract_keyframes_calls: None,
            extract_keyframes_error: None,
        },
    )
    .unwrap();

    assert_eq!(result.ocr.status, "succeeded");
    assert_eq!(result.ocr.items.len(), 1);

    let trace: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&result.trace_path).unwrap()).unwrap();
    let ocr_event = trace
        .as_array()
        .unwrap()
        .iter()
        .find(|event| event["kind"] == "ocr")
        .expect("trace.json should include successful OCR event");
    assert_eq!(ocr_event["timestampMs"], 0);
    assert!(ocr_event["summary"]
        .as_str()
        .unwrap()
        .contains("Build succeeded"));
    assert_eq!(ocr_event["evidence"][0]["eventId"], "ocr-000001");
    assert_eq!(ocr_event["evidence"][0]["framePath"], expected_frame_path);
    assert!(ocr_event["evidence"][0]["summary"]
        .as_str()
        .unwrap()
        .contains("OCR fixture"));
}

#[test]
fn list_capture_targets_never_returns_empty_and_includes_display() {
    let targets = list_capture_targets().unwrap();

    assert!(!targets.is_empty());
    assert!(
        targets.iter().any(|target| target.kind == "display"),
        "{targets:?}"
    );
}

#[test]
fn fallback_capture_targets_include_display_degradation_message() {
    let targets = fallback_display_targets();

    assert_eq!(targets[0].kind, "display");
    assert!(targets[0].title.as_deref().unwrap().contains("降级"));
}

#[test]
fn check_permissions_reports_real_and_explainable_collector_boundaries() {
    let report = check_permissions().unwrap();
    let names: Vec<&str> = report
        .permissions
        .iter()
        .map(|permission| permission.name.as_str())
        .collect();

    for expected in [
        "screenCapture",
        "accessibility",
        "browserUrl",
        "fileEvents",
        "clipboard",
        "terminal",
    ] {
        assert!(names.contains(&expected), "missing {expected}: {names:?}");
    }

    let screen = report
        .permissions
        .iter()
        .find(|permission| permission.name == "screenCapture")
        .unwrap();
    assert!(matches!(
        screen.status.as_str(),
        "granted" | "pending" | "denied" | "restricted" | "unknown"
    ));
    assert!(screen.reason.contains("Screen Recording"));
    assert!(!screen.access_scope.is_empty());
    assert!(!screen.usage.is_empty());
    assert!(!screen.degradation.is_empty());
    #[cfg(not(target_os = "macos"))]
    {
        assert!(!screen.granted);
        assert_eq!(screen.status, "unknown");
    }

    #[cfg(not(target_os = "macos"))]
    {
        let accessibility = report
            .permissions
            .iter()
            .find(|permission| permission.name == "accessibility")
            .unwrap();
        assert!(!accessibility.granted);
        assert_eq!(accessibility.status, "restricted");
        assert!(accessibility.reason.contains("不是 macOS"));
    }

    let terminal = report
        .permissions
        .iter()
        .find(|permission| permission.name == "terminal")
        .unwrap();
    assert_eq!(terminal.status, "restricted");
    assert!(terminal.reason.contains("不应被静默读取"));

    let clipboard = report
        .permissions
        .iter()
        .find(|permission| permission.name == "clipboard")
        .unwrap();
    assert!(!clipboard.granted);
    assert_eq!(clipboard.status, "unknown");
    assert!(clipboard.reason.contains("无需系统授权"));
    assert!(clipboard.reason.contains("Mimic 开关控制"));
}

#[test]
fn snapshot_context_collectors_writes_jsonl_and_skips_unallowed_collectors() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(&session_dir).unwrap();
    let input = ContextCollectorCommandInput {
        session_id: "session-001".to_string(),
        phase: "start".to_string(),
        collectors: serde_json::json!({
            "browser-url": {"enabled": false, "authorized": false},
            "file-event": {"enabled": true, "authorized": false},
            "clipboard": {"enabled": false, "authorized": false},
            "terminal": {"enabled": true, "authorized": true},
            "accessibility": {"enabled": false, "authorized": false},
            "window-title": {"enabled": false, "authorized": false},
            "screen": {"enabled": true, "authorized": true}
        }),
        file_event_directories: vec![],
        terminal_import_summary: Some("npm test -- --run".to_string()),
        now_ms: Some(42),
    };

    let result = snapshot_context_collectors_in_session_dir(&session_dir, input).unwrap();

    assert_eq!(result.session_id, "session-001");
    assert_eq!(
        result.context_events_path,
        session_dir
            .join("context-events.jsonl")
            .to_string_lossy()
            .to_string()
    );
    assert!(result
        .skipped_collectors
        .iter()
        .any(|skip| skip.collector == "file-event" && skip.reason == "not-authorized"));
    assert!(result.events.iter().any(|event| event.source == "terminal"));
    assert!(session_dir.join("context-events.jsonl").is_file());
    let jsonl = fs::read_to_string(session_dir.join("context-events.jsonl")).unwrap();
    let mut saw_sensitive_terminal = false;
    for line in jsonl.lines() {
        let event: serde_json::Value = serde_json::from_str(line).unwrap();
        assert_ne!(event["source"], "file-event");
        assert_ne!(event["payload"]["shellHistoryRead"], true);
        if event["source"] == "terminal" {
            saw_sensitive_terminal = event["sensitivity"] == "sensitive";
        }
    }
    assert!(saw_sensitive_terminal);
}

#[test]
fn snapshot_context_collectors_appends_jsonl_with_stable_phase_fallback_ids() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-append");
    fs::create_dir_all(&session_dir).unwrap();
    let collectors = serde_json::json!({
        "terminal": {"enabled": true, "authorized": true}
    });

    let first = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: "session-append".to_string(),
            phase: "!!!".to_string(),
            collectors: collectors.clone(),
            file_event_directories: vec![],
            terminal_import_summary: Some("npm test".to_string()),
            now_ms: Some(100),
        },
    )
    .unwrap();
    let second = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: "session-append".to_string(),
            phase: "stop".to_string(),
            collectors,
            file_event_directories: vec![],
            terminal_import_summary: Some("cargo test task04".to_string()),
            now_ms: Some(200),
        },
    )
    .unwrap();

    assert_eq!(first.events[0].id, "ctx-snapshot-terminal-1");
    assert_eq!(second.events[0].id, "ctx-stop-terminal-1");
    let jsonl = fs::read_to_string(session_dir.join("context-events.jsonl")).unwrap();
    let lines: Vec<&str> = jsonl.lines().collect();
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("\"id\":\"ctx-snapshot-terminal-1\""));
    assert!(lines[1].contains("\"id\":\"ctx-stop-terminal-1\""));
}

#[test]
fn snapshot_context_collectors_requires_authorized_directory_for_file_events() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(&session_dir).unwrap();
    let input = ContextCollectorCommandInput {
        session_id: "session-001".to_string(),
        phase: "start".to_string(),
        collectors: serde_json::json!({
            "file-event": {"enabled": true, "authorized": true}
        }),
        file_event_directories: vec![],
        terminal_import_summary: None,
        now_ms: Some(42),
    };

    let result = snapshot_context_collectors_in_session_dir(&session_dir, input).unwrap();

    assert!(result.events.is_empty());
    assert!(result
        .skipped_collectors
        .iter()
        .any(|skip| skip.collector == "file-event" && skip.reason == "needs-directory"));
    assert!(!session_dir.join("context-events.jsonl").exists());
}

#[test]
fn snapshot_context_collectors_requires_explicit_terminal_import() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(&session_dir).unwrap();
    let input = ContextCollectorCommandInput {
        session_id: "session-001".to_string(),
        phase: "stop".to_string(),
        collectors: serde_json::json!({
            "terminal": {"enabled": true, "authorized": true}
        }),
        file_event_directories: vec![],
        terminal_import_summary: None,
        now_ms: Some(42),
    };

    let result = snapshot_context_collectors_in_session_dir(&session_dir, input).unwrap();

    assert!(result.events.is_empty());
    assert!(result
        .skipped_collectors
        .iter()
        .any(|skip| skip.collector == "terminal" && skip.reason == "needs-explicit-import"));
    assert!(!session_dir.join("context-events.jsonl").exists());
}

#[test]
fn snapshot_context_collectors_records_collector_state_in_session_json() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(&session_dir).unwrap();
    fs::write(
        session_dir.join("session.json"),
        serde_json::json!({
            "id": "session-001",
            "collectors": {},
            "artifacts": {
                "contextEventsPath": null
            }
        })
        .to_string(),
    )
    .unwrap();
    let input = ContextCollectorCommandInput {
        session_id: "session-001".to_string(),
        phase: "start".to_string(),
        collectors: serde_json::json!({
            "browser-url": {"enabled": true, "authorized": false},
            "terminal": {"enabled": false, "authorized": false}
        }),
        file_event_directories: vec![],
        terminal_import_summary: None,
        now_ms: Some(42),
    };

    snapshot_context_collectors_in_session_dir(&session_dir, input).unwrap();

    let session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(session_dir.join("session.json")).unwrap())
            .unwrap();
    assert_eq!(session["collectors"]["browser-url"]["enabled"], true);
    assert_eq!(session["collectors"]["browser-url"]["authorized"], false);
    assert!(session["artifacts"]["contextEventsPath"].is_null());
}

#[test]
fn file_event_watcher_records_create_modify_delete_during_recording() {
    let temp = tempdir().unwrap();
    let session_id = "file-event-recording";
    let session_dir = temp.path().join(session_id);
    let watched = temp.path().join("watched");
    fs::create_dir_all(&session_dir).unwrap();
    fs::create_dir_all(&watched).unwrap();
    let collectors = serde_json::json!({
        "file-event": {"enabled": true, "authorized": true}
    });

    snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "start".to_string(),
            collectors: collectors.clone(),
            file_event_directories: vec![watched.to_string_lossy().to_string()],
            terminal_import_summary: None,
            now_ms: Some(100),
        },
    )
    .unwrap();

    let file = watched.join("output.txt");
    fs::write(&file, "first").unwrap();
    std::thread::sleep(Duration::from_millis(140));
    fs::write(&file, "first and second").unwrap();
    std::thread::sleep(Duration::from_millis(140));
    fs::remove_file(&file).unwrap();
    std::thread::sleep(Duration::from_millis(140));

    let result = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "stop".to_string(),
            collectors,
            file_event_directories: vec![watched.to_string_lossy().to_string()],
            terminal_import_summary: None,
            now_ms: Some(500),
        },
    )
    .unwrap();

    let kinds: Vec<&str> = result
        .events
        .iter()
        .filter(|event| event.source == "file-event")
        .filter_map(|event| event.payload["kind"].as_str())
        .collect();
    assert!(kinds.contains(&"create"), "{kinds:?}");
    assert!(kinds.contains(&"modify"), "{kinds:?}");
    assert!(kinds.contains(&"delete"), "{kinds:?}");
    for event in result
        .events
        .iter()
        .filter(|event| event.source == "file-event")
    {
        assert_eq!(event.sensitivity, "sensitive");
        assert_eq!(event.payload["relativePath"], "output.txt");
        assert_eq!(event.payload["pathSummary"], "output.txt");
        assert!(event.payload["scope"]
            .as_str()
            .unwrap()
            .contains("未保存绝对路径"));
    }

    let jsonl = fs::read_to_string(session_dir.join("context-events.jsonl")).unwrap();
    assert!(jsonl.contains("\"source\":\"file-event\""));
}

#[test]
fn file_event_watcher_rejects_root_directory() {
    let temp = tempdir().unwrap();
    let session_id = "file-event-root";
    let session_dir = temp.path().join(session_id);
    fs::create_dir_all(&session_dir).unwrap();
    let result = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "start".to_string(),
            collectors: serde_json::json!({
                "file-event": {"enabled": true, "authorized": true}
            }),
            file_event_directories: vec!["/".to_string()],
            terminal_import_summary: None,
            now_ms: Some(100),
        },
    )
    .unwrap();

    assert!(result
        .skipped_collectors
        .iter()
        .any(|skip| skip.collector == "file-event" && skip.reason == "restricted-directory"));
}

#[cfg(unix)]
#[test]
fn file_event_watcher_rejects_symlink_directory() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let session_id = "file-event-symlink";
    let session_dir = temp.path().join(session_id);
    let outside = temp.path().join("outside");
    let link = temp.path().join("link");
    fs::create_dir_all(&session_dir).unwrap();
    fs::create_dir_all(&outside).unwrap();
    symlink(&outside, &link).unwrap();

    let result = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "start".to_string(),
            collectors: serde_json::json!({
                "file-event": {"enabled": true, "authorized": true}
            }),
            file_event_directories: vec![link.to_string_lossy().to_string()],
            terminal_import_summary: None,
            now_ms: Some(100),
        },
    )
    .unwrap();

    assert!(result
        .skipped_collectors
        .iter()
        .any(|skip| skip.collector == "file-event" && skip.reason == "symlink-directory"));
}

#[cfg(unix)]
#[test]
fn file_event_watcher_is_cleaned_up_when_start_metadata_write_fails() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let session_id = "file-event-cleanup";
    let session_dir = temp.path().join(session_id);
    let watched = temp.path().join("watched");
    let outside_session = temp.path().join("outside-session.json");
    fs::create_dir_all(&session_dir).unwrap();
    fs::create_dir_all(&watched).unwrap();
    fs::write(&outside_session, "{}").unwrap();
    symlink(&outside_session, session_dir.join("session.json")).unwrap();
    let collectors = serde_json::json!({
        "file-event": {"enabled": true, "authorized": true}
    });

    let err = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "start".to_string(),
            collectors: collectors.clone(),
            file_event_directories: vec![watched.to_string_lossy().to_string()],
            terminal_import_summary: None,
            now_ms: Some(100),
        },
    )
    .unwrap_err();

    assert!(err.contains("session json"), "unexpected error: {err}");
    fs::remove_file(session_dir.join("session.json")).unwrap();
    fs::write(
        session_dir.join("session.json"),
        serde_json::json!({
            "id": session_id,
            "collectors": {},
            "artifacts": {"contextEventsPath": null}
        })
        .to_string(),
    )
    .unwrap();

    snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "start".to_string(),
            collectors,
            file_event_directories: vec![watched.to_string_lossy().to_string()],
            terminal_import_summary: None,
            now_ms: Some(101),
        },
    )
    .unwrap();
    let _ = snapshot_context_collectors_in_session_dir(
        &session_dir,
        ContextCollectorCommandInput {
            session_id: session_id.to_string(),
            phase: "stop".to_string(),
            collectors: serde_json::json!({
                "file-event": {"enabled": true, "authorized": true}
            }),
            file_event_directories: vec![watched.to_string_lossy().to_string()],
            terminal_import_summary: None,
            now_ms: Some(102),
        },
    )
    .unwrap();
}

#[test]
fn start_recording_session_writes_metadata_without_fake_video_source() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-start");
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: None,
    };

    let result = start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-start".to_string(),
            target: Some(CaptureTarget {
                kind: "display".to_string(),
                display_id: Some("main-display".to_string()),
                window_id: None,
                app_bundle_id: None,
                title: Some("主显示器".to_string()),
            }),
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();

    assert_eq!(result.status, "recording");
    assert_eq!(
        result.video_path.as_deref(),
        Some(
            session_dir
                .join("source-video.mov")
                .to_string_lossy()
                .as_ref()
        )
    );
    assert!(session_dir.join("recording-session.json").is_file());
    let session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(session_dir.join("session.json")).unwrap())
            .unwrap();
    assert_eq!(session["id"], "recording-session-start");
    assert_eq!(session["status"], "recording");
    assert_eq!(session["target"]["kind"], "display");
    assert!(session["videoSource"].is_null());
    assert!(session["artifacts"]["videoPath"].is_null());
    let metadata: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(session_dir.join("recording-session.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(metadata["processId"], 4242);
}

#[test]
fn stop_recording_session_success_writes_real_video_source() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-stop");
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: None,
    };
    start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-stop".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();

    let result =
        stop_recording_session_with_timeout("recording-session-stop", Duration::from_millis(1))
            .unwrap();

    assert_eq!(result.status, "completed");
    assert_eq!(
        result.video_path.as_deref(),
        Some(
            session_dir
                .join("source-video.mov")
                .to_string_lossy()
                .as_ref()
        )
    );
    assert!(session_dir.join("source-video.mov").is_file());
    let session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(session_dir.join("session.json")).unwrap())
            .unwrap();
    assert_eq!(session["status"], "analyzing");
    assert_eq!(session["videoSource"]["kind"], "recording");
    assert_eq!(
        session["videoSource"]["recordingPath"],
        session_dir
            .join("source-video.mov")
            .to_string_lossy()
            .to_string()
    );
    assert_eq!(
        session["artifacts"]["videoPath"],
        session_dir
            .join("source-video.mov")
            .to_string_lossy()
            .to_string()
    );
}

#[test]
fn stop_recording_session_accepts_nonzero_exit_when_video_was_written() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-nonzero-exit");
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 1,
        remove_session_dir_after_spawn: false,
        state: None,
    };
    start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-nonzero-exit".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();

    let result = stop_recording_session_with_timeout(
        "recording-session-nonzero-exit",
        Duration::from_millis(1),
    )
    .unwrap();

    assert_eq!(result.status, "completed");
    assert_eq!(
        result.video_path.as_deref(),
        Some(
            session_dir
                .join("source-video.mov")
                .to_string_lossy()
                .as_ref()
        )
    );
    let session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(session_dir.join("session.json")).unwrap())
            .unwrap();
    assert_eq!(session["status"], "analyzing");
}

#[test]
fn stop_recording_session_fails_when_video_missing() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-missing-video");
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: false,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: None,
    };
    start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-missing-video".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();

    let err = stop_recording_session_with_timeout(
        "recording-session-missing-video",
        Duration::from_millis(1),
    )
    .unwrap_err();

    assert!(
        err.contains("未生成非空视频文件"),
        "unexpected error: {err}"
    );
    let session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(session_dir.join("session.json")).unwrap())
            .unwrap();
    assert_eq!(session["status"], "failed");
    assert!(session["videoSource"].is_null());
}

#[test]
fn start_recording_session_rejects_duplicate_session_id_without_overwrite() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-duplicate");
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: None,
    };
    start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-duplicate".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();

    let err = start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-duplicate".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap_err();

    assert!(err.contains("重复启动"), "unexpected error: {err}");
    stop_recording_session_with_timeout("recording-session-duplicate", Duration::from_millis(1))
        .unwrap();
}

#[test]
fn start_recording_session_rejects_duplicate_while_first_start_is_spawning() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-starting-duplicate");
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let blocking_runner = BlockingRecordingProcessRunner {
        entered_spawn: entered_tx,
        release_spawn: Arc::new(Mutex::new(release_rx)),
    };
    let first_session_dir = session_dir.clone();
    let first_start = thread::spawn(move || {
        start_recording_session_with_runner(
            StartRecordingInput {
                session_id: "recording-session-starting-duplicate".to_string(),
                target: None,
                session_dir: first_session_dir.to_string_lossy().to_string(),
            },
            &blocking_runner,
        )
    });
    entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();

    let normal_runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: None,
    };
    let err = start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-starting-duplicate".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &normal_runner,
    )
    .unwrap_err();

    assert!(err.contains("正在启动"), "unexpected error: {err}");
    release_tx.send(()).unwrap();
    first_start.join().unwrap().unwrap();
    stop_recording_session_with_timeout(
        "recording-session-starting-duplicate",
        Duration::from_millis(1),
    )
    .unwrap();
}

#[test]
fn start_recording_session_cleans_child_when_metadata_write_fails_after_spawn() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-start-write-fails");
    let process_state = Arc::new(Mutex::new(MockProcessState::default()));
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: true,
        state: Some(process_state.clone()),
    };

    let err = start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-start-write-fails".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap_err();

    assert!(err.contains("无法安全写入"), "unexpected error: {err}");
    let state = process_state.lock().unwrap();
    assert_eq!(state.request_stop_calls, 1);
    assert_eq!(state.kill_calls, 1);
    assert_eq!(state.wait_calls, 1);
}

#[test]
fn stop_recording_session_falls_back_when_sigint_fails() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-sigint-fallback");
    let process_state = Arc::new(Mutex::new(MockProcessState::default()));
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: true,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: Some(process_state.clone()),
    };
    start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-sigint-fallback".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();

    let result = stop_recording_session_with_timeout(
        "recording-session-sigint-fallback",
        Duration::from_millis(1),
    )
    .unwrap();

    assert_eq!(result.status, "completed");
    let state = process_state.lock().unwrap();
    assert_eq!(state.request_stop_calls, 1);
    assert_eq!(state.kill_calls, 1);
    assert_eq!(state.wait_calls, 1);
}

#[cfg(unix)]
#[test]
fn stop_recording_session_marks_failure_when_session_persistence_fails() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("recording-session-stop-persist-fails");
    let runner = MockRecordingProcessRunner {
        write_video_on_stop: true,
        exit_immediately: false,
        request_stop_error: false,
        stop_exit_code: 0,
        remove_session_dir_after_spawn: false,
        state: None,
    };
    start_recording_session_with_runner(
        StartRecordingInput {
            session_id: "recording-session-stop-persist-fails".to_string(),
            target: None,
            session_dir: session_dir.to_string_lossy().to_string(),
        },
        &runner,
    )
    .unwrap();
    fs::remove_file(session_dir.join("session.json")).unwrap();
    let outside = temp.path().join("outside-session.json");
    fs::write(&outside, b"outside").unwrap();
    symlink(&outside, session_dir.join("session.json")).unwrap();

    let err = stop_recording_session_with_timeout(
        "recording-session-stop-persist-fails",
        Duration::from_millis(1),
    )
    .unwrap_err();

    assert!(err.contains("无法写入完成状态"), "unexpected error: {err}");
    assert!(err.contains("symlink"), "unexpected error: {err}");
    let metadata: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(session_dir.join("recording-session.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(metadata["status"], "failed");
}

#[cfg(unix)]
#[test]
fn start_recording_session_rejects_output_and_json_symlinks() {
    use std::os::unix::fs::symlink;

    for name in ["source-video.mov", "session.json", "recording-session.json"] {
        let temp = tempdir().unwrap();
        let session_dir = temp
            .path()
            .join(format!("recording-session-symlink-{name}"));
        fs::create_dir_all(&session_dir).unwrap();
        let outside = temp.path().join(format!("outside-{name}"));
        fs::write(&outside, b"outside").unwrap();
        symlink(&outside, session_dir.join(name)).unwrap();
        let runner = MockRecordingProcessRunner {
            write_video_on_stop: true,
            exit_immediately: false,
            request_stop_error: false,
            stop_exit_code: 0,
            remove_session_dir_after_spawn: false,
            state: None,
        };

        let err = start_recording_session_with_runner(
            StartRecordingInput {
                session_id: format!("recording-session-symlink-{name}"),
                target: None,
                session_dir: session_dir.to_string_lossy().to_string(),
            },
            &runner,
        )
        .unwrap_err();

        assert!(
            err.contains("symlink"),
            "unexpected error for {name}: {err}"
        );
    }
}

#[cfg(unix)]
#[test]
fn import_video_to_managed_session_rejects_symlink_session_dir() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let source = temp.path().join("sample.mov");
    fs::write(&source, b"video").unwrap();
    symlink(outside.path(), temp.path().join("session-001")).unwrap();

    let err = import_video_to_managed_session(temp.path(), "session-001", &source).unwrap_err();

    assert!(err.contains("session directory"), "unexpected error: {err}");
    assert!(!outside.path().join("source-video.mov").exists());
}

#[cfg(unix)]
#[test]
fn imported_video_session_json_rejects_existing_symlink() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(&session_dir).unwrap();
    let source = temp.path().join("sample.mov");
    let outside = temp.path().join("outside-session.json");
    fs::write(&source, b"video").unwrap();
    fs::write(&outside, b"outside").unwrap();
    let imported = import_video_to_session(&session_dir, &source).unwrap();
    symlink(&outside, session_dir.join("session.json")).unwrap();

    let err = write_imported_video_session_json(
        &session_dir,
        "session-001",
        source.to_string_lossy().as_ref(),
        &imported,
    )
    .unwrap_err();

    assert!(err.contains("symlink"), "unexpected error: {err}");
    assert_eq!(fs::read_to_string(&outside).unwrap(), "outside");
}

#[test]
fn imported_video_session_json_records_upload_source_and_artifact_path() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(&session_dir).unwrap();
    let source = temp.path().join("sample.webm");
    fs::write(&source, b"video").unwrap();
    let imported = import_video_to_session(&session_dir, &source).unwrap();

    write_imported_video_session_json(
        &session_dir,
        "session-001",
        source.to_string_lossy().as_ref(),
        &imported,
    )
    .unwrap();

    let session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(session_dir.join("session.json")).unwrap())
            .unwrap();
    assert_eq!(session["status"], "analyzing");
    assert_eq!(session["videoSource"]["kind"], "upload");
    assert_eq!(
        session["videoSource"]["originalPath"],
        source.to_string_lossy().to_string()
    );
    assert_eq!(
        session["videoSource"]["importedPath"],
        imported.to_string_lossy().to_string()
    );
    assert_eq!(
        session["artifacts"]["videoPath"],
        imported.to_string_lossy().to_string()
    );
}

#[test]
fn install_skill_package_copies_directory_tree() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("demo-skill");
    let target_root = temp.path().join("codex-skills");
    fs::create_dir_all(source.join("references")).unwrap();
    fs::write(source.join("SKILL.md"), "# Demo\n").unwrap();
    fs::write(source.join("references/task-model.json"), "{}").unwrap();

    let installed = install_skill_package(&source, &target_root, InstallTarget::Codex).unwrap();

    assert_eq!(
        installed,
        target_root.canonicalize().unwrap().join("demo-skill")
    );
    assert_eq!(
        fs::read_to_string(installed.join("SKILL.md")).unwrap(),
        "# Demo\n"
    );
    assert_eq!(
        fs::read_to_string(installed.join("references/task-model.json")).unwrap(),
        "{}"
    );
}

#[test]
fn install_skill_package_rejects_existing_target() {
    let temp = tempdir().unwrap();
    let source = temp.path().join("demo-skill");
    let target_root = temp.path().join("claude-skills");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("SKILL.md"), "# Demo\n").unwrap();
    fs::create_dir_all(target_root.join("demo-skill")).unwrap();

    let err = install_skill_package(&source, &target_root, InstallTarget::ClaudeCode).unwrap_err();

    assert!(err.contains("already exists"), "unexpected error: {err}");
}

#[cfg(unix)]
#[test]
fn install_skill_package_rejects_symlink_entries() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let source = temp.path().join("demo-skill");
    let target_root = temp.path().join("codex-skills");
    let outside = temp.path().join("outside-secret.md");
    fs::create_dir_all(&source).unwrap();
    fs::write(&outside, "secret").unwrap();
    symlink(&outside, source.join("SKILL.md")).unwrap();

    let err = install_skill_package(&source, &target_root, InstallTarget::Codex).unwrap_err();

    assert!(err.contains("symlink"), "unexpected error: {err}");
    assert!(!target_root.join("demo-skill").exists());
}

#[test]
fn install_skill_from_managed_session_rejects_failed_generation_report() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let target_root = temp.path().join("codex-skills");
    let skill_dir = sessions_root
        .join("session-001")
        .join("generated")
        .join("demo-skill");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "# Demo\n").unwrap();
    fs::write(
        sessions_root
            .join("session-001")
            .join("generated")
            .join("generation-report.json"),
        r#"{"status":"failed","errorMessage":"agent failed"}"#,
    )
    .unwrap();

    let err = install_skill_from_managed_session(
        &sessions_root,
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();

    assert!(err.contains("generation report"), "unexpected error: {err}");
    assert!(!target_root.join("demo-skill").exists());
}

#[test]
fn install_skill_from_managed_session_rejects_missing_generation_report() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let target_root = temp.path().join("codex-skills");
    let skill_dir = sessions_root
        .join("session-001")
        .join("generated")
        .join("demo-skill");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "# Demo\n").unwrap();

    let err = install_skill_from_managed_session(
        &sessions_root,
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();

    assert!(err.contains("generation report"), "unexpected error: {err}");
    assert!(!target_root.join("demo-skill").exists());
}

#[test]
fn verify_skill_package_runs_successful_python_dry_run_and_writes_reports() {
    let temp = tempdir().unwrap();
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "import sys\nprint('dry run ok', sys.argv[-1])\n",
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(5_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    if network_sandbox_available_for_tests() {
        assert_eq!(result.status, "passed");
        assert_eq!(result.execution_result.status, "passed");
        assert_eq!(result.execution_result.exit_code, Some(0));
        assert!(result
            .execution_result
            .command
            .unwrap()
            .contains("--dry-run"));
        assert!(result.execution_result.stdout.contains("dry run ok"));
    } else {
        assert_network_sandbox_unavailable_failure(&result);
        assert!(!result.execution_result.stdout.contains("dry run ok"));
    }
    assert!(temp.path().join("session-001/verification.json").is_file());
    assert!(temp
        .path()
        .join("session-001/verification-report.md")
        .is_file());
    let markdown_report =
        fs::read_to_string(temp.path().join("session-001/verification-report.md")).unwrap();
    assert!(markdown_report.contains("- Mode: sandbox"));
    assert!(markdown_report.contains("- Exit Code:"));
    assert!(markdown_report.contains("- Timed Out:"));
    assert!(markdown_report.contains("## Stdout"));
    assert!(markdown_report.contains("## Stderr"));
    if network_sandbox_available_for_tests() {
        assert!(markdown_report.contains("dry run ok"));
        assert!(markdown_report.contains("- Exit Code: 0"));
        assert!(markdown_report.contains("- Timed Out: false"));
    }
}

#[test]
fn verify_skill_package_records_nonzero_exit_with_stderr_and_suggestion() {
    let temp = tempdir().unwrap();
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "import sys\nprint('bad dry run', file=sys.stderr)\nsys.exit(7)\n",
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(5_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    if network_sandbox_available_for_tests() {
        assert_eq!(result.status, "failed");
        assert_eq!(result.execution_result.status, "failed");
        assert_eq!(result.execution_result.exit_code, Some(7));
        assert!(result.execution_result.stderr.contains("bad dry run"));
        assert!(result
            .suggestions
            .iter()
            .any(|suggestion| suggestion.contains("dry-run")));
    } else {
        assert_network_sandbox_unavailable_failure(&result);
        assert!(!result.execution_result.stderr.contains("bad dry run"));
    }
}

#[test]
fn verify_skill_package_accepts_fixture_only_as_passed_execution() {
    let temp = tempdir().unwrap();
    create_verifiable_generated_skill(temp.path(), "session-001", "demo-skill", "", false);
    let fixture_dir = temp.path().join("session-001/generated/demo-skill/tests");
    fs::create_dir_all(&fixture_dir).unwrap();
    fs::write(fixture_dir.join("fixture.json"), r#"{"input":"demo"}"#).unwrap();

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: None,
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    assert_eq!(result.status, "passed");
    assert_eq!(result.execution_result.status, "passed");
    assert_eq!(result.execution_result.command, None);
    assert!(result
        .checked_outputs
        .contains(&"tests/fixture.json".to_string()));
}

#[test]
fn verify_skill_package_basic_mode_skips_script_execution() {
    let temp = tempdir().unwrap();
    let marker = temp.path().join("basic-mode-marker");
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        &format!(
            "open({:?}, 'w').write('executed')\n",
            marker.to_string_lossy()
        ),
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: None,
            mode: Some("basic".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    assert_eq!(result.status, "passed");
    assert_eq!(result.mode, "basic");
    assert_eq!(result.execution_result.status, "passed");
    assert_eq!(result.execution_result.command, None);
    assert!(!marker.exists(), "basic verification executed a script");
    assert!(result.message.contains("基础验证"));
}

#[test]
fn install_skill_from_managed_session_requires_passed_sandbox_verification() {
    let temp = tempdir().unwrap();
    let target_root = temp.path().join("codex-skills");
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "print('ok')\n",
        true,
    );

    let missing = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(
        missing.contains("verification report"),
        "unexpected error: {missing}"
    );

    fs::write(
        temp.path().join("session-001/verification.json"),
        r#"{"status":"passed","executionResult":{"status":"not_run"}}"#,
    )
    .unwrap();
    let not_run = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(
        not_run.contains("passed sandbox execution"),
        "unexpected error: {not_run}"
    );

    fs::write(
        temp.path().join("session-001/verification.json"),
        r#"{"status":"failed","executionResult":{"status":"failed"}}"#,
    )
    .unwrap();
    let failed = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(
        failed.contains("passed sandbox execution"),
        "unexpected error: {failed}"
    );

    fs::write(
        temp.path().join("session-001/verification.json"),
        r#"{"mode":"basic","status":"passed","executionResult":{"status":"passed"}}"#,
    )
    .unwrap();
    let basic = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(
        basic.contains("passed sandbox execution"),
        "unexpected error: {basic}"
    );
}

#[cfg(unix)]
#[test]
fn install_skill_from_managed_session_rejects_symlink_or_large_reports() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let target_root = temp.path().join("codex-skills");
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "print('ok')\n",
        true,
    );
    fs::write(
        temp.path().join("session-001/verification.json"),
        r#"{"mode":"sandbox","status":"passed","executionResult":{"status":"passed"}}"#,
    )
    .unwrap();

    let generation_report = temp
        .path()
        .join("session-001/generated/generation-report.json");
    fs::remove_file(&generation_report).unwrap();
    fs::write(
        outside.path().join("generation-report.json"),
        r#"{"status":"succeeded"}"#,
    )
    .unwrap();
    symlink(
        outside.path().join("generation-report.json"),
        &generation_report,
    )
    .unwrap();
    let err = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(err.contains("generation report"), "unexpected error: {err}");
    assert!(!target_root.join("demo-skill").exists());

    fs::remove_file(&generation_report).unwrap();
    fs::write(&generation_report, "x".repeat(300 * 1024)).unwrap();
    let err = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(err.contains("generation report"), "unexpected error: {err}");
    assert!(err.contains("too large"), "unexpected error: {err}");
    assert!(!target_root.join("demo-skill").exists());

    fs::remove_file(&generation_report).unwrap();
    fs::write(&generation_report, r#"{"status":"succeeded"}"#).unwrap();
    let verification_report = temp.path().join("session-001/verification.json");
    fs::write(&verification_report, "x".repeat(300 * 1024)).unwrap();
    let err = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap_err();
    assert!(
        err.contains("verification report"),
        "unexpected error: {err}"
    );
    assert!(err.contains("too large"), "unexpected error: {err}");
    assert!(!target_root.join("demo-skill").exists());
}

#[test]
fn install_skill_from_managed_session_allows_passed_sandbox_verification() {
    let temp = tempdir().unwrap();
    let target_root = temp.path().join("codex-skills");
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "print('ok')\n",
        true,
    );
    fs::write(
        temp.path().join("session-001/verification.json"),
        r#"{"mode":"sandbox","status":"passed","executionResult":{"status":"passed"}}"#,
    )
    .unwrap();

    let installed = install_skill_from_managed_session(
        temp.path(),
        &target_root,
        "session-001",
        "demo-skill",
        InstallTarget::Codex,
    )
    .unwrap();

    assert!(installed.ends_with("codex-skills/demo-skill"));
    assert!(target_root.join("demo-skill/SKILL.md").is_file());
}

#[cfg(unix)]
#[test]
fn verify_skill_package_rejects_symlink_script_and_report() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    create_verifiable_generated_skill(temp.path(), "session-001", "demo-skill", "", false);
    let scripts = temp.path().join("session-001/generated/demo-skill/scripts");
    fs::create_dir_all(&scripts).unwrap();
    fs::write(outside.path().join("verify.py"), "print('outside')\n").unwrap();
    symlink(outside.path().join("verify.py"), scripts.join("verify.py")).unwrap();

    let err = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: None,
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap_err();
    assert!(err.contains("symlink"), "unexpected error: {err}");

    fs::remove_file(scripts.join("verify.py")).unwrap();
    fs::write(scripts.join("verify.py"), "print('ok')\n").unwrap();
    fs::write(outside.path().join("verification.json"), "{}").unwrap();
    symlink(
        outside.path().join("verification.json"),
        temp.path().join("session-001/verification.json"),
    )
    .unwrap();
    let err = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: None,
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap_err();
    assert!(err.contains("symlink"), "unexpected error: {err}");
}

#[test]
fn verify_skill_package_does_not_pass_secret_environment_to_script() {
    let temp = tempdir().unwrap();
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "import os\nprint(os.getenv('TEST_SECRET', 'missing'))\nprint(os.getenv('API_KEY', 'missing'))\n",
        true,
    );
    std::env::set_var("TEST_SECRET", "leaked-secret");
    std::env::set_var("API_KEY", "leaked-api-key");

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(5_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();
    std::env::remove_var("TEST_SECRET");
    std::env::remove_var("API_KEY");

    if network_sandbox_available_for_tests() {
        assert_eq!(result.status, "passed");
        assert!(result.execution_result.stdout.contains("missing"));
        assert!(!result.execution_result.stdout.contains("leaked-secret"));
        assert!(!result.execution_result.stdout.contains("leaked-api-key"));
    } else {
        assert_network_sandbox_unavailable_failure(&result);
        assert!(!result.execution_result.stdout.contains("leaked-secret"));
        assert!(!result.execution_result.stdout.contains("leaked-api-key"));
    }
}

#[test]
fn verify_skill_package_redacts_secret_values_from_output() {
    let temp = tempdir().unwrap();
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        [
            "print('API_KEY=sk-live-secret')",
            "print('Authorization: Bearer sk-bearer-secret')",
            "print('password=hunter2')",
            "print('npm_token=npm-secret-value')",
        ]
        .join("\n")
        .as_str(),
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(5_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    if network_sandbox_available_for_tests() {
        assert_eq!(result.status, "passed");
        assert!(result.execution_result.stdout.contains("[REDACTED]"));
        assert!(!result.execution_result.stdout.contains("sk-live-secret"));
        assert!(!result.execution_result.stdout.contains("sk-bearer-secret"));
        assert!(!result.execution_result.stdout.contains("hunter2"));
        assert!(!result.execution_result.stdout.contains("npm-secret-value"));
    } else {
        assert_network_sandbox_unavailable_failure(&result);
        assert!(!result.execution_result.stdout.contains("sk-live-secret"));
        assert!(!result.execution_result.stdout.contains("sk-bearer-secret"));
        assert!(!result.execution_result.stdout.contains("hunter2"));
        assert!(!result.execution_result.stdout.contains("npm-secret-value"));
    }
}

#[test]
fn verify_skill_package_without_network_sandbox_fails_without_executing_script() {
    if network_sandbox_available_for_tests() {
        return;
    }
    let temp = tempdir().unwrap();
    let marker = temp.path().join("should-not-exist.txt");
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        &format!(
            "open({:?}, 'w').write('executed')\n",
            marker.to_string_lossy()
        ),
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(5_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    assert_network_sandbox_unavailable_failure(&result);
    assert!(
        !marker.exists(),
        "script executed despite missing network sandbox"
    );
}

#[test]
fn verify_skill_package_blocks_network_access_before_execution() {
    let temp = tempdir().unwrap();
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        "import socket\nsocket.create_connection(('1.1.1.1', 80), timeout=1)\nprint('network reached')\n",
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(5_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();

    assert_eq!(result.status, "failed");
    assert_eq!(result.execution_result.status, "failed");
    assert!(!result.execution_result.stdout.contains("network reached"));
    assert!(result.execution_result.stderr.contains("network APIs"));
    assert!(result.message.contains("联网行为"));
}

#[cfg(unix)]
#[test]
fn verify_skill_package_timeout_kills_descendant_process_group() {
    let temp = tempdir().unwrap();
    let marker = temp.path().join("descendant-survived.txt");
    create_verifiable_generated_skill(
        temp.path(),
        "session-001",
        "demo-skill",
        &[
            "import os, time".to_string(),
            "if os.fork() == 0:".to_string(),
            "    time.sleep(2)".to_string(),
            format!(
                "    open({:?}, 'w').write('survived')",
                marker.to_string_lossy()
            ),
            "    os._exit(0)".to_string(),
            "time.sleep(10)".to_string(),
        ]
        .join("\n"),
        true,
    );

    let result = verify_skill_package_from_session(
        temp.path(),
        VerifySkillInput {
            session_id: "session-001".to_string(),
            package_name: "demo-skill".to_string(),
            timeout_ms: Some(1_000),
            mode: Some("sandbox".to_string()),
            verification_model_config: None,
        },
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(2_500));

    if network_sandbox_available_for_tests() {
        assert_eq!(result.status, "failed");
        assert!(result.execution_result.timed_out);
        assert!(
            !marker.exists(),
            "descendant process survived timeout cleanup"
        );
    } else {
        assert_network_sandbox_unavailable_failure(&result);
        assert!(
            !marker.exists(),
            "script executed despite missing network sandbox"
        );
    }
}

#[test]
fn managed_skill_dir_from_session_resolves_generated_package() {
    let temp = tempdir().unwrap();
    let skill_dir = temp
        .path()
        .join("session-001")
        .join("generated")
        .join("demo-skill");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "# Demo\n").unwrap();

    let resolved =
        managed_skill_dir_from_session(temp.path(), "session-001", "demo-skill").unwrap();

    assert_eq!(resolved, skill_dir.canonicalize().unwrap());
}

#[test]
fn managed_skill_dir_from_session_rejects_unsafe_package_name() {
    let temp = tempdir().unwrap();
    fs::create_dir_all(temp.path().join("session-001/generated/demo-skill")).unwrap();

    let err = managed_skill_dir_from_session(temp.path(), "session-001", "../demo").unwrap_err();

    assert!(err.contains("package name"), "unexpected error: {err}");
}

#[test]
fn export_skill_package_writes_tar_gz_to_managed_exports_dir() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let exports_root = temp.path().join("exports");
    let session_dir = sessions_root.join("session-001");
    let skill_dir = sessions_root
        .join("session-001")
        .join("generated")
        .join("demo-skill");
    fs::create_dir_all(skill_dir.join("references")).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "# Demo\n").unwrap();
    fs::write(skill_dir.join(".DS_Store"), "macos metadata").unwrap();
    fs::write(skill_dir.join("references/task-model.json"), "{}").unwrap();
    fs::write(
        session_dir.join("generated/generation-report.json"),
        r#"{"status":"succeeded"}"#,
    )
    .unwrap();
    fs::write(
        session_dir.join("verification.json"),
        r#"{"status":"passed"}"#,
    )
    .unwrap();

    let archive =
        export_skill_package(&sessions_root, &exports_root, "session-001", "demo-skill").unwrap();

    assert_eq!(
        archive,
        exports_root
            .canonicalize()
            .unwrap()
            .join("session-001-demo-skill.tar.gz")
    );
    assert!(archive.is_file());

    let entries = list_tar_gz_entries(&archive);
    assert!(
        entries.contains(&"demo-skill/SKILL.md".to_string()),
        "{entries:?}"
    );
    assert!(
        entries.contains(&"demo-skill/references/task-model.json".to_string()),
        "{entries:?}"
    );
    assert!(
        entries.contains(&"_mimic-export/manifest.json".to_string()),
        "{entries:?}"
    );
    assert!(
        entries.contains(&"_mimic-export/generation-report.json".to_string()),
        "{entries:?}"
    );
    assert!(
        entries.contains(&"_mimic-export/verification.json".to_string()),
        "{entries:?}"
    );
    assert!(
        !entries.contains(&"demo-skill/.DS_Store".to_string()),
        "{entries:?}"
    );
}

#[test]
fn export_skill_package_includes_migration_metadata_and_reports() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let exports_root = temp.path().join("exports");
    write_history_session(
        &sessions_root,
        "session-a",
        "整理浏览器资料",
        "browser-skill",
    );

    let archive =
        export_skill_package(&sessions_root, &exports_root, "session-a", "browser-skill").unwrap();

    let entries = list_tar_gz_entries(&archive);
    assert!(
        entries.contains(&"_mimic-export/manifest.json".to_string()),
        "{entries:?}"
    );
    assert!(
        entries.contains(&"_mimic-export/generation-report.json".to_string()),
        "{entries:?}"
    );
    assert!(
        entries.contains(&"_mimic-export/verification.json".to_string()),
        "{entries:?}"
    );
    let manifest = read_tar_gz_entry_json(&archive, "_mimic-export/manifest.json");
    assert_eq!(manifest["schemaVersion"], 1);
    assert_eq!(manifest["exportedBy"], "mimic");
    assert_eq!(manifest["archiveFormat"], "tar.gz");
    assert_eq!(manifest["sessionId"], "session-a");
    assert_eq!(manifest["packageName"], "browser-skill");
    assert_eq!(manifest["packageRoot"], "browser-skill");
    assert_eq!(
        manifest["includedReports"],
        serde_json::json!({
            "generationReport": true,
            "verification": true
        })
    );
}

#[test]
fn export_skill_package_excludes_sensitive_and_temporary_files() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let exports_root = temp.path().join("exports");
    let skill_dir = sessions_root
        .join("session-001")
        .join("generated")
        .join("demo-skill");
    fs::create_dir_all(skill_dir.join("tmp")).unwrap();
    fs::create_dir_all(skill_dir.join(".git")).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "# Demo\n").unwrap();
    fs::write(skill_dir.join(".env"), "API_KEY=secret").unwrap();
    fs::write(skill_dir.join("notes.tmp"), "scratch").unwrap();
    fs::write(skill_dir.join("tmp/cache.txt"), "cache").unwrap();
    fs::write(skill_dir.join(".DS_Store"), "finder").unwrap();
    fs::write(skill_dir.join(".git/config"), "repo").unwrap();

    let archive =
        export_skill_package(&sessions_root, &exports_root, "session-001", "demo-skill").unwrap();

    let entries = list_tar_gz_entries(&archive);
    assert!(entries.contains(&"demo-skill/SKILL.md".to_string()));
    assert!(
        !entries.contains(&"demo-skill/.env".to_string()),
        "{entries:?}"
    );
    assert!(
        !entries.contains(&"demo-skill/notes.tmp".to_string()),
        "{entries:?}"
    );
    assert!(
        !entries.contains(&"demo-skill/tmp/cache.txt".to_string()),
        "{entries:?}"
    );
    assert!(
        !entries.contains(&"demo-skill/.DS_Store".to_string()),
        "{entries:?}"
    );
    assert!(
        !entries.contains(&"demo-skill/.git/config".to_string()),
        "{entries:?}"
    );
}

#[test]
fn export_skill_package_rejects_paths_outside_managed_session() {
    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let exports_root = temp.path().join("exports");
    let outside = temp.path().join("outside").join("demo-skill");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("SKILL.md"), "# Secret\n").unwrap();

    let err = export_skill_package(&sessions_root, &exports_root, "../outside", "demo-skill")
        .unwrap_err();

    assert!(err.contains("session id"), "unexpected error: {err}");
    assert!(!exports_root.join("outside-demo-skill.tar.gz").exists());
}

#[cfg(unix)]
#[test]
fn export_skill_package_rejects_symlink_entries() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let sessions_root = temp.path().join("sessions");
    let exports_root = temp.path().join("exports");
    let skill_dir = sessions_root
        .join("session-001")
        .join("generated")
        .join("demo-skill");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(temp.path().join("secret.txt"), "secret").unwrap();
    symlink(temp.path().join("secret.txt"), skill_dir.join("SKILL.md")).unwrap();

    let err = export_skill_package(&sessions_root, &exports_root, "session-001", "demo-skill")
        .unwrap_err();

    assert!(err.contains("symlink"), "unexpected error: {err}");
    assert!(!exports_root.join("session-001-demo-skill.tar.gz").exists());
}

#[test]
fn managed_export_archive_path_uses_safe_session_and_package_names() {
    let temp = tempdir().unwrap();
    let exports_root = temp.path().join("exports");
    fs::create_dir_all(&exports_root).unwrap();

    let archive = managed_export_archive_path(&exports_root, "session-001", "demo-skill").unwrap();

    assert_eq!(
        archive,
        exports_root
            .canonicalize()
            .unwrap()
            .join("session-001-demo-skill.tar.gz")
    );

    let err = managed_export_archive_path(&exports_root, "../escape", "demo-skill").unwrap_err();
    assert!(err.contains("session id"), "unexpected error: {err}");

    let err = managed_export_archive_path(&exports_root, "session-001", "../demo").unwrap_err();
    assert!(err.contains("package name"), "unexpected error: {err}");
}

#[test]
fn delete_session_artifacts_removes_existing_session_and_is_idempotent() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session-001");
    fs::create_dir_all(session_dir.join("skill-package/demo-skill")).unwrap();
    fs::write(session_dir.join("source-video.mov"), b"video").unwrap();
    fs::write(
        session_dir.join("skill-package/demo-skill/SKILL.md"),
        "# Demo",
    )
    .unwrap();

    delete_session_artifacts(temp.path(), "session-001").unwrap();
    assert!(!session_dir.exists());

    delete_session_artifacts(temp.path(), "session-001").unwrap();
}

#[test]
fn delete_session_artifacts_rejects_unsafe_session_id() {
    let temp = tempdir().unwrap();

    let err = delete_session_artifacts(temp.path(), "../escape").unwrap_err();

    assert!(err.contains("session id"), "unexpected error: {err}");
}

#[cfg(unix)]
#[test]
fn delete_session_artifacts_rejects_symlink_session_dir() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    symlink(outside.path(), temp.path().join("session-001")).unwrap();

    let err = delete_session_artifacts(temp.path(), "session-001").unwrap_err();

    assert!(err.contains("session directory"), "unexpected error: {err}");
    assert!(outside.path().exists());
}

#[test]
fn list_managed_sessions_reads_multiple_session_json_files_and_artifact_index() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    write_history_session(temp.path(), "session-b", "生成会议纪要", "meeting-skill");
    set_history_session_updated_at(temp.path(), "session-b", "2026-06-01T00:06:00.000Z");
    fs::create_dir_all(temp.path().join("scratch-without-session-json")).unwrap();

    let sessions = list_managed_sessions(temp.path()).unwrap();

    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].session["id"], "session-b");
    assert_eq!(
        sessions[0].artifacts.skill_package.name.as_deref(),
        Some("meeting-skill")
    );
    assert!(sessions[0].artifacts.trace);
    assert!(sessions[0].artifacts.task_model);
    assert!(sessions[0].artifacts.capability_plan);
    assert!(sessions[0].artifacts.generation_report);
    assert!(sessions[0].artifacts.verification);
    assert_eq!(sessions[1].session["id"], "session-a");
}

#[test]
fn list_managed_sessions_applies_limit_after_stable_sorting() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-b", "任务 B", "skill-b");
    write_history_session(temp.path(), "session-a", "任务 A", "skill-a");
    write_history_session(temp.path(), "session-c", "任务 C", "skill-c");
    for session_id in ["session-a", "session-b", "session-c"] {
        let session_path = temp.path().join(session_id).join("session.json");
        let mut session: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&session_path).unwrap()).unwrap();
        session["updatedAt"] = serde_json::json!("2026-06-01T00:05:00.000Z");
        fs::write(session_path, serde_json::to_string(&session).unwrap()).unwrap();
    }

    let sessions = list_managed_sessions_with_limit(temp.path(), 2).unwrap();

    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].session["id"], "session-a");
    assert_eq!(sessions[1].session["id"], "session-b");
}

#[test]
fn list_managed_sessions_page_applies_offset_after_stable_sorting() {
    let temp = tempdir().unwrap();
    for session_id in ["session-a", "session-b", "session-c", "session-d"] {
        write_history_session(temp.path(), session_id, "分页历史", "browser-skill");
        let session_path = temp.path().join(session_id).join("session.json");
        let mut session: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&session_path).unwrap()).unwrap();
        session["updatedAt"] = serde_json::json!("2026-06-01T00:05:00.000Z");
        fs::write(session_path, serde_json::to_string(&session).unwrap()).unwrap();
    }

    let sessions = list_managed_sessions_page(temp.path(), 1, 2).unwrap();

    assert_eq!(
        sessions
            .iter()
            .map(|entry| entry.session["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["session-b", "session-c"]
    );
}

#[test]
fn list_managed_sessions_ignores_session_json_id_mismatch_and_duplicate_forgery() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    write_history_session(temp.path(), "session-b", "生成会议纪要", "meeting-skill");
    fs::write(
        temp.path().join("session-b/session.json"),
        fs::read_to_string(temp.path().join("session-a/session.json")).unwrap(),
    )
    .unwrap();

    let sessions = list_managed_sessions(temp.path()).unwrap();

    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].session["id"], "session-a");
}

#[test]
fn load_managed_session_artifacts_rejects_session_json_id_mismatch() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    let mut session_json: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(temp.path().join("session-a/session.json")).unwrap(),
    )
    .unwrap();
    session_json["id"] = serde_json::json!("other-session");
    fs::write(
        temp.path().join("session-a/session.json"),
        serde_json::to_string(&session_json).unwrap(),
    )
    .unwrap();

    let err = load_managed_session_artifacts(temp.path(), "session-a").unwrap_err();

    assert!(
        err.contains("session id mismatch"),
        "unexpected error: {err}"
    );
}

#[test]
fn load_managed_session_artifacts_reads_history_payload_and_skill_files() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");

    let loaded = load_managed_session_artifacts(temp.path(), "session-a").unwrap();

    assert_eq!(loaded.session["id"], "session-a");
    assert_eq!(loaded.task_model.unwrap()["goal"], "整理浏览器资料");
    assert_eq!(
        loaded.capability_plan.unwrap()["taskGoal"],
        "整理浏览器资料"
    );
    assert_eq!(loaded.trace_events.unwrap()[0]["summary"], "打开资料页");
    assert_eq!(loaded.generation_report.unwrap()["status"], "succeeded");
    assert_eq!(loaded.skill_package.as_ref().unwrap().name, "browser-skill");
    assert_eq!(loaded.skill_package.unwrap().files[0].path, "SKILL.md");
}

#[test]
fn load_managed_session_artifacts_tolerates_corrupt_optional_json_artifacts() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    fs::write(temp.path().join("session-a/task-model.json"), "{not-json").unwrap();
    fs::write(
        temp.path().join("session-a/verification.json"),
        "{also-not-json",
    )
    .unwrap();

    let loaded = load_managed_session_artifacts(temp.path(), "session-a").unwrap();

    assert_eq!(loaded.session["id"], "session-a");
    assert!(loaded.task_model.is_none());
    assert!(loaded.verification.is_none());
    assert!(loaded.capability_plan.is_some());
    assert!(loaded.skill_package.is_some());
}

#[test]
fn history_json_artifacts_reject_oversized_files() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    fs::write(
        temp.path().join("session-a/task-model.json"),
        " ".repeat(1024 * 1024 + 1),
    )
    .unwrap();

    let err = load_managed_session_artifacts(temp.path(), "session-a").unwrap_err();

    assert!(err.contains("too large"), "unexpected error: {err}");
}

#[test]
fn history_skill_preview_returns_none_for_oversized_files() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    fs::write(
        temp.path()
            .join("session-a/generated/browser-skill/SKILL.md"),
        "x".repeat(512 * 1024 + 1),
    )
    .unwrap();

    let loaded = load_managed_session_artifacts(temp.path(), "session-a").unwrap();

    assert_eq!(loaded.session["id"], "session-a");
    assert!(loaded.task_model.is_some());
    assert!(loaded.skill_package.is_none());
}

#[test]
fn history_skill_preview_returns_none_for_too_many_files() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    let refs_dir = temp
        .path()
        .join("session-a/generated/browser-skill/references/many");
    fs::create_dir_all(&refs_dir).unwrap();
    for index in 0..130 {
        fs::write(refs_dir.join(format!("{index}.md")), "# ref\n").unwrap();
    }

    let loaded = load_managed_session_artifacts(temp.path(), "session-a").unwrap();

    assert_eq!(loaded.session["id"], "session-a");
    assert!(loaded.skill_package.is_none());
}

#[test]
fn deleted_session_is_not_listed_or_loadable() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");

    delete_session_artifacts(temp.path(), "session-a").unwrap();

    assert!(list_managed_sessions(temp.path()).unwrap().is_empty());
    let err = load_managed_session_artifacts(temp.path(), "session-a").unwrap_err();
    assert!(err.contains("session directory"), "unexpected error: {err}");
}

#[test]
fn save_session_verification_result_writes_managed_verification_json() {
    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    let verification = serde_json::json!({
        "id": "verification-new",
        "status": "passed",
        "message": "结构检查通过"
    });

    let path = save_session_verification_result(temp.path(), "session-a", &verification).unwrap();

    assert_eq!(
        path,
        temp.path()
            .join("session-a/verification.json")
            .canonicalize()
            .unwrap_or(temp.path().join("session-a/verification.json"))
    );
    let saved: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(temp.path().join("session-a/verification.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved["id"], "verification-new");
    assert_eq!(saved["status"], "passed");
}

struct Task21MockCommandRunner {
    outputs: std::collections::BTreeMap<String, CommandVersionResult>,
}

impl CommandRunner for Task21MockCommandRunner {
    fn version(
        &self,
        command: &str,
        path: &Path,
        args: &[&str],
        _timeout: Duration,
    ) -> CommandVersionResult {
        self.outputs
            .get(&format!("{command} {} {}", path.display(), args.join(" ")))
            .cloned()
            .unwrap_or(CommandVersionResult::Failed(
                "unexpected command".to_string(),
            ))
    }
}

#[test]
fn capability_discovery_scans_only_allowlisted_path_commands() {
    let temp = tempdir().unwrap();
    let bin = temp.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("npm"), "#!/bin/sh\n").unwrap();
    fs::write(bin.join("rm"), "#!/bin/sh\n").unwrap();

    let runner = Task21MockCommandRunner {
        outputs: [(
            format!(
                "npm {} --version",
                bin.join("npm").canonicalize().unwrap().display()
            ),
            CommandVersionResult::Version("10.8.1".to_string()),
        )]
        .into_iter()
        .collect(),
    };

    let resources = discover_cli_resources_from_path(
        &format!("{}", bin.display()),
        &["npm".to_string(), "rm".to_string()],
        &runner,
        Duration::from_millis(50),
    )
    .unwrap();

    assert_eq!(resources.len(), 1);
    assert_eq!(resources[0].name, "npm");
    assert_eq!(resources[0].source, "PATH:npm");
    assert_eq!(resources[0].version.as_deref(), Some("10.8.1"));
    assert!(resources[0].verification.contains("--version"));
    assert!(!resources.iter().any(|resource| resource.name == "rm"));
}

#[test]
fn capability_discovery_records_timeout_without_executing_untrusted_version_commands() {
    let temp = tempdir().unwrap();
    let bin = temp.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("python3"), "#!/bin/sh\n").unwrap();

    let runner = Task21MockCommandRunner {
        outputs: [(
            format!(
                "python3 {} --version",
                bin.join("python3").canonicalize().unwrap().display()
            ),
            CommandVersionResult::TimedOut,
        )]
        .into_iter()
        .collect(),
    };

    let resources = discover_cli_resources_from_path(
        &format!("{}", bin.display()),
        &["python3".to_string()],
        &runner,
        Duration::from_millis(1),
    )
    .unwrap();

    assert_eq!(resources[0].name, "python3");
    assert_eq!(resources[0].version.as_deref(), Some("unknown"));
    assert!(resources[0].verification.contains("timed out"));
}

#[test]
fn capability_discovery_version_probe_uses_canonical_candidate_path() {
    let temp = tempdir().unwrap();
    let safe_bin = temp.path().join("safe-bin");
    let unsafe_bin = temp.path().join("unsafe-bin");
    fs::create_dir_all(&safe_bin).unwrap();
    fs::create_dir_all(&unsafe_bin).unwrap();
    fs::write(safe_bin.join("npm"), "#!/bin/sh\n").unwrap();
    fs::write(unsafe_bin.join("npm"), "#!/bin/sh\n").unwrap();

    let runner = Task21MockCommandRunner {
        outputs: [(
            format!(
                "npm {} --version",
                safe_bin.join("npm").canonicalize().unwrap().display()
            ),
            CommandVersionResult::Version("safe-npm".to_string()),
        )]
        .into_iter()
        .collect(),
    };

    let resources = discover_cli_resources_from_path(
        &format!("{}:{}", safe_bin.display(), unsafe_bin.display()),
        &["npm".to_string()],
        &runner,
        Duration::from_millis(50),
    )
    .unwrap();

    assert_eq!(resources[0].version.as_deref(), Some("safe-npm"));
}

#[cfg(unix)]
#[test]
fn capability_discovery_rejects_symlinked_skills_and_limits_skill_summary_size() {
    let temp = tempdir().unwrap();
    let skills_root = temp.path().join(".codex/skills");
    fs::create_dir_all(skills_root.join("safe-skill")).unwrap();
    fs::write(
        skills_root.join("safe-skill/SKILL.md"),
        format!(
            "---\nname: safe-skill\ndescription: {}\n---\n",
            "x".repeat(20_000)
        ),
    )
    .unwrap();
    fs::write(temp.path().join("secret.md"), "secret").unwrap();
    symlink(
        temp.path().join("secret.md"),
        skills_root.join("linked-skill"),
    )
    .unwrap();

    let resources = scan_skill_roots(&[skills_root]).unwrap();

    assert_eq!(resources.len(), 1);
    assert_eq!(resources[0].name, "safe-skill");
    assert_eq!(resources[0].source, "skill:safe-skill");
    assert!(resources[0]
        .risks
        .iter()
        .any(|risk| risk.contains("summary truncated")));
    assert!(!resources
        .iter()
        .any(|resource| resource.name == "linked-skill"));
}

#[test]
fn capability_discovery_uses_safe_roots_and_reports_mcp_summary() {
    let temp = tempdir().unwrap();
    let home = temp.path().join("home");
    let project = temp.path().join("project");
    fs::create_dir_all(home.join(".codex")).unwrap();
    fs::create_dir_all(project.join(".agents/skills/demo")).unwrap();
    fs::write(
        project.join(".agents/skills/demo/SKILL.md"),
        "---\nname: demo\ndescription: Demo skill\n---\n",
    )
    .unwrap();
    fs::write(
        home.join(".codex/mcp.json"),
        r#"{"mcpServers":{"filesystem":{"command":"node","args":["server.js"],"env":{"TOKEN":"secret"}}}}"#,
    )
    .unwrap();
    let bin = temp.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::write(bin.join("node"), "#!/bin/sh\n").unwrap();

    let runner = Task21MockCommandRunner {
        outputs: [(
            format!(
                "node {} --version",
                bin.join("node").canonicalize().unwrap().display()
            ),
            CommandVersionResult::Version("v22.0.0".to_string()),
        )]
        .into_iter()
        .collect(),
    };

    let report = discover_capabilities_from_roots(
        CapabilityDiscoveryOptions {
            path_env: format!("{}", bin.display()),
            home_dir: home,
            project_dir: project,
            task_related_commands: vec!["node".to_string()],
        },
        &runner,
    )
    .unwrap();

    assert!(report
        .resources
        .iter()
        .any(|resource| resource.name == "node"));
    let mcp = report
        .resources
        .iter()
        .find(|resource| resource.name == "filesystem")
        .unwrap();
    assert_eq!(mcp.kind, "mcp");
    assert_eq!(mcp.source, "mcp:~/.codex/mcp.json#filesystem");
    assert!(!mcp.source.contains("secret"));
    assert!(!serde_json::to_string(&report)
        .unwrap()
        .contains(temp.path().to_str().unwrap()));
    assert!(mcp.permission_needs.iter().any(|need| need.contains("MCP")));
    assert!(report
        .resources
        .iter()
        .any(|resource| resource.name == "demo"));
    assert!(report
        .resources
        .iter()
        .any(|resource| resource.kind == "remote_suggestion"
            && resource.authorization_state == "required"));
}

#[test]
fn capability_discovery_scans_project_sdk_files_with_size_and_symlink_boundaries() {
    let temp = tempdir().unwrap();
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(
        project.join("package.json"),
        r#"{"scripts":{"test":"vitest --run"},"dependencies":{"@tauri-apps/api":"2.0.0"},"devDependencies":{"vitest":"3.2.4"}}"#,
    )
    .unwrap();
    fs::write(
        project.join("pyproject.toml"),
        "[project]\ndependencies = [\"pydantic\"]\n",
    )
    .unwrap();
    fs::write(
        project.join("Cargo.toml"),
        "[dependencies]\nserde = \"1\"\n",
    )
    .unwrap();

    let resources = scan_project_sdk_resources(&project).unwrap();

    assert!(resources
        .iter()
        .any(|resource| resource.name == "npm package @tauri-apps/api"));
    assert!(resources
        .iter()
        .any(|resource| resource.name == "python package pydantic"));
    assert!(resources
        .iter()
        .any(|resource| resource.name == "rust crate serde"));
    assert!(resources
        .iter()
        .all(|resource| resource.source.starts_with("project:")));
}

#[cfg(unix)]
#[test]
fn capability_discovery_rejects_symlinked_or_oversized_project_sdk_files() {
    let temp = tempdir().unwrap();
    let project = temp.path().join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(temp.path().join("outside-package.json"), "{}").unwrap();
    symlink(
        temp.path().join("outside-package.json"),
        project.join("package.json"),
    )
    .unwrap();
    fs::write(project.join("pyproject.toml"), "x".repeat(200_000)).unwrap();

    let resources = scan_project_sdk_resources(&project).unwrap();

    assert!(resources.is_empty());
}

#[cfg(unix)]
#[test]
fn history_json_artifacts_reject_symlink_files() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    fs::remove_file(temp.path().join("session-a/session.json")).unwrap();
    symlink(
        temp.path().join("outside-session.json"),
        temp.path().join("session-a/session.json"),
    )
    .unwrap();
    fs::write(temp.path().join("outside-session.json"), "{}").unwrap();

    let err = load_managed_session_artifacts(temp.path(), "session-a").unwrap_err();

    assert!(err.contains("symlink"), "unexpected error: {err}");
}

#[cfg(unix)]
#[test]
fn save_session_verification_result_rejects_symlink_verification_json() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    write_history_session(temp.path(), "session-a", "整理浏览器资料", "browser-skill");
    fs::remove_file(temp.path().join("session-a/verification.json")).unwrap();
    fs::write(temp.path().join("outside-verification.json"), "{}").unwrap();
    symlink(
        temp.path().join("outside-verification.json"),
        temp.path().join("session-a/verification.json"),
    )
    .unwrap();

    let err = save_session_verification_result(
        temp.path(),
        "session-a",
        &serde_json::json!({"status":"passed"}),
    )
    .unwrap_err();

    assert!(err.contains("symlink"), "unexpected error: {err}");
    let outside = fs::read_to_string(temp.path().join("outside-verification.json")).unwrap();
    assert_eq!(outside, "{}");
}

#[test]
fn generate_skill_fake_cli_success_reads_report() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "success-cli.sh",
        r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{"path":"SKILL.md","bytes":8}]}
JSON
"##,
    );

    let report_path = temp.path().join("out/generation-report.json");
    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(report_path.clone()),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(
        result.report_path,
        report_path.to_string_lossy().to_string()
    );
    assert!(result.skill_package_dir.ends_with("generated-skill"));
    assert_eq!(result.files[0].path, "SKILL.md");
}

#[test]
fn generate_skill_uses_python_core_generate_skill_subcommand() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let argv_path = temp.path().join("argv.txt");
    let fake_cli = write_fake_cli(
        temp.path(),
        "python-core-generate-skill-cli.sh",
        &format!(
            r##"#!/bin/sh
printf '%s\n' "$@" > "{}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{{"path":"SKILL.md","bytes":8}}]}}
JSON
"##,
            argv_path.display()
        ),
    );

    generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: vec!["-m".to_string(), "mimic_core".to_string()],
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap();

    let argv = fs::read_to_string(argv_path).unwrap();
    assert!(argv.contains("-m\nmimic_core\ngenerate-skill\n"));
    assert!(argv.contains("--session-dir\n"));
    assert!(argv.contains("--output-dir\n"));
    assert!(argv.contains("--report-path\n"));
}

#[test]
fn generate_skill_fake_cli_reads_task10_report_file_shapes() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "task10-report-cli.sh",
        r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --session-dir) session_dir="$2"; shift 2 ;;
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test -n "$session_dir" || exit 12
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{"path":"SKILL.md","bytes":8,"contentPreview":"# Skill\n"},"references/task-model.json"],"checks":[{"name":"skill_frontmatter","status":"passed","message":"ok"}],"inputSummary":["task-model.json","capability-plan.json"],"agentRequest":{"requiredSkill":"skill-creator"}}
JSON
"##,
    );

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(
        result
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>(),
        vec!["SKILL.md", "references/task-model.json"]
    );
    assert_eq!(
        result.files[0].content_preview.as_deref(),
        Some("# Skill\n")
    );
    assert_eq!(result.report.input_summary[0], "task-model.json");
    assert_eq!(
        result.report.agent_request.unwrap()["requiredSkill"],
        "skill-creator"
    );
}

#[test]
fn generate_skill_passes_runtime_config_and_returns_stdio_summaries() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_runtime = temp.path().join("fake-agent-runtime");
    fs::write(&fake_runtime, "#!/bin/sh\nexit 0\n").unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "runtime-config-cli.sh",
        r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --runtime) runtime="$2"; shift 2 ;;
    --runtime-config) runtime_config="$2"; shift 2 ;;
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test "$runtime" = "agent" || exit 13
test -f "$runtime_config" || exit 14
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{"path":"SKILL.md","bytes":8}],"runtime":{"mode":"agent","label":"External Agent runtime"}}
JSON
echo "python stdout with sk-live-1234567890"
echo "python stderr with password=secret" >&2
"##,
    );

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: Some(AgentRuntimeConfig {
                mode: "agent".to_string(),
                command: vec![fake_runtime.to_string_lossy().to_string()],
                model_config: serde_json::Value::Null,
                workspace: None,
                skills: Vec::new(),
                skill_roots: Vec::new(),
                required_skill: None,
                timeout_seconds: 99,
            }),
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(result.report.runtime.unwrap()["mode"], "agent");
    assert_eq!(
        result.report.stdout_summary.as_deref(),
        Some("python stdout with [REDACTED]")
    );
    assert_eq!(
        result.report.stderr_summary.as_deref(),
        Some("python stderr with password=[REDACTED]")
    );
}

#[test]
fn agent_model_config_artifact_redacts_secret_fields_before_persisting() {
    let redacted = redact_agent_model_config_for_artifact(&serde_json::json!({
        "provider": "anthropic",
        "model": "claude-skill-writer",
        "apiKey": "sk-live-secret-value",
        "authorization": "Bearer sk-authorization-secret",
        "authHeader": "Bearer sk-auth-header-secret",
        "auth": "token ghp_auth_secret_value",
        "notes": "Use Authorization: Bearer sk-inline-secret and backup key github_pat_inline_secret_value",
        "providerNotes": "Groq gsk_provider_secret HuggingFace hf_provider_secret npm npm_provider_secret GitLab glpat-provider-secret AWS AKIAABCDEFGHIJKLMNOP",
        "nested": {
            "refreshToken": "refresh-secret",
            "password": "plain-password",
            "apiKeyRef": "mimic://agent-model-config/api-key",
            "api_key_ref": "mimic://agent-model-config/api-key",
            "headers": {
                "Authorization": "Bearer sk-nested-header-secret",
                "x-provider-note": "fallback sk-provider-secret"
            }
        }
    }));

    assert_eq!(redacted["provider"], "anthropic");
    assert_eq!(redacted["apiKey"], "[REDACTED]");
    assert_eq!(redacted["authorization"], "[REDACTED]");
    assert_eq!(redacted["authHeader"], "[REDACTED]");
    assert_eq!(redacted["auth"], "[REDACTED]");
    assert_eq!(redacted["nested"]["refreshToken"], "[REDACTED]");
    assert_eq!(redacted["nested"]["password"], "[REDACTED]");
    assert_eq!(
        redacted["nested"]["apiKeyRef"],
        "mimic://agent-model-config/api-key"
    );
    assert_eq!(
        redacted["nested"]["api_key_ref"],
        "mimic://agent-model-config/api-key"
    );
    assert_eq!(redacted["nested"]["headers"]["Authorization"], "[REDACTED]");
    assert!(!redacted.to_string().contains("sk-live-secret-value"));
    assert!(!redacted.to_string().contains("sk-authorization-secret"));
    assert!(!redacted.to_string().contains("sk-auth-header-secret"));
    assert!(!redacted.to_string().contains("ghp_auth_secret_value"));
    assert!(!redacted.to_string().contains("sk-inline-secret"));
    assert!(!redacted
        .to_string()
        .contains("github_pat_inline_secret_value"));
    assert!(!redacted.to_string().contains("gsk_provider_secret"));
    assert!(!redacted.to_string().contains("hf_provider_secret"));
    assert!(!redacted.to_string().contains("npm_provider_secret"));
    assert!(!redacted.to_string().contains("glpat-provider-secret"));
    assert!(!redacted.to_string().contains("AKIAABCDEFGHIJKLMNOP"));
    assert!(!redacted.to_string().contains("sk-nested-header-secret"));
    assert!(!redacted.to_string().contains("sk-provider-secret"));
    assert!(!redacted.to_string().contains("refresh-secret"));
    assert!(!redacted.to_string().contains("plain-password"));
}

#[test]
fn generate_skill_passes_deepagent_runtime_config_without_command() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let skill_root = temp.path().join("skills");
    fs::create_dir_all(skill_root.join("skill-creator")).unwrap();
    fs::write(
        skill_root.join("skill-creator/SKILL.md"),
        "---\nname: skill-creator\n---\n",
    )
    .unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "deepagent-runtime-config-cli.sh",
        r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --runtime) runtime="$2"; shift 2 ;;
    --runtime-config) runtime_config="$2"; shift 2 ;;
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test "$runtime" = "deepagent" || exit 13
test -f "$runtime_config" || exit 14
grep -q '"mode": "deepagent"' "$runtime_config" || exit 15
grep -q '"skillRoots"' "$runtime_config" || exit 16
grep -q '"modelConfig"' "$runtime_config" || exit 17
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{"path":"SKILL.md","bytes":8}],"runtime":{"mode":"deepagent","label":"openjiuwen DeepAgent runtime","requiredSkill":"skill-creator"}}
JSON
"##,
    );

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: Some(AgentRuntimeConfig {
                mode: "deepagent".to_string(),
                command: Vec::new(),
                model_config: serde_json::json!({"provider":"anthropic","model":"claude-skill-writer"}),
                workspace: None,
                skills: Vec::new(),
                skill_roots: vec![skill_root.to_string_lossy().to_string()],
                required_skill: Some("skill-creator".to_string()),
                timeout_seconds: 99,
            }),
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(result.report.runtime.unwrap()["mode"], "deepagent");
}

#[test]
fn generate_skill_input_model_config_becomes_deepagent_runtime_config_env_secret() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    std::env::set_var(
        "MIMIC_AGENT_MODEL_CONFIG_API_KEY",
        "sk-ui-agent-secret-value",
    );
    let runtime_snapshot_path = temp.path().join("runtime-config.json");
    let env_snapshot_path = temp.path().join("agent-model-key-env.txt");
    let fake_cli = write_fake_cli(
        temp.path(),
        "deepagent-ui-model-config-cli.sh",
        &format!(
            r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --runtime) runtime="$2"; shift 2 ;;
    --runtime-config) runtime_config="$2"; shift 2 ;;
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test "$runtime" = "deepagent" || exit 13
test -f "$runtime_config" || exit 14
cp "$runtime_config" "{}"
printf '%s' "$MIMIC_AGENT_MODEL_CONFIG_API_KEY" > "{}"
grep -q '"mode": "deepagent"' "$runtime_config" || exit 15
grep -q '"modelConfig"' "$runtime_config" || exit 16
grep -q '"provider": "anthropic"' "$runtime_config" || exit 17
grep -q '"model": "claude-skill-writer-ui"' "$runtime_config" || exit 18
grep -q '"apiKeyRef": "mimic://agent-model-config/api-key"' "$runtime_config" || exit 19
if grep -q 'sk-ui-agent-secret-value' "$runtime_config"; then exit 20; fi
if grep -q '"apiKey"' "$runtime_config"; then exit 21; fi
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{{"path":"SKILL.md","bytes":8}}],"runtime":{{"mode":"deepagent","label":"openjiuwen DeepAgent runtime","requiredSkill":"skill-creator"}}}}
JSON
"##,
            runtime_snapshot_path.display(),
            env_snapshot_path.display()
        ),
    );
    let input = GenerateSkillCommandInput {
        session_id: "session".to_string(),
        task_model: serde_json::json!({"goal":"Archive browser research"}),
        capability_plan: serde_json::json!({"selectedCandidateId":"candidate-001"}),
        agent_model_config: Some(serde_json::json!({
            "provider": "anthropic",
            "model": "claude-skill-writer-ui",
            "apiKeyRef": "mimic://agent-model-config/api-key"
        })),
        authorization_summary: None,
        verification_strategy: None,
        trace_summary: None,
    };
    let (runtime_config, env) =
        runtime_config_for_generation_input(None, input.agent_model_config.as_ref());

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config,
            env,
        },
    )
    .unwrap();
    std::env::remove_var("MIMIC_AGENT_MODEL_CONFIG_API_KEY");

    assert_eq!(result.report.runtime.unwrap()["mode"], "deepagent");
    let runtime_snapshot = fs::read_to_string(runtime_snapshot_path).unwrap();
    assert!(runtime_snapshot.contains("claude-skill-writer-ui"));
    assert!(!runtime_snapshot.contains("sk-ui-agent-secret-value"));
    assert!(!runtime_snapshot.contains("\"apiKey\""));
    assert_eq!(
        fs::read_to_string(env_snapshot_path).unwrap(),
        "sk-ui-agent-secret-value"
    );
}

#[test]
fn analyze_video_uses_fixed_python_core_argv_and_returns_workflow_report() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    fs::write(session_dir.join("source-video.mov"), "video").unwrap();
    let argv_path = temp.path().join("argv.txt");
    let config_snapshot_path = temp.path().join("video-config.json");
    let env_snapshot_path = temp.path().join("model-key-env.txt");
    let fake_cli = write_fake_cli(
        temp.path(),
        "analyze-video-cli.sh",
        &format!(
            r##"#!/bin/sh
printf '%s\n' "$@" > "{}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --session-dir) session_dir="$2"; shift 2 ;;
    --config-path) config_path="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test -d "$session_dir" || exit 11
test -f "$config_path" || exit 12
cp "$config_path" "{}"
printf '%s' "$MIMIC_MODEL_CONFIG_API_KEY" > "{}"
cat > "$session_dir/trace.json" <<JSON
[{{"id":"trace-1","timestampMs":0,"kind":"video-frame","summary":"Python analyzed video","evidence":[{{"source":"video","summary":"frame"}}],"sensitivity":"normal"}}]
JSON
cat > "$session_dir/task-model.json" <<JSON
{{"id":"task-1","goal":"Review workflow","inputs":["video"],"outputs":["workflow"],"preconditions":["authorized"],"keyActions":["review"],"workflow":["open app","finish task"],"ignoredActions":[],"evidence":["trace-1"],"confidence":0.84}}
JSON
cat > "$report_path" <<JSON
{{"status":"succeeded","artifacts":{{"tracePath":"$session_dir/trace.json","taskModelPath":"$session_dir/task-model.json"}}}}
JSON
"##,
            argv_path.display(),
            config_snapshot_path.display(),
            env_snapshot_path.display()
        ),
    );
    register_model_secret("mimic://model-config/api-key", "sk-analysis-secret-value").unwrap();

    let result = analyze_video_with_config(
        &PythonCoreProcessConfig {
            executable: fake_cli,
            args: vec!["-m".to_string(), "mimic_core".to_string()],
        },
        &AnalyzeVideoRequest {
            session_id: "session".to_string(),
            session_dir: session_dir.clone(),
            video_path: session_dir.join("source-video.mov"),
            video_source_kind: "recording".to_string(),
            goal_description: "Review workflow".to_string(),
            model_config: serde_json::json!({
                "provider":"gemini",
                "model":"gemini-2.5-flash",
                "apiKeyRef": "mimic://model-config/api-key"
            }),
            report_path: Some(session_dir.join("video-analysis-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            timeout_seconds: 30,
        },
    )
    .unwrap();

    let argv = fs::read_to_string(argv_path).unwrap();
    assert!(argv.contains("-m\nmimic_core\nanalyze-video\n"));
    assert!(argv.contains("--session-dir\n"));
    assert!(argv.contains("--config-path\n"));
    assert!(argv.contains("--report-path\n"));
    let config_snapshot = fs::read_to_string(config_snapshot_path).unwrap();
    assert!(!config_snapshot.contains("sk-analysis-secret-value"));
    assert!(!config_snapshot.contains("\"apiKey\""));
    assert!(config_snapshot.contains("mimic://model-config/api-key"));
    assert_eq!(
        fs::read_to_string(env_snapshot_path).unwrap(),
        "sk-analysis-secret-value"
    );
    assert_eq!(result.task["workflow"][0], "open app");
    assert_eq!(result.trace_events[0]["summary"], "Python analyzed video");
    register_model_secret("mimic://model-config/api-key", "").unwrap();
}

#[test]
fn analyze_video_rejects_report_path_outside_allowed_root_without_starting_python() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let marker = temp.path().join("started");
    let fake_cli = write_fake_cli(
        temp.path(),
        "analyze-video-should-not-run.sh",
        &format!(
            "#!/bin/sh\nprintf started > '{}'\nexit 0\n",
            marker.display()
        ),
    );

    let err = analyze_video_with_config(
        &PythonCoreProcessConfig {
            executable: fake_cli,
            args: vec!["-m".to_string(), "mimic_core".to_string()],
        },
        &AnalyzeVideoRequest {
            session_id: "session".to_string(),
            session_dir: session_dir.clone(),
            video_path: session_dir.join("source-video.mov"),
            video_source_kind: "recording".to_string(),
            goal_description: "Reject unsafe report".to_string(),
            model_config: serde_json::json!({}),
            report_path: Some(temp.path().join("../outside-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            timeout_seconds: 30,
        },
    )
    .unwrap_err();

    assert!(err.contains("report path"));
    assert!(!marker.exists());
}

#[test]
fn analyze_video_failed_report_returns_agent_error_without_task_model_artifact() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    fs::write(session_dir.join("source-video.mov"), "video").unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "analyze-video-failed-report-cli.sh",
        r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cat > "$report_path" <<JSON
{"status":"failed","failureStage":"agent","errorMessage":"openjiuwen.harness.create_deep_agent is unavailable","suggestions":["Install openjiuwen agent-core."]}
JSON
exit 1
"#,
    );

    let err = analyze_video_with_config(
        &PythonCoreProcessConfig {
            executable: fake_cli,
            args: vec!["-m".to_string(), "mimic_core".to_string()],
        },
        &AnalyzeVideoRequest {
            session_id: "session".to_string(),
            session_dir: session_dir.clone(),
            video_path: session_dir.join("source-video.mov"),
            video_source_kind: "recording".to_string(),
            goal_description: "Review workflow".to_string(),
            model_config: serde_json::json!({}),
            report_path: Some(session_dir.join("video-analysis-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            timeout_seconds: 30,
        },
    )
    .unwrap_err();

    assert!(err.contains("openjiuwen.harness.create_deep_agent is unavailable"));
    assert!(err.contains("agent"));
    assert!(
        !err.contains("task model artifact"),
        "unexpected secondary artifact error: {err}"
    );
}

#[test]
fn plan_capabilities_uses_fixed_python_core_argv_and_reads_report() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let options_path = session_dir.join("capability-options.json");
    fs::write(&options_path, r#"{"roots":[]}"#).unwrap();
    let argv_path = temp.path().join("argv.txt");
    let fake_cli = write_fake_cli(
        temp.path(),
        "plan-capabilities-cli.sh",
        &format!(
            r##"#!/bin/sh
printf '%s\n' "$@" > "{}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --session-dir) session_dir="$2"; shift 2 ;;
    --options-path) options_path="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test -d "$session_dir" || exit 11
test -f "$options_path" || exit 12
cat > "$report_path" <<JSON
{{"status":"succeeded","artifacts":{{"capabilityPlanPath":"$session_dir/capability-plan.json"}}}}
JSON
"##,
            argv_path.display()
        ),
    );

    let result = plan_capabilities_with_config(
        &PythonCoreProcessConfig {
            executable: fake_cli,
            args: vec!["-m".to_string(), "mimic_core".to_string()],
        },
        &PlanCapabilitiesRequest {
            session_dir: session_dir.clone(),
            options_path: Some(options_path),
            report_path: Some(session_dir.join("capability-plan-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            timeout_seconds: 30,
            env: Vec::new(),
        },
    )
    .unwrap();

    let argv = fs::read_to_string(argv_path).unwrap();
    assert!(argv.contains("-m\nmimic_core\nplan-capabilities\n"));
    assert!(argv.contains("--session-dir\n"));
    assert!(argv.contains("--options-path\n"));
    assert!(argv.contains("--report-path\n"));
    assert_eq!(result.report["status"], "succeeded");
    assert!(result.report_path.ends_with("capability-plan-report.json"));
}

#[test]
fn plan_capabilities_rejects_options_path_outside_allowed_root_before_python_core() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let outside_dir = temp
        .path()
        .parent()
        .unwrap()
        .join("mimic-plan-options-outside");
    fs::create_dir_all(&outside_dir).unwrap();
    let outside_options = outside_dir.join("capability-options.json");
    fs::write(&outside_options, r#"{"roots":[]}"#).unwrap();

    let err = plan_capabilities_with_config(
        &PythonCoreProcessConfig {
            executable: temp.path().join("python-core-that-must-not-run"),
            args: Vec::new(),
        },
        &PlanCapabilitiesRequest {
            session_dir,
            options_path: Some(outside_options),
            report_path: Some(temp.path().join("session/capability-plan-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            timeout_seconds: 30,
            env: Vec::new(),
        },
    )
    .unwrap_err();

    assert!(err.contains("options path"));
}

#[test]
fn generate_skill_invalid_runtime_config_writes_failed_report() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    fs::write(
        session_dir.join("task-model.json"),
        r#"{"goal":"Archive browser research"}"#,
    )
    .unwrap();
    fs::write(
        session_dir.join("capability-plan.json"),
        r#"{"selectedCandidateId":"candidate-001"}"#,
    )
    .unwrap();
    let report_path = temp.path().join("out/generation-report.json");

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: temp.path().join("unused-python"),
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(report_path.clone()),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: Some(AgentRuntimeConfig {
                mode: "agent".to_string(),
                command: vec!["relative-agent".to_string()],
                model_config: serde_json::Value::Null,
                workspace: None,
                skills: Vec::new(),
                skill_roots: Vec::new(),
                required_skill: None,
                timeout_seconds: 60,
            }),
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(result.report.status.as_deref(), Some("failed"));
    assert_eq!(result.report.failure_stage.as_deref(), Some("agent"));
    assert_eq!(
        result.report.agent_request.unwrap()["requiredSkill"],
        "skill-creator"
    );
    assert!(
        result
            .report
            .input_summary
            .iter()
            .any(|item| item.contains("Archive browser research")),
        "missing input summary: {:?}",
        result.report.input_summary
    );
    let report_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(report_path).unwrap()).unwrap();
    assert_eq!(report_json["status"], "failed");
}

#[test]
fn generate_skill_runtime_config_secret_is_not_persisted_in_generated_artifacts() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_runtime = temp.path().join("fake-agent-runtime");
    fs::write(&fake_runtime, "#!/bin/sh\nexit 0\n").unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "runtime-secret-cli.sh",
        r##"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --runtime-config) runtime_config="$2"; shift 2 ;;
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
test -f "$runtime_config" || exit 14
grep -q "sk-secret-runtime-123456" "$runtime_config" || exit 15
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{"path":"SKILL.md","bytes":8}],"runtime":{"mode":"agent","label":"External Agent runtime","argv":["--api-key","[REDACTED]"]}}
JSON
"##,
    );
    let output_dir = temp.path().join("out");

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: output_dir.clone(),
            report_path: Some(output_dir.join("generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: Some(AgentRuntimeConfig {
                mode: "agent".to_string(),
                command: vec![
                    fake_runtime.to_string_lossy().to_string(),
                    "--api-key".to_string(),
                    "sk-secret-runtime-123456".to_string(),
                ],
                model_config: serde_json::Value::Null,
                workspace: None,
                skills: Vec::new(),
                skill_roots: Vec::new(),
                required_skill: None,
                timeout_seconds: 60,
            }),
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(result.report.status.as_deref(), Some("succeeded"));
    assert!(!output_dir.join("agent-runtime-config.json").exists());
    assert!(!output_dir.join(".agent-runtime-config.json").exists());
    assert_no_file_contains(&output_dir, "sk-secret-runtime-123456");
}

#[test]
fn generate_skill_fake_cli_failure_includes_stderr_or_report_error() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "failure-cli.sh",
        r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cat > "$report_path" <<JSON
{"status":"failed","errorMessage":"agent could not inspect video","failureStage":"agent"}
JSON
echo "fake cli stderr detail" >&2
exit 7
"#,
    );

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(result.report.status.as_deref(), Some("failed"));
    assert_eq!(result.report.failure_stage.as_deref(), Some("agent"));
    assert_eq!(
        result.report.error_message.as_deref(),
        Some("agent could not inspect video")
    );
}

#[cfg(unix)]
#[test]
fn generate_skill_rejects_generation_report_symlink() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let outside_report = temp.path().join("outside-report.json");
    fs::write(
        &outside_report,
        r#"{"status":"succeeded","skillPackageDir":"/tmp/unsafe","files":[]}"#,
    )
    .unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "symlink-report-path-cli.sh",
        &format!(
            r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
rm -f "$report_path"
ln -s "{}" "$report_path"
"#,
            outside_report.display()
        ),
    );

    let err = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap_err();

    assert!(err.contains("generation report"), "unexpected error: {err}");
    assert!(err.contains("symlink"), "unexpected error: {err}");
}

#[test]
fn generate_skill_failure_reads_report_and_adds_stdio_summary() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "failure-report-stdio-cli.sh",
        r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cat > "$report_path" <<JSON
{"status":"failed","errorMessage":"agent runtime failed","failureStage":"agent","suggestions":["Configure runtime."]}
JSON
echo "stdout secret sk-test-1234567890"
echo "stderr secret api_key=abc123456" >&2
exit 7
"#,
    );

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap();

    assert_eq!(result.report.status.as_deref(), Some("failed"));
    assert_eq!(result.report.failure_stage.as_deref(), Some("agent"));
    assert_eq!(
        result.report.stdout_summary.as_deref(),
        Some("stdout secret [REDACTED]")
    );
    assert_eq!(
        result.report.stderr_summary.as_deref(),
        Some("stderr secret api_key=[REDACTED]")
    );
}

#[test]
fn generate_skill_truncates_multibyte_stdio_on_char_boundary() {
    let temp = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "unicode-stdio-cli.sh",
        r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$output_dir/generated-skill"
printf '# Skill\n' > "$output_dir/generated-skill/SKILL.md"
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[{"path":"SKILL.md","bytes":8}]}
JSON
python3 - <<'PY'
print("中文🙂" * 1200)
PY
"#,
    );

    let result = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap();

    let stdout = result.report.stdout_summary.unwrap();
    assert!(stdout.ends_with("...[truncated]"));
    assert!(stdout.is_char_boundary(stdout.len()));
}

#[test]
fn load_agent_runtime_config_from_path_rejects_symlink_and_oversized_files() {
    let temp = tempdir().unwrap();
    let config = temp.path().join("agent-runtime.json");
    fs::write(&config, "x".repeat(65 * 1024)).unwrap();

    let err = load_agent_runtime_config_from_path(&config).unwrap_err();
    assert!(err.contains("too large"), "unexpected error: {err}");

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        let target = temp.path().join("target-agent-runtime.json");
        fs::write(
            &target,
            r#"{"mode":"agent","command":["/tmp/runtime"],"timeoutSeconds":60}"#,
        )
        .unwrap();
        fs::remove_file(&config).unwrap();
        symlink(&target, &config).unwrap();

        let err = load_agent_runtime_config_from_path(&config).unwrap_err();
        assert!(err.contains("symlink"), "unexpected error: {err}");
    }
}

#[test]
fn generate_skill_rejects_paths_outside_allowed_root() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(temp.path(), "unused-cli.sh", "#!/bin/sh\nexit 0\n");

    let err = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: outside.path().join("out"),
            report_path: Some(outside.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap_err();

    assert!(err.contains("output directory"), "unexpected error: {err}");
}

#[test]
fn generate_skill_rejects_reported_skill_dir_outside_output_dir() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "outside-report-cli.sh",
        &format!(
            r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cat > "$report_path" <<JSON
{{"status":"succeeded","skillPackageDir":"{}","files":[]}}
JSON
"#,
            outside.path().join("generated-skill").display()
        ),
    );

    let err = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap_err();

    assert!(
        err.contains("reported skill package directory"),
        "unexpected error: {err}"
    );
}

#[test]
fn generate_skill_rejects_failed_reported_skill_dir_outside_output_dir() {
    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    fs::create_dir_all(&session_dir).unwrap();
    fs::create_dir_all(outside.path().join("partial-skill")).unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "failed-outside-report-cli.sh",
        &format!(
            r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cat > "$report_path" <<JSON
{{"status":"failed","skillPackageDir":"{}","files":[],"errorMessage":"failed"}}
JSON
exit 7
"#,
            outside.path().join("partial-skill").display()
        ),
    );

    let err = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir: temp.path().join("out"),
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap_err();

    assert!(
        err.contains("reported skill package directory"),
        "unexpected error: {err}"
    );
}

#[cfg(unix)]
#[test]
fn generate_skill_rejects_reported_skill_dir_symlink_escape() {
    use std::os::unix::fs::symlink;

    let temp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let session_dir = temp.path().join("session");
    let output_dir = temp.path().join("out");
    fs::create_dir_all(&session_dir).unwrap();
    fs::create_dir_all(&output_dir).unwrap();
    fs::create_dir_all(outside.path().join("generated-skill")).unwrap();
    symlink(
        outside.path().join("generated-skill"),
        output_dir.join("generated-skill"),
    )
    .unwrap();
    let fake_cli = write_fake_cli(
        temp.path(),
        "symlink-report-cli.sh",
        r#"#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-dir) output_dir="$2"; shift 2 ;;
    --report-path) report_path="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cat > "$report_path" <<JSON
{"status":"succeeded","skillPackageDir":"$output_dir/generated-skill","files":[]}
JSON
"#,
    );

    let err = generate_skill_with_config(
        &GenerateSkillProcessConfig {
            executable: fake_cli,
            args: Vec::new(),
        },
        &GenerateSkillRequest {
            session_dir,
            output_dir,
            report_path: Some(temp.path().join("out/generation-report.json")),
            allowed_root: Some(temp.path().to_path_buf()),
            runtime_config: None,
            env: Vec::new(),
        },
    )
    .unwrap_err();

    assert!(
        err.contains("reported skill package directory"),
        "unexpected error: {err}"
    );
}

fn write_fake_cli(dir: &Path, name: &str, content: &str) -> std::path::PathBuf {
    let path = dir.join(name);
    fs::write(&path, content).unwrap();
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
    }
    path
}

fn assert_no_file_contains(root: &Path, needle: &str) {
    if !root.exists() {
        return;
    }
    for entry in fs::read_dir(root).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.is_dir() {
            assert_no_file_contains(&path, needle);
            continue;
        }
        if path.is_file() {
            let content = fs::read_to_string(&path).unwrap_or_default();
            assert!(
                !content.contains(needle),
                "secret persisted in {}",
                path.display()
            );
        }
    }
}

fn write_history_session(root: &Path, session_id: &str, goal: &str, skill_name: &str) {
    let session_dir = root.join(session_id);
    let generated_dir = session_dir.join("generated").join(skill_name);
    fs::create_dir_all(generated_dir.join("references")).unwrap();
    fs::create_dir_all(generated_dir.join("scripts")).unwrap();
    fs::write(
        session_dir.join("session.json"),
        format!(
            r#"{{
  "id":"{session_id}",
  "status":"ready",
  "createdAt":"2026-06-01T00:00:00.000Z",
  "updatedAt":"2026-06-01T00:05:00.000Z",
  "startedAt":"2026-06-01T00:01:00.000Z",
  "endedAt":"2026-06-01T00:04:00.000Z",
  "target":null,
  "videoSource":null,
  "goalDescription":"{goal}",
  "modelConfigId":"default-model",
  "collectors":{{"screen":{{"enabled":true,"authorized":true}}}},
  "artifacts":{{
    "rootPath":"{}",
    "sessionPath":"{}",
    "videoPath":"{}",
    "contextEventsPath":null,
    "tracePath":"{}",
    "taskModelPath":"{}",
    "capabilityPlanPath":"{}",
    "generationReportPath":"{}",
    "skillPackagePath":"{}",
    "verificationPath":"{}"
  }},
  "errorMessage":null
}}"#,
            session_dir.display(),
            session_dir.join("session.json").display(),
            session_dir.join("source-video.mov").display(),
            session_dir.join("trace.json").display(),
            session_dir.join("task-model.json").display(),
            session_dir.join("capability-plan.json").display(),
            session_dir
                .join("generated/generation-report.json")
                .display(),
            generated_dir.display(),
            session_dir.join("verification.json").display()
        ),
    )
    .unwrap();
    fs::write(session_dir.join("source-video.mov"), b"video").unwrap();
    fs::write(
        session_dir.join("trace.json"),
        r#"[{"id":"trace-1","timestampMs":1000,"kind":"context","summary":"打开资料页","evidence":[],"sensitivity":"normal"}]"#,
    )
    .unwrap();
    fs::write(
        session_dir.join("task-model.json"),
        format!(r#"{{"id":"task-1","goal":"{goal}"}}"#),
    )
    .unwrap();
    fs::write(
        session_dir.join("capability-plan.json"),
        format!(r#"{{"id":"plan-1","taskGoal":"{goal}"}}"#),
    )
    .unwrap();
    fs::write(
        session_dir.join("generated/generation-report.json"),
        r#"{"id":"generation-1","status":"succeeded","files":["SKILL.md"]}"#,
    )
    .unwrap();
    fs::write(
        session_dir.join("verification.json"),
        r#"{"id":"verification-1","status":"passed"}"#,
    )
    .unwrap();
    fs::write(
        generated_dir.join("SKILL.md"),
        format!("---\nname: {skill_name}\ndescription: Demo\n---\n"),
    )
    .unwrap();
    fs::write(generated_dir.join("references/task-model.json"), "{}").unwrap();
    fs::write(generated_dir.join("references/capability-plan.json"), "{}").unwrap();
    fs::write(generated_dir.join("scripts/run.py"), "print('dry run')\n").unwrap();
}

fn set_history_session_updated_at(root: &Path, session_id: &str, updated_at: &str) {
    let session_path = root.join(session_id).join("session.json");
    let mut session: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&session_path).unwrap()).unwrap();
    session["updatedAt"] = serde_json::json!(updated_at);
    fs::write(session_path, serde_json::to_string(&session).unwrap()).unwrap();
}

fn list_tar_gz_entries(path: &Path) -> Vec<String> {
    let file = fs::File::open(path).unwrap();
    let decoder = GzDecoder::new(file);
    let mut archive = Archive::new(decoder);
    archive
        .entries()
        .unwrap()
        .map(|entry| entry.unwrap().path().unwrap().to_string_lossy().to_string())
        .collect()
}

fn read_tar_gz_entry_json(path: &Path, entry_path: &str) -> serde_json::Value {
    let file = fs::File::open(path).unwrap();
    let decoder = GzDecoder::new(file);
    let mut archive = Archive::new(decoder);
    for entry in archive.entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = entry.path().unwrap().to_string_lossy().to_string();
        if path == entry_path {
            let mut content = String::new();
            use std::io::Read;
            entry.read_to_string(&mut content).unwrap();
            return serde_json::from_str(&content).unwrap();
        }
    }
    panic!("missing tar entry {entry_path}");
}
