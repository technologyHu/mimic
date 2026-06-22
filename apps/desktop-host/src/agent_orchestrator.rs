use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::python_host;
pub use crate::python_host::PythonCoreProcessConfig;

pub type GenerateSkillProcessConfig = PythonCoreProcessConfig;

#[derive(Debug, Clone)]
pub struct AnalyzeVideoRequest {
    pub session_id: String,
    pub session_dir: PathBuf,
    pub video_path: PathBuf,
    pub video_source_kind: String,
    pub goal_description: String,
    pub model_config: serde_json::Value,
    pub report_path: Option<PathBuf>,
    pub allowed_root: Option<PathBuf>,
    pub timeout_seconds: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeVideoResult {
    pub session_id: String,
    pub report_path: String,
    pub report: serde_json::Value,
    pub trace_events: Vec<serde_json::Value>,
    pub task: serde_json::Value,
}

#[derive(Debug, Clone)]
pub struct PlanCapabilitiesRequest {
    pub session_dir: PathBuf,
    pub options_path: Option<PathBuf>,
    pub report_path: Option<PathBuf>,
    pub allowed_root: Option<PathBuf>,
    pub timeout_seconds: u64,
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCapabilitiesResult {
    pub report_path: String,
    pub report: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRuntimeConfig {
    pub mode: String,
    #[serde(default)]
    pub command: Vec<String>,
    #[serde(default)]
    pub model_config: serde_json::Value,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub skill_roots: Vec<String>,
    #[serde(default)]
    pub required_skill: Option<String>,
    #[serde(default = "default_runtime_timeout_seconds")]
    pub timeout_seconds: u64,
}

#[derive(Debug, Clone)]
pub struct GenerateSkillRequest {
    pub session_dir: PathBuf,
    pub output_dir: PathBuf,
    pub report_path: Option<PathBuf>,
    pub allowed_root: Option<PathBuf>,
    pub runtime_config: Option<AgentRuntimeConfig>,
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileSummary {
    pub path: String,
    #[serde(default)]
    pub bytes: Option<u64>,
    #[serde(default)]
    pub content_preview: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateSkillResult {
    pub skill_package_dir: String,
    pub report_path: String,
    pub files: Vec<SkillFileSummary>,
    pub report: GenerationReportSummary,
}

pub fn default_generate_skill_config() -> GenerateSkillProcessConfig {
    python_host::default_python_core_config()
}

pub fn default_python_core_config() -> PythonCoreProcessConfig {
    python_host::default_python_core_config()
}

pub fn analyze_video_with_config(
    config: &PythonCoreProcessConfig,
    request: &AnalyzeVideoRequest,
) -> Result<AnalyzeVideoResult, String> {
    analyze_video_with_config_and_events(config, request, None)
}

pub fn analyze_video_with_config_and_events(
    config: &PythonCoreProcessConfig,
    request: &AnalyzeVideoRequest,
    mut event_sink: Option<&mut dyn FnMut(serde_json::Value)>,
) -> Result<AnalyzeVideoResult, String> {
    if config.executable.as_os_str().is_empty() {
        return Err("Python core executable is empty".to_string());
    }
    validate_analyze_video_paths(request)?;

    let report_path = request
        .report_path
        .clone()
        .unwrap_or_else(|| request.session_dir.join("video-analysis-report.json"));
    if let Some(parent) = report_path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            format!(
                "failed to create video analysis report parent {}: {err}",
                parent.display()
            )
        })?;
    }

    let config_path = request.session_dir.join(".video-analysis-config.json");
    ensure_no_symlink(&config_path, "video analysis config path")?;
    let (model_config, model_env) = model_config_with_secret_env(&request.model_config);
    let config_json = serde_json::json!({
        "sessionId": request.session_id,
        "videoPath": request.video_path,
        "videoSourceKind": request.video_source_kind,
        "goalDescription": request.goal_description,
        "modelConfig": model_config,
    });
    fs::write(
        &config_path,
        serde_json::to_vec_pretty(&config_json)
            .map_err(|err| format!("failed to serialize video analysis config: {err}"))?,
    )
    .map_err(|err| {
        format!(
            "failed to write video analysis config {}: {err}",
            config_path.display()
        )
    })?;

    let mut command = python_host::command_with_subcommand(config, "analyze-video");
    command
        .arg("--session-dir")
        .arg(&request.session_dir)
        .arg("--config-path")
        .arg(&config_path)
        .arg("--report-path")
        .arg(&report_path);
    for (key, value) in model_env {
        command.env(key, value);
    }

    let output_result = if event_sink.is_some() {
        python_host::run_command_with_timeout_and_stdout_lines(
            &mut command,
            Duration::from_secs(request.timeout_seconds.max(1)),
            |line| {
                let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
                    return;
                };
                if value.get("type").and_then(|item| item.as_str()).is_none() {
                    return;
                }
                if let Some(sink) = event_sink.as_deref_mut() {
                    sink(value);
                }
            },
        )
    } else {
        python_host::run_command_with_timeout(
            &mut command,
            Duration::from_secs(request.timeout_seconds.max(1)),
        )
    };
    let _ = fs::remove_file(&config_path);
    let output = output_result
        .map_err(|err| python_host::format_python_start_error(&config.executable, err))?;
    let stdout_summary = python_host::summarize_stdio(&String::from_utf8_lossy(&output.stdout));
    let stderr_summary = python_host::summarize_stdio(&String::from_utf8_lossy(&output.stderr));

    let mut report = read_json_file_no_symlink(&report_path, 1024 * 1024, "video analysis report")
        .map_err(|err| {
            if output.status.success() {
                err
            } else if stderr_summary.is_empty() {
                format!("analyze-video process exited with status {}", output.status)
            } else {
                stderr_summary.clone()
            }
        })?;
    enrich_json_report_with_stdio(&mut report, &stdout_summary, &stderr_summary);
    if report.get("status").and_then(|value| value.as_str()) == Some("failed") {
        return Err(format_failed_json_report_error(
            &report,
            "analyze-video",
            output.status.to_string(),
        ));
    }

    if !output.status.success()
        && report.get("status").and_then(|value| value.as_str()) != Some("failed")
    {
        return Err(format!(
            "analyze-video process exited with status {}: {}",
            output.status, stderr_summary
        ));
    }

    let artifacts = report.get("artifacts").and_then(|value| value.as_object());
    let trace_path = artifacts
        .and_then(|artifacts| artifacts.get("tracePath"))
        .and_then(|value| value.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| request.session_dir.join("trace.json"));
    let task_path = artifacts
        .and_then(|artifacts| artifacts.get("taskModelPath"))
        .and_then(|value| value.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| request.session_dir.join("task-model.json"));
    let canonical_session = request.session_dir.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize session directory {}: {err}",
            request.session_dir.display()
        )
    })?;
    let trace_path = normalize_potential_path(&trace_path, "trace path")?;
    let task_path = normalize_potential_path(&task_path, "task model path")?;
    ensure_child_path(&canonical_session, &trace_path, "trace path")?;
    ensure_child_path(&canonical_session, &task_path, "task model path")?;

    let trace_events = read_json_file_no_symlink(&trace_path, 1024 * 1024, "trace artifact")?;
    let task = read_json_file_no_symlink(&task_path, 1024 * 1024, "task model artifact")?;
    let trace_events = trace_events
        .as_array()
        .cloned()
        .ok_or_else(|| "trace artifact must be an array".to_string())?;

    Ok(AnalyzeVideoResult {
        session_id: request.session_id.clone(),
        report_path: report_path.to_string_lossy().to_string(),
        report,
        trace_events,
        task,
    })
}

pub fn plan_capabilities_with_config(
    config: &PythonCoreProcessConfig,
    request: &PlanCapabilitiesRequest,
) -> Result<PlanCapabilitiesResult, String> {
    if config.executable.as_os_str().is_empty() {
        return Err("Python core executable is empty".to_string());
    }
    validate_plan_capabilities_paths(request)?;

    let report_path = request
        .report_path
        .clone()
        .unwrap_or_else(|| request.session_dir.join("capability-plan-report.json"));
    if let Some(parent) = report_path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            format!(
                "failed to create capability plan report parent {}: {err}",
                parent.display()
            )
        })?;
    }

    let mut command = python_host::command_with_subcommand(config, "plan-capabilities");
    command.arg("--session-dir").arg(&request.session_dir);
    if let Some(options_path) = &request.options_path {
        command.arg("--options-path").arg(options_path);
    }
    command.arg("--report-path").arg(&report_path);
    for (key, value) in &request.env {
        command.env(key, value);
    }

    let output = python_host::run_command_with_timeout(
        &mut command,
        Duration::from_secs(request.timeout_seconds.max(1)),
    )
    .map_err(|err| python_host::format_python_start_error(&config.executable, err))?;
    let stdout_summary = python_host::summarize_stdio(&String::from_utf8_lossy(&output.stdout));
    let stderr_summary = python_host::summarize_stdio(&String::from_utf8_lossy(&output.stderr));

    let mut report = read_json_file_no_symlink(&report_path, 1024 * 1024, "capability plan report")
        .map_err(|err| {
            if output.status.success() {
                err
            } else if stderr_summary.is_empty() {
                format!(
                    "plan-capabilities process exited with status {}",
                    output.status
                )
            } else {
                stderr_summary.clone()
            }
        })?;
    enrich_json_report_with_stdio(&mut report, &stdout_summary, &stderr_summary);

    if !output.status.success()
        && report.get("status").and_then(|value| value.as_str()) != Some("failed")
    {
        return Err(format!(
            "plan-capabilities process exited with status {}: {}",
            output.status, stderr_summary
        ));
    }

    Ok(PlanCapabilitiesResult {
        report_path: report_path.to_string_lossy().to_string(),
        report,
    })
}

pub fn generate_skill_with_config(
    config: &GenerateSkillProcessConfig,
    request: &GenerateSkillRequest,
) -> Result<GenerateSkillResult, String> {
    if config.executable.as_os_str().is_empty() {
        return Err("generate skill executable is empty".to_string());
    }
    validate_managed_paths(request)?;

    fs::create_dir_all(&request.output_dir).map_err(|err| {
        format!(
            "failed to create output directory {}: {err}",
            request.output_dir.display()
        )
    })?;

    let report_path = request
        .report_path
        .clone()
        .unwrap_or_else(|| request.output_dir.join("generation-report.json"));
    if let Some(parent) = report_path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            format!(
                "failed to create report parent directory {}: {err}",
                parent.display()
            )
        })?;
    }

    if let Some(runtime_config) = &request.runtime_config {
        if let Err(err) = validate_agent_runtime_config(runtime_config) {
            write_failed_agent_report(request, &report_path, &err)?;
            let report = read_generation_report(&report_path)?;
            return result_from_report(request, &report_path, report);
        }
    }

    let runtime_config_path = if let Some(runtime_config) = &request.runtime_config {
        let path = request.output_dir.join(".agent-runtime-config.json");
        ensure_no_symlink(&path, "agent runtime config path")?;
        fs::write(
            &path,
            serde_json::to_vec_pretty(runtime_config)
                .map_err(|err| format!("failed to serialize Agent runtime config: {err}"))?,
        )
        .map_err(|err| {
            format!(
                "failed to write Agent runtime config {}: {err}",
                path.display()
            )
        })?;
        Some(path)
    } else {
        None
    };

    let mut command = python_host::command_with_subcommand(config, "generate-skill");
    command
        .arg("--session-dir")
        .arg(&request.session_dir)
        .arg("--output-dir")
        .arg(&request.output_dir)
        .arg("--report-path")
        .arg(&report_path);
    if let Some(runtime_config) = &request.runtime_config {
        command.arg("--runtime").arg(&runtime_config.mode);
    }
    if let Some(path) = &runtime_config_path {
        command.arg("--runtime-config").arg(path);
    }
    for (key, value) in &request.env {
        command.env(key, value);
    }

    let output_result = python_host::run_command_with_timeout(
        &mut command,
        Duration::from_secs(
            request
                .runtime_config
                .as_ref()
                .map_or(300, |config| config.timeout_seconds.saturating_add(30)),
        ),
    );
    if let Some(path) = &runtime_config_path {
        let _ = fs::remove_file(path);
    }
    let output = output_result
        .map_err(|err| python_host::format_python_start_error(&config.executable, err))?;

    let stdout_summary = python_host::summarize_stdio(&String::from_utf8_lossy(&output.stdout));
    let stderr_summary = python_host::summarize_stdio(&String::from_utf8_lossy(&output.stderr));
    let report = read_generation_report(&report_path)
        .map(|report| enrich_report_with_stdio(report, &stdout_summary, &stderr_summary));
    if !output.status.success() {
        if let Ok(report) = report {
            return Ok(result_from_report(request, &report_path, report)?);
        }
        if stderr_summary.is_empty() {
            return Err(format!(
                "generate skill process exited with status {}",
                output.status
            ));
        }
        if stderr_summary.contains("No module named") && stderr_summary.contains("mimic_core") {
            return Err(
                "无法加载 Python core 能力包 mimic_core。请确认已在当前项目环境安装依赖，或从 Mimic 桌面包内置运行环境启动。".to_string()
            );
        }
        return Err(stderr_summary);
    }

    let report = report?;
    if report.status.as_deref() == Some("failed") {
        return Ok(result_from_report(request, &report_path, report)?);
    }

    let skill_package_dir = report
        .skill_package_dir
        .clone()
        .or_else(|| report.skill_package_path.clone())
        .unwrap_or_else(|| {
            request
                .output_dir
                .join("skill-package")
                .to_string_lossy()
                .to_string()
        });
    let skill_package_dir = validate_reported_skill_dir(&request.output_dir, &skill_package_dir)?;

    Ok(GenerateSkillResult {
        skill_package_dir: skill_package_dir.to_string_lossy().to_string(),
        report_path: report_path.to_string_lossy().to_string(),
        files: report.files.iter().cloned().map(Into::into).collect(),
        report: report.into(),
    })
}

pub fn model_config_with_secret_env(
    value: &serde_json::Value,
) -> (serde_json::Value, Vec<(String, String)>) {
    let mut sanitized = value.clone();
    let mut env = Vec::new();
    if let serde_json::Value::Object(map) = &mut sanitized {
        map.remove("apiKey");
        let Some(api_key_ref) = map.get("apiKeyRef").and_then(|value| value.as_str()) else {
            return (sanitized, env);
        };
        let env_name = api_key_ref_env_name(api_key_ref);
        if let Some(api_key) =
            resolve_model_secret(api_key_ref).or_else(|| std::env::var(&env_name).ok())
        {
            let api_key = api_key.trim().to_string();
            if !api_key.is_empty() {
                env.push((env_name, api_key));
            }
        }
    }
    (sanitized, env)
}

static MODEL_SECRET_REGISTRY: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn model_secret_registry() -> &'static Mutex<HashMap<String, String>> {
    MODEL_SECRET_REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn register_model_secret(api_key_ref: &str, api_key: &str) -> Result<(), String> {
    let api_key_ref = api_key_ref.trim();
    if api_key_ref.is_empty() || api_key_ref.contains('\0') {
        return Err(
            "apiKeyRef must be non-empty and must not contain control characters".to_string(),
        );
    }
    let api_key = api_key.trim();
    let mut registry = model_secret_registry()
        .lock()
        .map_err(|_| "model secret registry is unavailable".to_string())?;
    if api_key.is_empty() {
        registry.remove(api_key_ref);
    } else {
        registry.insert(api_key_ref.to_string(), api_key.to_string());
    }
    Ok(())
}

fn resolve_model_secret(api_key_ref: &str) -> Option<String> {
    model_secret_registry()
        .lock()
        .ok()
        .and_then(|registry| registry.get(api_key_ref).cloned())
}

pub fn api_key_ref_env_name(api_key_ref: &str) -> String {
    match api_key_ref {
        "mimic://model-config/api-key" => "MIMIC_MODEL_CONFIG_API_KEY".to_string(),
        "mimic://agent-model-config/api-key" => "MIMIC_AGENT_MODEL_CONFIG_API_KEY".to_string(),
        other => {
            let suffix = other
                .chars()
                .map(|character| {
                    if character.is_ascii_alphanumeric() {
                        character.to_ascii_uppercase()
                    } else {
                        '_'
                    }
                })
                .collect::<String>()
                .trim_matches('_')
                .to_string();
            if suffix.is_empty() {
                "MIMIC_API_KEY".to_string()
            } else {
                format!("MIMIC_API_KEY_REF_{suffix}")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{api_key_ref_env_name, model_config_with_secret_env, register_model_secret};

    #[test]
    fn model_config_resolves_api_key_ref_from_process_env() {
        let api_key_ref = "mimic://agent-model-config/api-key";
        let env_name = api_key_ref_env_name(api_key_ref);
        std::env::set_var(&env_name, "resolved-agent-secret");

        let config = serde_json::json!({
            "provider": "anthropic",
            "model": "claude-test",
            "apiKeyRef": api_key_ref
        });

        let (sanitized, env) = model_config_with_secret_env(&config);

        std::env::remove_var(&env_name);
        assert_eq!(sanitized["apiKeyRef"], api_key_ref);
        assert!(sanitized.get("apiKey").is_none());
        assert_eq!(env, vec![(env_name, "resolved-agent-secret".to_string())]);
    }

    #[test]
    fn model_config_ignores_plaintext_api_key_from_ipc_payload() {
        let api_key_ref = "mimic://model-config/api-key";
        let env_name = api_key_ref_env_name(api_key_ref);
        std::env::remove_var(&env_name);

        let config = serde_json::json!({
            "provider": "openai",
            "model": "gpt-test",
            "apiKeyRef": api_key_ref,
            "apiKey": "sk-ipc-token"
        });

        let (sanitized, env) = model_config_with_secret_env(&config);

        assert_eq!(sanitized["apiKeyRef"], api_key_ref);
        assert!(sanitized.get("apiKey").is_none());
        assert!(env.is_empty());
    }

    #[test]
    fn model_config_resolves_api_key_ref_from_memory_registry() {
        let api_key_ref = "mimic://test/model-config/api-key-memory";
        let env_name = api_key_ref_env_name(api_key_ref);
        std::env::remove_var(&env_name);
        register_model_secret(api_key_ref, "registered-ui-secret").unwrap();

        let config = serde_json::json!({
            "provider": "openai",
            "model": "gpt-test",
            "apiKeyRef": api_key_ref,
            "apiKey": "sk-should-not-be-used"
        });

        let (sanitized, env) = model_config_with_secret_env(&config);

        assert_eq!(sanitized["apiKeyRef"], api_key_ref);
        assert!(sanitized.get("apiKey").is_none());
        assert_eq!(env, vec![(env_name, "registered-ui-secret".to_string())]);
        register_model_secret(api_key_ref, "").unwrap();
    }

    #[test]
    fn model_config_requires_explicit_api_key_ref_before_resolving_secret() {
        let api_key_ref = "mimic://test/model-config/api-key-explicit-ref";
        let env_name = api_key_ref_env_name(api_key_ref);
        std::env::remove_var(&env_name);
        register_model_secret(api_key_ref, "stale-secret").unwrap();

        let config = serde_json::json!({
            "provider": "openai",
            "model": "gpt-test"
        });

        let (sanitized, env) = model_config_with_secret_env(&config);

        register_model_secret(api_key_ref, "").unwrap();
        assert!(sanitized.get("apiKey").is_none());
        assert!(sanitized.get("apiKeyRef").is_none());
        assert!(env.is_empty());
    }

    #[test]
    fn register_model_secret_with_empty_value_clears_registry_secret() {
        let api_key_ref = "mimic://test/model-config/api-key-clear";
        let env_name = api_key_ref_env_name(api_key_ref);
        std::env::remove_var(&env_name);
        register_model_secret(api_key_ref, "registered-ui-secret").unwrap();
        register_model_secret(api_key_ref, "").unwrap();

        let config = serde_json::json!({
            "provider": "openai",
            "model": "gpt-test",
            "apiKeyRef": api_key_ref
        });

        let (sanitized, env) = model_config_with_secret_env(&config);

        assert_eq!(sanitized["apiKeyRef"], api_key_ref);
        assert!(sanitized.get("apiKey").is_none());
        assert!(env.is_empty());
    }
}

pub fn validate_agent_runtime_config(config: &AgentRuntimeConfig) -> Result<(), String> {
    if config.mode != "agent"
        && config.mode != "deepagent"
        && config.mode != "deterministic-preview"
    {
        return Err(
            "Agent runtime mode must be agent, deepagent, or deterministic-preview".to_string(),
        );
    }
    if config.mode == "deterministic-preview" {
        return Ok(());
    }
    if config.mode == "deepagent" {
        if config.required_skill.as_deref().unwrap_or("skill-creator") != "skill-creator" {
            return Err(
                "DeepAgent skill generation requires requiredSkill=skill-creator".to_string(),
            );
        }
        for item in config
            .skills
            .iter()
            .chain(config.skill_roots.iter())
            .chain(config.workspace.iter())
        {
            if item.trim().is_empty()
                || item.contains('\0')
                || item.contains('\n')
                || item.contains('\r')
            {
                return Err(
                    "DeepAgent config paths must not be empty or contain control characters"
                        .to_string(),
                );
            }
        }
        return Ok(());
    }
    if config.command.is_empty() {
        return Err("Agent runtime command must be a structured argv array".to_string());
    }
    for item in &config.command {
        if item.trim().is_empty()
            || item.contains('\0')
            || item.contains('\n')
            || item.contains('\r')
        {
            return Err("Agent runtime command argv entries must not be empty or contain control characters".to_string());
        }
    }
    let executable = PathBuf::from(&config.command[0]);
    if !executable.is_absolute() {
        return Err("Agent runtime executable must be an absolute path".to_string());
    }
    Ok(())
}

fn default_runtime_timeout_seconds() -> u64 {
    300
}

fn enrich_report_with_stdio(
    mut report: GenerationReport,
    stdout_summary: &str,
    stderr_summary: &str,
) -> GenerationReport {
    if report.stdout_summary.as_deref().unwrap_or("").is_empty() && !stdout_summary.is_empty() {
        report.stdout_summary = Some(stdout_summary.to_string());
    }
    if report.stderr_summary.as_deref().unwrap_or("").is_empty() && !stderr_summary.is_empty() {
        report.stderr_summary = Some(stderr_summary.to_string());
    }
    report
}

fn write_failed_agent_report(
    request: &GenerateSkillRequest,
    report_path: &PathBuf,
    error_message: &str,
) -> Result<(), String> {
    let report = serde_json::json!({
        "status": "failed",
        "failureStage": "agent",
        "errorMessage": error_message,
        "suggestions": [
            "Check the managed Agent runtime JSON and retry generation.",
            "Use a structured argv command with an absolute executable path."
        ],
        "inputSummary": input_summary_from_session(&request.session_dir),
        "agentRequest": {
            "agent": "anthropic",
            "requiredSkill": "skill-creator",
            "runtimeNote": "Python Agent 编排层请求 Anthropic skill-creator。",
            "summary": ["使用 Anthropic skill-creator 技能创建/更新技能。"]
        },
        "runtime": runtime_report_for_failure(request.runtime_config.as_ref()),
    });
    let content = serde_json::to_vec_pretty(&report)
        .map_err(|err| format!("failed to serialize failed generation report: {err}"))?;
    fs::write(report_path, content).map_err(|err| {
        format!(
            "failed to write failed generation report {}: {err}",
            report_path.display()
        )
    })
}

fn input_summary_from_session(session_dir: &PathBuf) -> Vec<String> {
    let mut summary = Vec::new();
    if let Some(goal) = read_json_field(session_dir.join("task-model.json"), "goal") {
        summary.push(format!("Task model: {goal}"));
    } else if session_dir.join("task-model.json").exists() {
        summary.push("Task model: task-model.json".to_string());
    }
    if let Some(selected) = read_json_field(
        session_dir.join("capability-plan.json"),
        "selectedCandidateId",
    ) {
        summary.push(format!("Capability plan: selected {selected}"));
    } else if session_dir.join("capability-plan.json").exists() {
        summary.push("Capability plan: capability-plan.json".to_string());
    }
    if session_dir.join("authorization-summary.json").exists() {
        summary.push("Authorization summary: authorization-summary.json".to_string());
    }
    if session_dir.join("verification-strategy.json").exists() {
        summary.push("Verification strategy: verification-strategy.json".to_string());
    }
    summary
}

fn read_json_field(path: PathBuf, field: &str) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&content).ok()?;
    value.get(field)?.as_str().map(ToString::to_string)
}

fn runtime_report_for_failure(config: Option<&AgentRuntimeConfig>) -> serde_json::Value {
    let Some(config) = config else {
        return serde_json::json!({
            "mode": "agent",
            "label": "真实 Agent runtime",
            "configured": false,
            "requiredSkill": "skill-creator"
        });
    };
    if config.mode == "deterministic-preview" {
        return serde_json::json!({
            "mode": "deterministic-preview",
            "label": "本地预览/非真实 Agent runtime",
            "timeoutSeconds": config.timeout_seconds
        });
    }
    if config.mode == "deepagent" {
        return serde_json::json!({
            "mode": "deepagent",
            "label": "openjiuwen DeepAgent runtime",
            "configured": true,
            "timeoutSeconds": config.timeout_seconds,
            "requiredSkill": config.required_skill.as_deref().unwrap_or("skill-creator"),
            "requiredSkillReference": "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md",
            "skillRootCount": config.skill_roots.len(),
            "skillCount": config.skills.len(),
            "workspace": config.workspace.as_ref().and_then(|item| {
                PathBuf::from(item)
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
            }),
        });
    }
    let executable = config.command.first().and_then(|item| {
        PathBuf::from(item)
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
    });
    let argv = config
        .command
        .iter()
        .skip(1)
        .map(|item| python_host::redact_sensitive(item))
        .collect::<Vec<_>>();
    serde_json::json!({
        "mode": config.mode,
        "label": "真实 Agent runtime",
        "configured": !config.command.is_empty(),
        "executable": executable,
        "argv": argv,
        "timeoutSeconds": config.timeout_seconds,
        "requiredSkill": "skill-creator"
    })
}

fn result_from_report(
    request: &GenerateSkillRequest,
    report_path: &PathBuf,
    report: GenerationReport,
) -> Result<GenerateSkillResult, String> {
    let reported_skill_package_dir = report
        .skill_package_dir
        .clone()
        .or_else(|| report.skill_package_path.clone());
    let skill_package_dir = reported_skill_package_dir.clone().unwrap_or_else(|| {
        request
            .output_dir
            .join("skill-package")
            .to_string_lossy()
            .to_string()
    });
    let canonical_skill_package_dir =
        if report.status.as_deref() == Some("succeeded") || reported_skill_package_dir.is_some() {
            validate_reported_skill_dir(&request.output_dir, &skill_package_dir)?
                .to_string_lossy()
                .to_string()
        } else {
            skill_package_dir
        };

    Ok(GenerateSkillResult {
        skill_package_dir: canonical_skill_package_dir,
        report_path: report_path.to_string_lossy().to_string(),
        files: report.files.iter().cloned().map(Into::into).collect(),
        report: report.into(),
    })
}

fn validate_managed_paths(request: &GenerateSkillRequest) -> Result<(), String> {
    let Some(root) = &request.allowed_root else {
        return Ok(());
    };

    let root = root.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize allowed root {}: {err}",
            root.display()
        )
    })?;
    let session_dir = request.session_dir.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize session directory {}: {err}",
            request.session_dir.display()
        )
    })?;
    ensure_child_path(&root, &session_dir, "session directory")?;
    ensure_no_symlink(&request.output_dir, "output directory")?;
    let output_dir = normalize_potential_path(&request.output_dir, "output directory")?;
    ensure_child_path(&root, &output_dir, "output directory")?;

    if let Some(report_path) = &request.report_path {
        ensure_no_symlink(report_path, "report path")?;
        let report_path = normalize_child_path(&request.output_dir, &output_dir, report_path)?;
        ensure_child_path(&output_dir, &report_path, "report path")?;
    }

    Ok(())
}

fn validate_analyze_video_paths(request: &AnalyzeVideoRequest) -> Result<(), String> {
    let Some(root) = &request.allowed_root else {
        return Ok(());
    };

    let root = root.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize allowed root {}: {err}",
            root.display()
        )
    })?;
    let session_dir = request.session_dir.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize session directory {}: {err}",
            request.session_dir.display()
        )
    })?;
    ensure_child_path(&root, &session_dir, "session directory")?;
    ensure_no_symlink(&request.video_path, "video path")?;
    let video_path = normalize_potential_path(&request.video_path, "video path")?;
    ensure_child_path(&session_dir, &video_path, "video path")?;

    if let Some(report_path) = &request.report_path {
        ensure_no_symlink(report_path, "report path")?;
        let report_path = normalize_potential_path(report_path, "report path")?;
        ensure_child_path(&root, &report_path, "report path")?;
        ensure_child_path(&session_dir, &report_path, "report path")?;
    }

    Ok(())
}

fn validate_plan_capabilities_paths(request: &PlanCapabilitiesRequest) -> Result<(), String> {
    let Some(root) = &request.allowed_root else {
        return Ok(());
    };

    let root = root.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize allowed root {}: {err}",
            root.display()
        )
    })?;
    let session_dir = request.session_dir.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize session directory {}: {err}",
            request.session_dir.display()
        )
    })?;
    ensure_child_path(&root, &session_dir, "session directory")?;

    if let Some(options_path) = &request.options_path {
        ensure_no_symlink(options_path, "options path")?;
        let options_path = normalize_potential_path(options_path, "options path")?;
        ensure_child_path(&root, &options_path, "options path")?;
        ensure_child_path(&session_dir, &options_path, "options path")?;
    }

    if let Some(report_path) = &request.report_path {
        ensure_no_symlink(report_path, "report path")?;
        let report_path = normalize_potential_path(report_path, "report path")?;
        ensure_child_path(&root, &report_path, "report path")?;
        ensure_child_path(&session_dir, &report_path, "report path")?;
    }

    Ok(())
}

fn validate_reported_skill_dir(
    output_dir: &PathBuf,
    skill_package_dir: &str,
) -> Result<PathBuf, String> {
    let skill_package_dir = PathBuf::from(skill_package_dir);
    ensure_no_symlink(&skill_package_dir, "reported skill package directory")?;
    let output_dir = output_dir.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize output directory {}: {err}",
            output_dir.display()
        )
    })?;
    let skill_package_dir = skill_package_dir.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize reported skill package directory {}: {err}",
            skill_package_dir.display()
        )
    })?;
    ensure_child_path(
        &output_dir,
        &skill_package_dir,
        "reported skill package directory",
    )?;
    Ok(skill_package_dir)
}

fn ensure_child_path(root: &PathBuf, target: &PathBuf, label: &str) -> Result<(), String> {
    if !target.starts_with(root) {
        return Err(format!("unsafe {label}: {}", target.display()));
    }
    Ok(())
}

fn ensure_no_symlink(path: &PathBuf, label: &str) -> Result<(), String> {
    if let Ok(metadata) = fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(format!("unsafe {label}: {} is a symlink", path.display()));
        }
    }
    Ok(())
}

fn normalize_potential_path(path: &PathBuf, label: &str) -> Result<PathBuf, String> {
    if path.exists() {
        return path
            .canonicalize()
            .map_err(|err| format!("failed to canonicalize {label} {}: {err}", path.display()));
    }

    let parent = path
        .parent()
        .ok_or_else(|| format!("failed to resolve parent for {label} {}", path.display()))?;
    let canonical_parent = parent.canonicalize().map_err(|err| {
        format!(
            "failed to canonicalize parent for {label} {}: {err}",
            parent.display()
        )
    })?;
    let file_name = path
        .file_name()
        .ok_or_else(|| format!("failed to resolve file name for {label} {}", path.display()))?;
    Ok(canonical_parent.join(file_name))
}

fn normalize_child_path(
    original_root: &PathBuf,
    normalized_root: &PathBuf,
    child: &PathBuf,
) -> Result<PathBuf, String> {
    let relative = child.strip_prefix(original_root).map_err(|_| {
        format!(
            "unsafe report path: {} is outside {}",
            child.display(),
            original_root.display()
        )
    })?;
    Ok(normalized_root.join(relative))
}

fn read_generation_report(path: &PathBuf) -> Result<GenerationReport, String> {
    let content = read_text_file_no_symlink(path, 1024 * 1024, "generation report")?;
    serde_json::from_str(&content).map_err(|err| {
        format!(
            "failed to parse generation report {}: {err}",
            path.display()
        )
    })
}

fn read_json_file_no_symlink(
    path: &PathBuf,
    max_size: u64,
    label: &str,
) -> Result<serde_json::Value, String> {
    let content = read_text_file_no_symlink(path, max_size, label)?;
    serde_json::from_str(&content)
        .map_err(|err| format!("failed to parse {label} {}: {err}", path.display()))
}

fn enrich_json_report_with_stdio(
    report: &mut serde_json::Value,
    stdout_summary: &str,
    stderr_summary: &str,
) {
    let Some(object) = report.as_object_mut() else {
        return;
    };
    if !stdout_summary.is_empty()
        && object
            .get("stdoutSummary")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .is_empty()
    {
        object.insert(
            "stdoutSummary".to_string(),
            serde_json::Value::String(stdout_summary.to_string()),
        );
    }
    if !stderr_summary.is_empty()
        && object
            .get("stderrSummary")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .is_empty()
    {
        object.insert(
            "stderrSummary".to_string(),
            serde_json::Value::String(stderr_summary.to_string()),
        );
    }
}

fn format_failed_json_report_error(
    report: &serde_json::Value,
    command_label: &str,
    status: String,
) -> String {
    let failure_stage = report
        .get("failureStage")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty());
    let error_message = report
        .get("errorMessage")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            report
                .get("stderrSummary")
                .and_then(|value| value.as_str())
                .filter(|value| !value.is_empty())
        })
        .unwrap_or("reported failure without errorMessage");

    match failure_stage {
        Some(stage) => format!("{command_label} failed during {stage}: {error_message}"),
        None => format!("{command_label} failed with status {status}: {error_message}"),
    }
}

fn read_text_file_no_symlink(path: &PathBuf, max_size: u64, label: &str) -> Result<String, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|err| format!("failed to inspect {label} {}: {err}", path.display()))?;
    if metadata.file_type().is_symlink() {
        return Err(format!("unsafe {label}: {} is a symlink", path.display()));
    }
    if !metadata.is_file() {
        return Err(format!("unsafe {label}: {} is not a file", path.display()));
    }
    if metadata.len() > max_size {
        return Err(format!(
            "unsafe {label}: {} is too large ({} bytes)",
            path.display(),
            metadata.len()
        ));
    }

    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(path)
        .map_err(|err| format!("failed to safely open {label} {}: {err}", path.display()))?;
    let mut content = String::new();
    file.take(max_size + 1)
        .read_to_string(&mut content)
        .map_err(|err| format!("failed to read {label} {}: {err}", path.display()))?;
    if content.len() as u64 > max_size {
        return Err(format!(
            "unsafe {label}: {} exceeds size limit",
            path.display()
        ));
    }
    Ok(content)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GenerationReport {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    skill_package_dir: Option<String>,
    #[serde(default)]
    skill_package_path: Option<String>,
    #[serde(default)]
    files: Vec<ReportFile>,
    #[serde(default)]
    checks: Vec<serde_json::Value>,
    #[serde(default)]
    input_summary: Vec<String>,
    #[serde(default)]
    suggestions: Vec<String>,
    #[serde(default)]
    agent_request: Option<serde_json::Value>,
    #[serde(default)]
    runtime: Option<serde_json::Value>,
    #[serde(default)]
    stdout_summary: Option<String>,
    #[serde(default)]
    stderr_summary: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    error_message: Option<String>,
    #[serde(default)]
    failure_stage: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationReportSummary {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub skill_package_dir: Option<String>,
    #[serde(default)]
    pub files: Vec<SkillFileSummary>,
    #[serde(default)]
    pub checks: Vec<serde_json::Value>,
    #[serde(default)]
    pub input_summary: Vec<String>,
    #[serde(default)]
    pub suggestions: Vec<String>,
    #[serde(default)]
    pub agent_request: Option<serde_json::Value>,
    #[serde(default)]
    pub runtime: Option<serde_json::Value>,
    #[serde(default)]
    pub stdout_summary: Option<String>,
    #[serde(default)]
    pub stderr_summary: Option<String>,
    #[serde(default)]
    pub failure_stage: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

impl From<GenerationReport> for GenerationReportSummary {
    fn from(value: GenerationReport) -> Self {
        let skill_package_dir = value.skill_package_dir.or(value.skill_package_path);
        Self {
            status: value.status,
            skill_package_dir,
            files: value.files.into_iter().map(Into::into).collect(),
            checks: value.checks,
            input_summary: value.input_summary,
            suggestions: value.suggestions,
            agent_request: value.agent_request,
            runtime: value.runtime,
            stdout_summary: value.stdout_summary,
            stderr_summary: value.stderr_summary,
            failure_stage: value.failure_stage,
            error_message: value.error_message,
            created_at: value.created_at,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
enum ReportFile {
    Path(String),
    Summary(SkillFileSummary),
}

impl From<ReportFile> for SkillFileSummary {
    fn from(value: ReportFile) -> Self {
        match value {
            ReportFile::Path(path) => SkillFileSummary {
                path,
                bytes: None,
                content_preview: None,
            },
            ReportFile::Summary(summary) => summary,
        }
    }
}
