use crate::agent_orchestrator::{
    analyze_video_with_config_and_events, default_generate_skill_config, default_python_core_config,
    generate_skill_with_config, model_config_with_secret_env, plan_capabilities_with_config,
    register_model_secret as register_model_secret_in_registry, AgentRuntimeConfig,
    AnalyzeVideoRequest, AnalyzeVideoResult, GenerateSkillRequest, GenerateSkillResult,
    GenerationReportSummary, PlanCapabilitiesRequest,
};
use crate::capability_discovery::{
    discover_capabilities_from_roots, CapabilityDiscoveryOptions, CapabilityDiscoveryReport,
    SystemCommandRunner,
};
use crate::macos::accessibility::{PermissionReport, PermissionState};
use crate::macos::screen_capture::{CaptureTarget, RecordingSessionResult, StartRecordingInput};
use crate::macos::{accessibility, browser_url, clipboard, file_events};
use crate::skill_package::{
    create_session_dir, delete_session_artifacts, import_video_to_managed_session,
    install_skill_package, list_managed_sessions, list_managed_sessions_page,
    load_managed_session_artifacts, managed_skill_dir_from_session,
    save_session_verification_result, write_skill_package, HistorySessionEntry, InstallTarget,
    LoadedSessionArtifacts, SkillPackage,
};
use crate::skill_verifier::{
    verify_skill_package_from_session, VerificationResult, VerifySkillInput,
};
use crate::tool_installation::{
    execute_tool_installation as execute_tool_installation_command, ExecuteToolInstallationInput,
    ToolInstallationRecord,
};
use crate::video_processing::{
    preprocess_video_in_session_dir, PreprocessVideoInput, VideoPreprocessResult,
};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

const MAX_MODEL_MEDIA_BYTES: u64 = 5 * 1024 * 1024;
const MAX_MODEL_VIDEO_BYTES: u64 = 64 * 1024 * 1024;
const MAX_MODEL_CONFIG_BYTES: u64 = 64 * 1024;
const MAX_INSTALL_REPORT_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelMediaArtifact {
    pub data_url: String,
    pub mime_type: String,
}

#[tauri::command]
pub fn register_model_secret(api_key_ref: String, api_key: String) -> Result<(), String> {
    register_model_secret_in_registry(&api_key_ref, &api_key)
}

#[tauri::command]
pub fn read_model_media_artifact(
    app: tauri::AppHandle,
    session_id: String,
    path: String,
) -> Result<ModelMediaArtifact, String> {
    let sessions_root = managed_sessions_root(&app)?;
    read_model_media_artifact_from_root(&sessions_root, &session_id, &path)
}

#[tauri::command]
pub fn read_model_video_artifact(
    app: tauri::AppHandle,
    session_id: String,
    path: String,
) -> Result<ModelMediaArtifact, String> {
    let sessions_root = managed_sessions_root(&app)?;
    read_model_video_artifact_from_root(&sessions_root, &session_id, &path)
}

#[tauri::command]
pub fn load_model_config_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let config_path = model_config_file_path(&app)?;
    load_model_config_file_from_path(&config_path)
}

#[tauri::command]
pub fn discover_capabilities(
    app: tauri::AppHandle,
    task_related_commands: Option<Vec<String>>,
) -> Result<CapabilityDiscoveryReport, String> {
    let home_dir = app
        .path()
        .home_dir()
        .map_err(|err| format!("failed to resolve home directory: {err}"))?;
    let project_dir = std::env::current_dir()
        .map_err(|err| format!("failed to resolve current project directory: {err}"))?;
    let path_env = std::env::var("PATH").unwrap_or_default();
    discover_capabilities_from_roots(
        CapabilityDiscoveryOptions {
            path_env,
            home_dir,
            project_dir,
            task_related_commands: task_related_commands.unwrap_or_default(),
        },
        &SystemCommandRunner,
    )
}

pub fn load_model_config_file_from_path(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    reject_existing_symlink(path, "model config file")?;
    let metadata = std::fs::metadata(path)
        .map_err(|err| format!("failed to inspect model config file: {err}"))?;
    if metadata.len() > MAX_MODEL_CONFIG_BYTES {
        return Err("model config file is too large".to_string());
    }
    std::fs::read_to_string(path)
        .map(Some)
        .map_err(|err| format!("failed to read model config file: {err}"))
}

pub fn read_model_media_artifact_from_root(
    sessions_root: &Path,
    session_id: &str,
    path: &str,
) -> Result<ModelMediaArtifact, String> {
    validate_command_safe_name(session_id, "session id")?;
    let sessions_root = canonicalize_command_path(sessions_root, "sessions root")?;
    let session_dir =
        canonicalize_command_path(&sessions_root.join(session_id), "session directory")?;
    ensure_command_child_path(&sessions_root, &session_dir, "session directory")?;
    let keyframes_dir = session_dir.join("keyframes");
    reject_existing_symlink(&keyframes_dir, "keyframes directory")?;
    let keyframes_dir = canonicalize_command_path(&keyframes_dir, "keyframes directory")?;
    ensure_command_child_path(&session_dir, &keyframes_dir, "keyframes directory")?;

    let candidate = PathBuf::from(path);
    reject_existing_symlink(&candidate, "model media artifact")?;
    let candidate = canonicalize_command_path(&candidate, "model media artifact")?;
    ensure_command_child_path(&keyframes_dir, &candidate, "model media artifact")?;

    let mime_type = model_media_mime_type(&candidate)?;
    let metadata = std::fs::metadata(&candidate)
        .map_err(|err| format!("failed to inspect model media artifact: {err}"))?;
    if metadata.len() > MAX_MODEL_MEDIA_BYTES {
        return Err("model media artifact is too large".to_string());
    }
    let bytes = std::fs::read(&candidate)
        .map_err(|err| format!("failed to read model media artifact: {err}"))?;
    Ok(ModelMediaArtifact {
        data_url: format!("data:{mime_type};base64,{}", base64_encode(&bytes)),
        mime_type: mime_type.to_string(),
    })
}

pub fn read_model_video_artifact_from_root(
    sessions_root: &Path,
    session_id: &str,
    path: &str,
) -> Result<ModelMediaArtifact, String> {
    validate_command_safe_name(session_id, "session id")?;
    let sessions_root = canonicalize_command_path(sessions_root, "sessions root")?;
    let session_dir =
        canonicalize_command_path(&sessions_root.join(session_id), "session directory")?;
    ensure_command_child_path(&sessions_root, &session_dir, "session directory")?;

    let candidate = PathBuf::from(path);
    reject_existing_symlink(&candidate, "model video artifact")?;
    let candidate = canonicalize_command_path(&candidate, "model video artifact")?;
    ensure_command_child_path(&session_dir, &candidate, "model video artifact")?;

    let mime_type = model_video_mime_type(&candidate)?;
    let metadata = std::fs::metadata(&candidate)
        .map_err(|err| format!("failed to inspect model video artifact: {err}"))?;
    if metadata.len() > MAX_MODEL_VIDEO_BYTES {
        return Err("model video artifact is too large".to_string());
    }
    let bytes = std::fs::read(&candidate)
        .map_err(|err| format!("failed to read model video artifact: {err}"))?;
    Ok(ModelMediaArtifact {
        data_url: format!("data:{mime_type};base64,{}", base64_encode(&bytes)),
        mime_type: mime_type.to_string(),
    })
}

#[tauri::command]
pub fn save_skill_package(
    app: tauri::AppHandle,
    session_id: String,
    package: SkillPackage,
) -> Result<String, String> {
    let session_dir = managed_session_dir(&app, &session_id)?;
    let skill_packages_dir = session_dir.join("skill-package");
    std::fs::create_dir_all(&skill_packages_dir).map_err(|err| {
        format!(
            "failed to create skill package root {}: {err}",
            skill_packages_dir.display()
        )
    })?;
    write_skill_package(&skill_packages_dir, &package)
        .map(|path| path.to_string_lossy().to_string())
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateSkillCommandInput {
    pub session_id: String,
    pub task_model: serde_json::Value,
    pub capability_plan: serde_json::Value,
    #[serde(default)]
    pub agent_model_config: Option<serde_json::Value>,
    #[serde(default)]
    pub authorization_summary: Option<serde_json::Value>,
    #[serde(default)]
    pub verification_strategy: Option<serde_json::Value>,
    #[serde(default)]
    pub trace_summary: Option<serde_json::Value>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCapabilitiesCommandInput {
    pub session_id: String,
    pub task_model: serde_json::Value,
    #[serde(default)]
    pub trace_events: Vec<serde_json::Value>,
    #[serde(default)]
    pub options: serde_json::Value,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCapabilitiesCommandResult {
    pub capability_plan: serde_json::Value,
    pub report_path: String,
    pub report: serde_json::Value,
}

#[tauri::command]
pub fn plan_capabilities(
    app: tauri::AppHandle,
    input: PlanCapabilitiesCommandInput,
) -> Result<PlanCapabilitiesCommandResult, String> {
    let sessions_root = managed_sessions_root(&app)?;
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    let capability_env = write_plan_capabilities_inputs(&session_dir, &input)?;
    let report_path = session_dir.join("capability-plan-report.json");
    let request = PlanCapabilitiesRequest {
        session_dir: session_dir.clone(),
        options_path: Some(session_dir.join("capability-options.json")),
        report_path: Some(report_path),
        allowed_root: Some(sessions_root),
        timeout_seconds: 300,
        env: capability_env,
    };
    let result = plan_capabilities_with_config(&default_python_core_config(), &request)?;
    let plan_content = read_small_json_artifact_without_following_symlink(
        &session_dir.join("capability-plan.json"),
        "capability plan",
        MAX_INSTALL_REPORT_BYTES,
    )?;
    let capability_plan: serde_json::Value = serde_json::from_str(&plan_content)
        .map_err(|err| format!("capability plan is not readable: {err}"))?;
    Ok(PlanCapabilitiesCommandResult {
        capability_plan,
        report_path: result.report_path,
        report: result.report,
    })
}

#[tauri::command]
pub fn generate_skill(
    app: tauri::AppHandle,
    input: GenerateSkillCommandInput,
) -> Result<GenerateSkillResult, String> {
    let sessions_root = managed_sessions_root(&app)?;
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    write_generation_inputs(&session_dir, &input)?;
    let output_dir = session_dir.join("generated");
    let report_path = output_dir.join("generation-report.json");
    let config = default_generate_skill_config();
    let runtime_config = match load_agent_runtime_config(&app) {
        Ok(config) => config,
        Err(err) => {
            return write_invalid_runtime_config_generation_report(
                &output_dir,
                &report_path,
                &input,
                &err,
            )
        }
    };
    let (runtime_config, env) =
        runtime_config_for_generation_input(runtime_config, input.agent_model_config.as_ref());
    let request = GenerateSkillRequest {
        session_dir,
        output_dir,
        report_path: Some(report_path),
        allowed_root: Some(sessions_root),
        runtime_config,
        env,
    };
    generate_skill_with_config(&config, &request)
}

pub fn runtime_config_for_generation_input(
    runtime_config: Option<AgentRuntimeConfig>,
    agent_model_config: Option<&serde_json::Value>,
) -> (Option<AgentRuntimeConfig>, Vec<(String, String)>) {
    let Some(agent_model_config) = agent_model_config else {
        return (runtime_config, Vec::new());
    };
    let (model_config, env) = model_config_with_secret_env(agent_model_config);
    let mut runtime_config = runtime_config.unwrap_or_else(|| AgentRuntimeConfig {
        mode: "deepagent".to_string(),
        command: Vec::new(),
        model_config: serde_json::Value::Object(serde_json::Map::new()),
        workspace: None,
        skills: Vec::new(),
        skill_roots: Vec::new(),
        required_skill: Some("skill-creator".to_string()),
        timeout_seconds: 300,
    });
    runtime_config.model_config = model_config;
    (Some(runtime_config), env)
}

fn write_plan_capabilities_inputs(
    session_dir: &std::path::Path,
    input: &PlanCapabilitiesCommandInput,
) -> Result<Vec<(String, String)>, String> {
    write_json_artifact(session_dir, "task-model.json", &input.task_model)?;
    write_json_artifact(
        session_dir,
        "trace.json",
        &serde_json::Value::Array(input.trace_events.clone()),
    )?;
    let mut options = match &input.options {
        serde_json::Value::Object(_) => input.options.clone(),
        serde_json::Value::Null => serde_json::json!({}),
        _ => return Err("capability planning options must be a JSON object".to_string()),
    };
    let env = sanitize_capability_options_for_artifact(&mut options);
    write_json_artifact(session_dir, "capability-options.json", &options)?;
    Ok(env)
}

fn sanitize_capability_options_for_artifact(
    options: &mut serde_json::Value,
) -> Vec<(String, String)> {
    let mut env = Vec::new();
    if options
        .get("allowedNetworkSearch")
        .and_then(|value| value.as_bool())
        == Some(true)
    {
        env.push((
            "MIMIC_CAPABILITY_NETWORK_AUTHORIZED".to_string(),
            "1".to_string(),
        ));
    }

    let Some(model_config) = options
        .get_mut("modelConfig")
        .filter(|value| value.is_object())
    else {
        return env;
    };
    let (sanitized, model_env) = model_config_with_secret_env(model_config);
    *model_config = sanitized;
    env.extend(model_env);
    env
}

#[cfg(test)]
mod tests {
    use super::sanitize_capability_options_for_artifact;

    #[test]
    fn capability_options_do_not_authorize_network_search_by_default() {
        let mut options = serde_json::json!({
            "allowedNetworkSearch": false,
            "allowedInstall": true,
            "modelConfig": {"provider": "local"}
        });

        let env = sanitize_capability_options_for_artifact(&mut options);

        assert!(!env
            .iter()
            .any(|(key, _)| key == "MIMIC_CAPABILITY_NETWORK_AUTHORIZED"));
        assert!(!env.iter().any(|(key, _)| key.contains("INSTALL")));
        assert_eq!(options["allowedNetworkSearch"], false);
        assert_eq!(options["allowedInstall"], true);
    }

    #[test]
    fn capability_options_bridge_authorized_network_search_to_python_env() {
        let mut options = serde_json::json!({
            "allowedNetworkSearch": true,
            "allowedInstall": false,
            "modelConfig": {"provider": "local"}
        });

        let env = sanitize_capability_options_for_artifact(&mut options);

        assert!(env.contains(&(
            "MIMIC_CAPABILITY_NETWORK_AUTHORIZED".to_string(),
            "1".to_string()
        )));
        assert!(!env.iter().any(|(key, _)| key.contains("INSTALL")));
        assert_eq!(options["allowedNetworkSearch"], true);
        assert_eq!(options["allowedInstall"], false);
    }
}

fn write_invalid_runtime_config_generation_report(
    output_dir: &std::path::Path,
    report_path: &std::path::Path,
    input: &GenerateSkillCommandInput,
    error_message: &str,
) -> Result<GenerateSkillResult, String> {
    std::fs::create_dir_all(output_dir).map_err(|err| {
        format!(
            "failed to create generation output directory {}: {err}",
            output_dir.display()
        )
    })?;
    let input_summary = generation_input_summary(input);
    let report_json = serde_json::json!({
        "status": "failed",
        "failureStage": "agent",
        "errorMessage": error_message,
        "suggestions": [
            "Check app data agent-runtime.json and retry generation.",
            "Use a JSON object with mode, command argv, and timeoutSeconds."
        ],
        "inputSummary": input_summary,
        "agentRequest": {
            "agent": "anthropic",
            "requiredSkill": "skill-creator",
            "runtimeNote": "Python Agent 编排层请求 Anthropic skill-creator。",
            "summary": ["使用 Anthropic skill-creator 技能创建/更新技能。"]
        },
        "runtime": {
            "mode": "agent",
            "label": "真实 Agent runtime",
            "configured": false,
            "requiredSkill": "skill-creator"
        }
    });
    let content = serde_json::to_vec_pretty(&report_json)
        .map_err(|err| format!("failed to serialize failed generation report: {err}"))?;
    write_file_without_following_symlink(report_path, &content)?;
    Ok(GenerateSkillResult {
        skill_package_dir: output_dir
            .join("skill-package")
            .to_string_lossy()
            .to_string(),
        report_path: report_path.to_string_lossy().to_string(),
        files: Vec::new(),
        report: GenerationReportSummary {
            status: Some("failed".to_string()),
            skill_package_dir: None,
            files: Vec::new(),
            checks: Vec::new(),
            input_summary,
            suggestions: vec![
                "Check app data agent-runtime.json and retry generation.".to_string(),
                "Use a JSON object with mode, command argv, and timeoutSeconds.".to_string(),
            ],
            agent_request: Some(serde_json::json!({
                "agent": "anthropic",
                "requiredSkill": "skill-creator",
                "runtimeNote": "Python Agent 编排层请求 Anthropic skill-creator。",
                "summary": ["使用 Anthropic skill-creator 技能创建/更新技能。"]
            })),
            runtime: Some(serde_json::json!({
                "mode": "agent",
                "label": "真实 Agent runtime",
                "configured": false,
                "requiredSkill": "skill-creator"
            })),
            stdout_summary: None,
            stderr_summary: None,
            failure_stage: Some("agent".to_string()),
            error_message: Some(error_message.to_string()),
            created_at: None,
        },
    })
}

fn generation_input_summary(input: &GenerateSkillCommandInput) -> Vec<String> {
    let mut summary = Vec::new();
    if let Some(goal) = input
        .task_model
        .get("goal")
        .and_then(|value| value.as_str())
    {
        summary.push(format!("Task model: {goal}"));
    } else {
        summary.push("Task model: task-model.json".to_string());
    }
    if let Some(selected) = input
        .capability_plan
        .get("selectedCandidateId")
        .and_then(|value| value.as_str())
    {
        summary.push(format!("Capability plan: selected {selected}"));
    } else {
        summary.push("Capability plan: capability-plan.json".to_string());
    }
    if input.authorization_summary.is_some() {
        summary.push("Authorization summary: authorization-summary.json".to_string());
    }
    if input.verification_strategy.is_some() {
        summary.push("Verification strategy: verification-strategy.json".to_string());
    }
    if input.agent_model_config.is_some() {
        summary.push("Agent model config: agent-model-config.json".to_string());
    }
    summary
}

fn write_generation_inputs(
    session_dir: &std::path::Path,
    input: &GenerateSkillCommandInput,
) -> Result<(), String> {
    write_json_artifact(session_dir, "task-model.json", &input.task_model)?;
    write_json_artifact(session_dir, "capability-plan.json", &input.capability_plan)?;
    if let Some(value) = &input.agent_model_config {
        write_json_artifact(
            session_dir,
            "agent-model-config.json",
            &redact_agent_model_config_for_artifact(value),
        )?;
    }
    if let Some(value) = &input.authorization_summary {
        write_json_artifact(session_dir, "authorization-summary.json", value)?;
    }
    if let Some(value) = &input.verification_strategy {
        write_json_artifact(session_dir, "verification-strategy.json", value)?;
    }
    if let Some(value) = &input.trace_summary {
        write_json_artifact(session_dir, "trace-summary.json", value)?;
    }
    Ok(())
}

pub fn redact_agent_model_config_for_artifact(value: &serde_json::Value) -> serde_json::Value {
    let mut redacted = value.clone();
    redact_sensitive_json_fields(&mut redacted);
    redacted
}

fn redact_sensitive_json_fields(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if is_sensitive_json_key(key) {
                    *child = serde_json::Value::String("[REDACTED]".to_string());
                } else {
                    redact_sensitive_json_fields(child);
                }
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                redact_sensitive_json_fields(item);
            }
        }
        serde_json::Value::String(text) => {
            *text = redact_sensitive_string_value(text);
        }
        _ => {}
    }
}

fn is_sensitive_json_key(key: &str) -> bool {
    let normalized = key
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    if matches!(normalized.as_str(), "apikeyref" | "api_key_ref") {
        return false;
    }
    normalized == "apikey"
        || normalized == "apitoken"
        || normalized == "token"
        || normalized == "auth"
        || normalized == "authorization"
        || normalized == "authheader"
        || normalized.ends_with("token")
        || normalized.ends_with("authorization")
        || normalized.ends_with("authheader")
        || normalized.contains("secret")
        || normalized.contains("password")
        || normalized.contains("credential")
        || normalized.contains("privatekey")
}

fn redact_sensitive_string_value(value: &str) -> String {
    let mut redacted = redact_bearer_tokens(value);
    for prefix in [
        "sk-",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "github_pat_",
        "npm_",
        "gsk_",
        "glpat-",
        "hf_",
        "xoxb-",
        "xoxp-",
        "AKIA",
        "AIza",
    ] {
        redacted = redact_token_prefix(&redacted, prefix);
    }
    redacted
}

fn redact_bearer_tokens(value: &str) -> String {
    let mut redacted = String::with_capacity(value.len());
    let mut rest = value;
    loop {
        let Some(index) = rest.to_ascii_lowercase().find("bearer ") else {
            redacted.push_str(rest);
            break;
        };
        let (before, after_before) = rest.split_at(index);
        redacted.push_str(before);
        let (bearer, after_bearer) = after_before.split_at("Bearer ".len());
        redacted.push_str(bearer);
        redacted.push_str("[REDACTED]");
        let consumed = token_len(after_bearer);
        rest = &after_bearer[consumed..];
    }
    redacted
}

fn redact_token_prefix(value: &str, prefix: &str) -> String {
    let mut redacted = String::with_capacity(value.len());
    let mut rest = value;
    loop {
        let Some(index) = rest.find(prefix) else {
            redacted.push_str(rest);
            break;
        };
        let (before, after_before) = rest.split_at(index);
        redacted.push_str(before);
        redacted.push_str("[REDACTED]");
        let consumed = token_len(after_before);
        rest = &after_before[consumed..];
    }
    redacted
}

fn token_len(value: &str) -> usize {
    value
        .char_indices()
        .find_map(|(index, character)| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.') {
                None
            } else {
                Some(index)
            }
        })
        .unwrap_or(value.len())
}

fn write_json_artifact(
    session_dir: &std::path::Path,
    filename: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    let path = session_dir.join(filename);
    let content = serde_json::to_vec_pretty(value)
        .map_err(|err| format!("failed to serialize {filename}: {err}"))?;
    write_file_without_following_symlink(&path, &content)
}

fn write_file_without_following_symlink(
    path: &std::path::Path,
    content: &[u8],
) -> Result<(), String> {
    reject_existing_symlink(path, "json artifact")?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(path)
        .map_err(|err| format!("failed to safely write {}: {err}", path.display()))?;
    file.write_all(content)
        .map_err(|err| format!("failed to write {}: {err}", path.display()))
}

fn reject_existing_symlink(path: &std::path::Path, label: &str) -> Result<(), String> {
    if let Ok(metadata) = std::fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(format!("unsafe {label}: {} is a symlink", path.display()));
        }
    }
    Ok(())
}

fn validate_command_safe_name(value: &str, label: &str) -> Result<(), String> {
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

fn canonicalize_command_path(path: &Path, label: &str) -> Result<PathBuf, String> {
    path.canonicalize()
        .map_err(|err| format!("failed to canonicalize {label}: {err}"))
}

fn ensure_command_child_path(root: &Path, target: &Path, label: &str) -> Result<(), String> {
    if !target.starts_with(root) {
        return Err(format!("unsafe {label}"));
    }
    Ok(())
}

fn model_media_mime_type(path: &Path) -> Result<&'static str, String> {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => Ok("image/png"),
        Some("jpg") | Some("jpeg") => Ok("image/jpeg"),
        Some("webp") => Ok("image/webp"),
        _ => Err("unsupported model media artifact extension".to_string()),
    }
}

fn model_video_mime_type(path: &Path) -> Result<&'static str, String> {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => Ok("video/mp4"),
        Some("mov") => Ok("video/quicktime"),
        Some("webm") => Ok("video/webm"),
        _ => Err("unsupported model video artifact extension".to_string()),
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        output.push(TABLE[(b0 >> 2) as usize] as char);
        output.push(TABLE[(((b0 & 0b0000_0011) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            output.push(TABLE[(((b1 & 0b0000_1111) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[(b2 & 0b0011_1111) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

#[tauri::command]
pub fn import_video(
    app: tauri::AppHandle,
    session_id: String,
    source_path: String,
) -> Result<String, String> {
    let sessions_root = managed_sessions_root(&app)?;
    let source_path_buf = PathBuf::from(&source_path);
    let imported_path =
        import_video_to_managed_session(&sessions_root, &session_id, source_path_buf.as_path())
            .map_err(localize_video_import_error)?;
    let session_dir = managed_session_dir(&app, &session_id)?;
    write_imported_video_session_json(&session_dir, &session_id, &source_path, &imported_path)?;
    Ok(imported_path.to_string_lossy().to_string())
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillInput {
    pub session_id: String,
    pub package_name: String,
    pub target: InstallTarget,
}

#[tauri::command]
pub fn install_skill(app: tauri::AppHandle, input: InstallSkillInput) -> Result<String, String> {
    let sessions_root = managed_sessions_root(&app)?;
    let target_root = managed_install_target_root(&app, input.target)?;
    install_skill_from_managed_session(
        &sessions_root,
        &target_root,
        &input.session_id,
        &input.package_name,
        input.target,
    )
}

pub fn install_skill_from_managed_session(
    sessions_root: &std::path::Path,
    target_root: &std::path::Path,
    session_id: &str,
    package_name: &str,
    target: InstallTarget,
) -> Result<String, String> {
    ensure_generation_report_allows_install(sessions_root, session_id)?;
    ensure_verification_report_allows_install(sessions_root, session_id)?;
    let source_dir = managed_skill_dir_from_session(sessions_root, session_id, package_name)?;
    install_skill_package(&source_dir, target_root, target)
        .map(|path| path.to_string_lossy().to_string())
}

fn ensure_verification_report_allows_install(
    sessions_root: &std::path::Path,
    session_id: &str,
) -> Result<(), String> {
    let session_dir = create_session_dir(sessions_root, session_id)?;
    let verification_path = session_dir.join("verification.json");
    let content = read_small_json_artifact_without_following_symlink(
        &verification_path,
        "verification report",
        MAX_INSTALL_REPORT_BYTES,
    )
    .map_err(|err| {
        format!(
            "verification report is required before installing generated skills: {}: {err}",
            verification_path.display()
        )
    })?;
    let value: serde_json::Value = serde_json::from_str(&content).map_err(|err| {
        format!(
            "verification report is not readable; refusing normal install {}: {err}",
            verification_path.display()
        )
    })?;
    let status = value.get("status").and_then(|status| status.as_str());
    let execution_status = value
        .get("executionResult")
        .and_then(|execution| execution.get("status"))
        .and_then(|status| status.as_str());
    let mode = value.get("mode").and_then(|mode| mode.as_str());
    if mode != Some("sandbox") || status != Some("passed") || execution_status != Some("passed") {
        return Err(
            "verification report does not show a passed sandbox execution; refusing normal install"
                .to_string(),
        );
    }
    Ok(())
}

fn ensure_generation_report_allows_install(
    sessions_root: &std::path::Path,
    session_id: &str,
) -> Result<(), String> {
    let session_dir = create_session_dir(sessions_root, session_id)?;
    let report_path = session_dir.join("generated").join("generation-report.json");
    let content = read_small_json_artifact_without_following_symlink(
        &report_path,
        "generation report",
        MAX_INSTALL_REPORT_BYTES,
    )
    .map_err(|err| {
        format!(
            "generation report is required before installing generated skills: {}: {err}",
            report_path.display()
        )
    })?;
    let value: serde_json::Value = serde_json::from_str(&content).map_err(|err| {
        format!(
            "generation report is not readable; refusing normal install {}: {err}",
            report_path.display()
        )
    })?;
    if value.get("status").and_then(|status| status.as_str()) != Some("succeeded") {
        return Err(
            "generation report does not show a succeeded generation; refusing normal install"
                .to_string(),
        );
    }
    Ok(())
}

fn read_small_json_artifact_without_following_symlink(
    path: &std::path::Path,
    label: &str,
    max_bytes: u64,
) -> Result<String, String> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(path)
        .map_err(|err| format!("failed to safely open {label}: {err}"))?;
    let metadata = file
        .metadata()
        .map_err(|err| format!("failed to inspect {label}: {err}"))?;
    if !metadata.is_file() {
        return Err(format!("{label} is not a regular file"));
    }
    if metadata.len() > max_bytes {
        return Err(format!("{label} is too large"));
    }
    let mut content = String::new();
    file.take(max_bytes + 1)
        .read_to_string(&mut content)
        .map_err(|err| format!("failed to read {label}: {err}"))?;
    if content.len() as u64 > max_bytes {
        return Err(format!("{label} is too large"));
    }
    Ok(content)
}

#[tauri::command]
pub fn export_skill_package(
    app: tauri::AppHandle,
    session_id: String,
    package_name: String,
) -> Result<String, String> {
    let sessions_root = managed_sessions_root(&app)?;
    let exports_root = managed_exports_root(&app)?;
    crate::skill_package::export_skill_package(
        &sessions_root,
        &exports_root,
        &session_id,
        &package_name,
    )
    .map(|path| path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn open_export_archive_directory(
    app: tauri::AppHandle,
    session_id: String,
    package_name: String,
) -> Result<(), String> {
    let exports_root = managed_exports_root(&app)?;
    let archive_path = crate::skill_package::managed_export_archive_path(
        &exports_root,
        &session_id,
        &package_name,
    )?;
    let metadata = std::fs::symlink_metadata(&archive_path).map_err(|err| {
        format!(
            "failed to locate export archive {}: {err}",
            archive_path.display()
        )
    })?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "unsafe export archive: {} is a symlink",
            archive_path.display()
        ));
    }
    if !metadata.is_file() {
        return Err(format!(
            "export archive is not a file: {}",
            archive_path.display()
        ));
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&archive_path)
            .status()
            .map_err(|err| format!("failed to reveal {}: {err}", archive_path.display()))
            .and_then(|status| {
                if status.success() {
                    Ok(())
                } else {
                    Err(format!(
                        "failed to reveal {}: command exited with {status}",
                        archive_path.display()
                    ))
                }
            })
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("opening export directories is only implemented for macOS in this build".to_string())
    }
}

#[tauri::command]
pub fn open_skill_directory(
    app: tauri::AppHandle,
    session_id: String,
    package_name: String,
) -> Result<(), String> {
    let sessions_root = managed_sessions_root(&app)?;
    let source_dir = managed_skill_dir_from_session(&sessions_root, &session_id, &package_name)?;

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&source_dir)
            .status()
            .map_err(|err| format!("failed to open {}: {err}", source_dir.display()))
            .and_then(|status| {
                if status.success() {
                    Ok(())
                } else {
                    Err(format!(
                        "failed to open {}: command exited with {status}",
                        source_dir.display()
                    ))
                }
            })
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("opening directories is only implemented for macOS in this build".to_string())
    }
}

#[tauri::command]
pub fn delete_session(app: tauri::AppHandle, session_id: String) -> Result<(), String> {
    let sessions_root = managed_sessions_root(&app)?;
    delete_session_artifacts(&sessions_root, &session_id)
}

#[tauri::command]
pub fn list_sessions(app: tauri::AppHandle) -> Result<Vec<HistorySessionEntry>, String> {
    let sessions_root = managed_sessions_root(&app)?;
    list_managed_sessions(&sessions_root)
}

#[tauri::command]
pub fn list_sessions_page(
    app: tauri::AppHandle,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<Vec<HistorySessionEntry>, String> {
    let sessions_root = managed_sessions_root(&app)?;
    list_managed_sessions_page(&sessions_root, offset.unwrap_or(0), limit.unwrap_or(200))
}

#[tauri::command]
pub fn load_session_artifacts(
    app: tauri::AppHandle,
    session_id: String,
) -> Result<LoadedSessionArtifacts, String> {
    let sessions_root = managed_sessions_root(&app)?;
    load_managed_session_artifacts(&sessions_root, &session_id)
}

#[tauri::command]
pub fn save_verification_result(
    app: tauri::AppHandle,
    session_id: String,
    verification: serde_json::Value,
) -> Result<String, String> {
    let sessions_root = managed_sessions_root(&app)?;
    save_session_verification_result(&sessions_root, &session_id, &verification)
        .map(|path| path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn verify_skill(
    app: tauri::AppHandle,
    input: VerifySkillInput,
) -> Result<VerificationResult, String> {
    let sessions_root = managed_sessions_root(&app)?;
    verify_skill_package_from_session(&sessions_root, input)
}

#[tauri::command]
pub fn execute_tool_installation(
    app: tauri::AppHandle,
    input: ExecuteToolInstallationInput,
) -> Result<ToolInstallationRecord, String> {
    execute_tool_installation_command(app, input)
}

#[tauri::command]
pub fn preprocess_video(
    app: tauri::AppHandle,
    input: PreprocessVideoInput,
) -> Result<VideoPreprocessResult, String> {
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    preprocess_video_in_session_dir(&session_dir, input)
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeVideoInput {
    pub session_id: String,
    pub video_path: String,
    pub video_source_kind: String,
    pub goal_description: String,
    pub model_config: serde_json::Value,
    #[serde(default)]
    pub context_events: Vec<serde_json::Value>,
}

#[tauri::command]
pub fn analyze_video(
    app: tauri::AppHandle,
    input: AnalyzeVideoInput,
) -> Result<AnalyzeVideoResult, String> {
    let sessions_root = managed_sessions_root(&app)?;
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    let mut model_config = input.model_config;
    if let Some(object) = model_config.as_object_mut() {
        object.insert(
            "contextEvents".to_string(),
            serde_json::Value::Array(input.context_events),
        );
    }
    let event_session_id = input.session_id.clone();
    let event_app = app.clone();
    let mut emit_analysis_event = move |mut event: serde_json::Value| {
        if let Some(object) = event.as_object_mut() {
            object.insert(
                "sessionId".to_string(),
                serde_json::Value::String(event_session_id.clone()),
            );
        }
        let _ = event_app.emit("video-analysis-event", event);
    };
    analyze_video_with_config_and_events(
        &default_python_core_config(),
        &AnalyzeVideoRequest {
            session_id: input.session_id,
            session_dir: session_dir.clone(),
            video_path: PathBuf::from(input.video_path),
            video_source_kind: input.video_source_kind,
            goal_description: input.goal_description,
            model_config,
            report_path: Some(session_dir.join("video-analysis-report.json")),
            allowed_root: Some(sessions_root),
            timeout_seconds: 300,
        },
        Some(&mut emit_analysis_event),
    )
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRecordingVideoInput {
    pub session_id: String,
    pub recording_path: String,
    pub file_name: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRecordingVideo {
    pub session_id: String,
    pub display_name: String,
    pub video_path: String,
}

#[tauri::command]
pub fn save_recording_video(
    app: tauri::AppHandle,
    input: SaveRecordingVideoInput,
) -> Result<SavedRecordingVideo, String> {
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    save_recording_video_in_session_dir(&session_dir, input)
}

fn save_recording_video_in_session_dir(
    session_dir: &std::path::Path,
    input: SaveRecordingVideoInput,
) -> Result<SavedRecordingVideo, String> {
    reject_existing_symlink(session_dir, "recording session directory")?;
    let canonical_session = session_dir
        .canonicalize()
        .map_err(|err| format!("failed to canonicalize session directory: {err}"))?;
    let source_path = PathBuf::from(&input.recording_path);
    reject_existing_symlink(&source_path, "recording video")?;
    let canonical_source = source_path.canonicalize().map_err(|err| {
        format!(
            "recording video does not exist: {} ({err})",
            source_path.display()
        )
    })?;
    ensure_command_child_path(&canonical_session, &canonical_source, "recording video")?;

    let source_name = canonical_source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "recording video filename is invalid".to_string())?;
    if !source_name.starts_with("source-video.") {
        return Err(format!(
            "recording video must be a managed source-video.* artifact: {}",
            canonical_source.display()
        ));
    }

    let extension = canonical_source
        .extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| !extension.trim().is_empty())
        .unwrap_or("mov");
    let display_name = sanitize_recording_display_name(&input.file_name, extension);
    let target_path = canonical_session.join(&display_name);
    ensure_command_child_path(&canonical_session, &target_path, "renamed recording video")?;
    reject_existing_symlink(&target_path, "renamed recording video")?;
    if target_path.exists() && target_path != canonical_source {
        return Err(format!(
            "recording video filename already exists: {}",
            display_name
        ));
    }
    if target_path != canonical_source {
        std::fs::rename(&canonical_source, &target_path).map_err(|err| {
            format!(
                "failed to rename recording video {} to {}: {err}",
                canonical_source.display(),
                target_path.display()
            )
        })?;
    }
    update_recording_video_metadata(&canonical_session, &target_path)?;
    Ok(SavedRecordingVideo {
        session_id: input.session_id,
        display_name,
        video_path: target_path.to_string_lossy().to_string(),
    })
}

fn sanitize_recording_display_name(file_name: &str, extension: &str) -> String {
    let fallback = format!("source-video.{extension}");
    let base_name = std::path::Path::new(file_name.trim())
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .trim();
    let cleaned: String = base_name
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '\0' => '-',
            _ => ch,
        })
        .collect();
    let cleaned = cleaned.trim_matches(['.', ' ']).trim();
    if cleaned.is_empty() {
        return fallback;
    }
    let expected_suffix = format!(".{extension}");
    if cleaned
        .to_ascii_lowercase()
        .ends_with(&expected_suffix.to_ascii_lowercase())
    {
        cleaned.to_string()
    } else {
        format!("{cleaned}.{extension}")
    }
}

fn update_recording_video_metadata(
    session_dir: &std::path::Path,
    video_path: &std::path::Path,
) -> Result<(), String> {
    update_json_video_path(&session_dir.join("session.json"), video_path)?;
    update_json_video_path(&session_dir.join("recording-session.json"), video_path)?;
    Ok(())
}

fn update_json_video_path(
    path: &std::path::Path,
    video_path: &std::path::Path,
) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    reject_existing_symlink(path, "recording metadata json")?;
    let content = std::fs::read_to_string(path)
        .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
    let mut value: serde_json::Value = serde_json::from_str(&content)
        .map_err(|err| format!("failed to parse {}: {err}", path.display()))?;
    let video_path_value = serde_json::json!(video_path.to_string_lossy().to_string());
    if let Some(source) = value
        .get_mut("videoSource")
        .and_then(serde_json::Value::as_object_mut)
    {
        source.insert("recordingPath".to_string(), video_path_value.clone());
    }
    if let Some(artifacts) = value
        .get_mut("artifacts")
        .and_then(serde_json::Value::as_object_mut)
    {
        artifacts.insert("videoPath".to_string(), video_path_value.clone());
    }
    if value.get("videoPath").is_some() {
        value["videoPath"] = video_path_value;
    }
    let bytes = serde_json::to_vec_pretty(&value)
        .map_err(|err| format!("failed to serialize {}: {err}", path.display()))?;
    write_file_without_following_symlink(path, &bytes)
}

#[tauri::command]
pub fn start_recording_session(
    app: tauri::AppHandle,
    mut input: StartRecordingInput,
) -> Result<RecordingSessionResult, String> {
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    input.session_dir = session_dir.to_string_lossy().to_string();
    crate::macos::screen_capture::start_recording_session(input)
}

#[tauri::command]
pub fn stop_recording_session(session_id: String) -> Result<RecordingSessionResult, String> {
    crate::macos::screen_capture::stop_recording_session(&session_id)
}

#[tauri::command]
pub fn check_permissions() -> Result<PermissionReport, String> {
    crate::macos::accessibility::check_permissions()
}

#[tauri::command]
pub fn check_screen_recording_permission() -> PermissionState {
    crate::macos::accessibility::check_screen_recording_permission()
}

#[tauri::command]
pub fn list_capture_targets() -> Result<Vec<CaptureTarget>, String> {
    crate::macos::screen_capture::list_capture_targets()
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextCollectorCommandInput {
    pub session_id: String,
    #[serde(default = "default_context_snapshot_phase")]
    pub phase: String,
    pub collectors: serde_json::Value,
    #[serde(default)]
    pub file_event_directories: Vec<String>,
    #[serde(default)]
    pub terminal_import_summary: Option<String>,
    #[serde(default)]
    pub now_ms: Option<u64>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectorCommandState {
    pub enabled: bool,
    pub authorized: bool,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextCollectorSkip {
    pub collector: String,
    pub reason: String,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextEvent {
    pub id: String,
    pub timestamp_ms: u64,
    pub source: String,
    pub summary: String,
    pub payload: serde_json::Value,
    pub sensitivity: String,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextCollectorSnapshotResult {
    pub session_id: String,
    pub context_events_path: String,
    pub events: Vec<ContextEvent>,
    pub started_collectors: Vec<String>,
    pub skipped_collectors: Vec<ContextCollectorSkip>,
}

#[tauri::command]
pub fn snapshot_context_collectors(
    app: tauri::AppHandle,
    input: ContextCollectorCommandInput,
) -> Result<ContextCollectorSnapshotResult, String> {
    let session_dir = managed_session_dir(&app, &input.session_id)?;
    snapshot_context_collectors_in_session_dir(&session_dir, input)
}

pub fn snapshot_context_collectors_in_session_dir(
    session_dir: &std::path::Path,
    input: ContextCollectorCommandInput,
) -> Result<ContextCollectorSnapshotResult, String> {
    reject_existing_symlink(session_dir, "context collector session directory")?;
    if !session_dir.is_dir() {
        return Err(format!(
            "context collector session directory does not exist: {}",
            session_dir.display()
        ));
    }

    let states = parse_collector_states(&input.collectors);
    let mut events = Vec::new();
    let mut started_collectors = Vec::new();
    let mut skipped_collectors = Vec::new();
    let mut file_watcher_started = false;
    let timestamp_ms = input.now_ms.unwrap_or_else(current_timestamp_millis);
    let mut next_event =
        |source: &str, summary: String, payload: serde_json::Value, sensitivity: &str| {
            let index = events.len() + 1;
            events.push(ContextEvent {
                id: format!(
                    "ctx-{}-{}-{index}",
                    sanitize_event_id_part(&input.phase),
                    source
                ),
                timestamp_ms,
                source: source.to_string(),
                summary,
                payload,
                sensitivity: sensitivity.to_string(),
            });
        };

    if collector_allowed(&states, "browser-url", false) {
        match browser_url::snapshot_current_url() {
            Ok(Some(event)) => {
                started_collectors.push("browser-url".to_string());
                let summary = format!(
                    "浏览器 URL：{} 当前标签 {}",
                    browser_label(&event.app_bundle_id),
                    event.url
                );
                next_event(
                    "browser-url",
                    summary,
                    serde_json::json!({
                        "appBundleId": event.app_bundle_id,
                        "url": event.url,
                        "title": event.title,
                        "adapter": "safari-chrome-applescript-current-tab",
                        "scope": "仅采样 Safari/Chrome 当前标签，不读取浏览器历史"
                    }),
                    "sensitive",
                );
            }
            Ok(None) => skipped_collectors.push(skip("browser-url", "adapter-unavailable")),
            Err(message) => skipped_collectors.push(skip("browser-url", &message)),
        }
    } else if collector_enabled(&states, "browser-url") {
        skipped_collectors.push(skip("browser-url", "not-authorized"));
    }

    if collector_allowed(&states, "accessibility", false)
        || collector_allowed(&states, "window-title", false)
    {
        match accessibility::snapshot_frontmost_app() {
            Ok(Some(event)) => {
                started_collectors.push("accessibility".to_string());
                let summary = match &event.window_title {
                    Some(title) => format!("前台窗口：{} - {}", event.app_name, title),
                    None => format!("前台应用：{}", event.app_name),
                };
                next_event(
                    "accessibility",
                    summary,
                    serde_json::json!({
                        "appName": event.app_name,
                        "windowTitle": event.window_title,
                        "scope": "仅前台 app/window/focus 摘要，不保存完整控件树"
                    }),
                    "sensitive",
                );
            }
            Ok(None) => {
                skipped_collectors.push(skip("accessibility", "permission-or-adapter-unavailable"))
            }
            Err(message) => skipped_collectors.push(skip("accessibility", &message)),
        }
    } else if collector_enabled(&states, "accessibility")
        || collector_enabled(&states, "window-title")
    {
        skipped_collectors.push(skip("accessibility", "not-authorized"));
    }

    if collector_allowed(&states, "clipboard", true) {
        match clipboard::snapshot_clipboard_summary() {
            Ok(Some(event)) => {
                started_collectors.push("clipboard".to_string());
                let sensitivity = if event.contains_secret {
                    "secret"
                } else {
                    "sensitive"
                };
                next_event(
                    "clipboard",
                    event.summary.clone(),
                    serde_json::json!({
                        "contentType": event.content_type,
                        "summaryOnly": true,
                        "fullContentSaved": false
                    }),
                    sensitivity,
                );
            }
            Ok(None) => skipped_collectors.push(skip("clipboard", "empty")),
            Err(message) => skipped_collectors.push(skip("clipboard", &message)),
        }
    }

    if collector_allowed(&states, "file-event", false) {
        if input.phase == "start" {
            match file_events::start_watcher(&input.session_id, &input.file_event_directories) {
                Ok(()) => {
                    file_watcher_started = true;
                    started_collectors.push("file-event".to_string());
                }
                Err(reason) => skipped_collectors.push(skip("file-event", &reason)),
            }
        } else if input.phase == "stop" {
            match file_events::stop_watcher(&input.session_id) {
                Ok(file_events) => {
                    if !file_events.is_empty() {
                        started_collectors.push("file-event".to_string());
                    }
                    for event in file_events {
                        next_event(
                            "file-event",
                            format!("文件事件：{} {}", event.kind, event.path),
                            serde_json::json!({
                                "pathSummary": event.path,
                                "relativePath": event.relative_path,
                                "kind": event.kind,
                                "scope": "仅用户显式授权目录；未保存绝对路径"
                            }),
                            "sensitive",
                        );
                    }
                }
                Err(reason) => skipped_collectors.push(skip("file-event", &reason)),
            }
        } else if input.file_event_directories.is_empty() {
            skipped_collectors.push(skip("file-event", "needs-directory"));
        } else {
            skipped_collectors.push(skip("file-event", "watcher-requires-start-stop"));
        }
    } else if collector_enabled(&states, "file-event") {
        skipped_collectors.push(skip("file-event", "not-authorized"));
    }

    if collector_allowed(&states, "terminal", false) {
        if let Some(summary) = input
            .terminal_import_summary
            .as_deref()
            .map(str::trim)
            .filter(|summary| !summary.is_empty())
        {
            started_collectors.push("terminal".to_string());
            next_event(
                "terminal",
                format!("终端命令摘要（显式导入）：{summary}"),
                serde_json::json!({
                    "summary": summary,
                    "explicitImport": true,
                    "shellHistoryRead": false
                }),
                "sensitive",
            );
        } else {
            skipped_collectors.push(skip("terminal", "needs-explicit-import"));
        }
    } else if collector_enabled(&states, "terminal") {
        skipped_collectors.push(skip("terminal", "not-authorized"));
    }

    started_collectors.sort();
    started_collectors.dedup();
    let context_events_path = session_dir.join("context-events.jsonl");
    let wrote_events = !events.is_empty();
    if wrote_events {
        if let Err(err) = append_context_events_jsonl(&context_events_path, &events) {
            cleanup_started_file_watcher(&input, file_watcher_started);
            return Err(err);
        }
    }
    if let Err(err) = update_session_context_metadata(
        session_dir,
        &input.collectors,
        wrote_events.then_some(context_events_path.as_path()),
    ) {
        cleanup_started_file_watcher(&input, file_watcher_started);
        return Err(err);
    }

    Ok(ContextCollectorSnapshotResult {
        session_id: input.session_id,
        context_events_path: context_events_path.to_string_lossy().to_string(),
        events,
        started_collectors,
        skipped_collectors,
    })
}

fn default_context_snapshot_phase() -> String {
    "snapshot".to_string()
}

fn cleanup_started_file_watcher(input: &ContextCollectorCommandInput, started: bool) {
    if started && input.phase == "start" {
        let _ = file_events::stop_watcher(&input.session_id);
    }
}

fn parse_collector_states(value: &serde_json::Value) -> BTreeMap<String, CollectorCommandState> {
    value
        .as_object()
        .map(|object| {
            object
                .iter()
                .map(|(collector, state)| {
                    let enabled = state
                        .get("enabled")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false);
                    let authorized = state
                        .get("authorized")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false);
                    (
                        collector.to_string(),
                        CollectorCommandState {
                            enabled,
                            authorized,
                        },
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

fn collector_enabled(states: &BTreeMap<String, CollectorCommandState>, collector: &str) -> bool {
    states
        .get(collector)
        .map(|state| state.enabled)
        .unwrap_or(false)
}

fn collector_allowed(
    states: &BTreeMap<String, CollectorCommandState>,
    collector: &str,
    allow_enabled_without_system_authorization: bool,
) -> bool {
    states
        .get(collector)
        .map(|state| {
            state.enabled && (state.authorized || allow_enabled_without_system_authorization)
        })
        .unwrap_or(false)
}

fn skip(collector: &str, reason: &str) -> ContextCollectorSkip {
    ContextCollectorSkip {
        collector: collector.to_string(),
        reason: reason.to_string(),
    }
}

fn browser_label(bundle_id: &str) -> &str {
    match bundle_id {
        "com.apple.Safari" => "Safari",
        "com.google.Chrome" => "Chrome",
        _ => "支持浏览器",
    }
}

fn sanitize_event_id_part(value: &str) -> String {
    let sanitized: String = value
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .collect();
    let trimmed = sanitized.trim_matches('-');
    if trimmed.is_empty() {
        "snapshot".to_string()
    } else {
        trimmed.to_string()
    }
}

fn append_context_events_jsonl(
    path: &std::path::Path,
    events: &[ContextEvent],
) -> Result<(), String> {
    reject_existing_symlink(path, "context events jsonl")?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).append(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(path)
        .map_err(|err| format!("failed to open context events {}: {err}", path.display()))?;
    for event in events {
        serde_json::to_writer(&mut file, event)
            .map_err(|err| format!("failed to serialize context event: {err}"))?;
        file.write_all(b"\n")
            .map_err(|err| format!("failed to write context event: {err}"))?;
    }
    Ok(())
}

fn update_session_context_metadata(
    session_dir: &std::path::Path,
    collectors: &serde_json::Value,
    context_events_path: Option<&std::path::Path>,
) -> Result<(), String> {
    let session_path = session_dir.join("session.json");
    if !session_path.exists() {
        return Ok(());
    }
    reject_existing_symlink(&session_path, "session json")?;
    let content = std::fs::read_to_string(&session_path)
        .map_err(|err| format!("failed to read {}: {err}", session_path.display()))?;
    let mut session: serde_json::Value = serde_json::from_str(&content)
        .map_err(|err| format!("failed to parse {}: {err}", session_path.display()))?;
    session["collectors"] = collectors.clone();
    if let Some(context_events_path) = context_events_path {
        if let Some(artifacts) = session
            .get_mut("artifacts")
            .and_then(serde_json::Value::as_object_mut)
        {
            artifacts.insert(
                "contextEventsPath".to_string(),
                serde_json::json!(context_events_path.to_string_lossy().to_string()),
            );
        }
    }
    write_json_artifact(session_dir, "session.json", &session)?;
    Ok(())
}

fn current_timestamp_millis() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

#[tauri::command]
pub fn select_video_file() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"set pickedFile to choose file with prompt "选择要导入 Mimic 的视频" of type {"mov", "mp4", "m4v", "webm"}
POSIX path of pickedFile"#;
        let output = std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|err| format!("无法打开原生文件选择器：{err}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("User canceled") || stderr.contains("-128") {
                return Ok(None);
            }
            return Err(format!("无法选择视频文件：{}", stderr.trim()));
        }
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok((!path.is_empty()).then_some(path))
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台不支持原生视频文件选择器，请在 macOS 桌面应用中使用该功能。".to_string())
    }
}

fn localize_video_import_error(error: String) -> String {
    if error.contains("unsupported video") {
        return format!("不支持的视频格式：请选择 mov、mp4、m4v 或 webm 文件。原始错误：{error}");
    }
    if error.contains("does not exist") {
        return format!("视频文件不存在或不可读取。原始错误：{error}");
    }
    error
}

pub fn write_imported_video_session_json(
    session_dir: &std::path::Path,
    session_id: &str,
    original_path: &str,
    imported_path: &std::path::Path,
) -> Result<(), String> {
    let now = current_timestamp_string();
    let session_path = session_dir.join("session.json");
    let session = serde_json::json!({
        "id": session_id,
        "status": "analyzing",
        "createdAt": now,
        "updatedAt": now,
        "startedAt": now,
        "endedAt": now,
        "target": null,
        "videoSource": {
            "kind": "upload",
            "originalPath": original_path,
            "importedPath": imported_path.to_string_lossy().to_string(),
            "importedAt": now
        },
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
            "rootPath": session_dir.to_string_lossy().to_string(),
            "sessionPath": session_path.to_string_lossy().to_string(),
            "videoPath": imported_path.to_string_lossy().to_string(),
            "contextEventsPath": null,
            "tracePath": null,
            "taskModelPath": null,
            "capabilityPlanPath": null,
            "generationReportPath": null,
            "skillPackagePath": null,
            "verificationPath": null
        },
        "errorMessage": null
    });
    write_json_artifact(session_dir, "session.json", &session)
}

fn current_timestamp_string() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    format!("unix-ms-{millis}")
}

fn managed_sessions_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("failed to resolve app data directory: {err}"))?
        .join("sessions");
    std::fs::create_dir_all(&root)
        .map_err(|err| format!("failed to create sessions root {}: {err}", root.display()))?;
    Ok(root)
}

fn model_config_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("failed to resolve app data directory: {err}"))?;
    std::fs::create_dir_all(&root).map_err(|err| {
        format!(
            "failed to create app data directory {}: {err}",
            root.display()
        )
    })?;
    Ok(root.join("model-config.json"))
}

fn agent_runtime_config_file_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("failed to resolve app data directory: {err}"))?;
    std::fs::create_dir_all(&root).map_err(|err| {
        format!(
            "failed to create app data directory {}: {err}",
            root.display()
        )
    })?;
    Ok(root.join("agent-runtime.json"))
}

fn load_agent_runtime_config(app: &tauri::AppHandle) -> Result<Option<AgentRuntimeConfig>, String> {
    let path = agent_runtime_config_file_path(app)?;
    load_agent_runtime_config_from_path(&path)
}

pub fn load_agent_runtime_config_from_path(
    path: &std::path::Path,
) -> Result<Option<AgentRuntimeConfig>, String> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(format!(
                "failed to inspect Agent runtime config {}: {err}",
                path.display()
            ))
        }
    };
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "unsafe agent runtime config: {} is a symlink",
            path.display()
        ));
    }
    if metadata.len() > 64 * 1024 {
        return Err(format!(
            "Agent runtime config is too large: {}",
            path.display()
        ));
    }
    let content = std::fs::read_to_string(path).map_err(|err| {
        format!(
            "failed to read Agent runtime config {}: {err}",
            path.display()
        )
    })?;
    let mut config: AgentRuntimeConfig = serde_json::from_str(&content).map_err(|err| {
        format!(
            "failed to parse Agent runtime config {}: {err}",
            path.display()
        )
    })?;
    config.timeout_seconds = config.timeout_seconds.clamp(5, 1800);
    Ok(Some(config))
}

fn managed_exports_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("failed to resolve app data directory: {err}"))?
        .join("exports");
    std::fs::create_dir_all(&root)
        .map_err(|err| format!("failed to create exports root {}: {err}", root.display()))?;
    Ok(root)
}

fn managed_session_dir(app: &tauri::AppHandle, session_id: &str) -> Result<PathBuf, String> {
    let sessions_root = managed_sessions_root(app)?;
    create_session_dir(&sessions_root, session_id)
}

fn managed_install_target_root(
    app: &tauri::AppHandle,
    target: InstallTarget,
) -> Result<PathBuf, String> {
    let directory_name = match target {
        InstallTarget::Codex => ".codex/skills",
        InstallTarget::ClaudeCode => ".claude/skills",
    };
    let root = app
        .path()
        .home_dir()
        .map_err(|err| format!("failed to resolve home directory: {err}"))?
        .join(directory_name);
    std::fs::create_dir_all(&root).map_err(|err| {
        format!(
            "failed to create install target root {}: {err}",
            root.display()
        )
    })?;
    Ok(root)
}

pub fn invoke_handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        save_skill_package,
        generate_skill,
        import_video,
        save_recording_video,
        start_recording_session,
        stop_recording_session,
        select_video_file,
        check_permissions,
        check_screen_recording_permission,
        list_capture_targets,
        snapshot_context_collectors,
        install_skill,
        export_skill_package,
        open_export_archive_directory,
        open_skill_directory,
        delete_session,
        list_sessions,
        list_sessions_page,
        load_session_artifacts,
        save_verification_result,
        verify_skill,
        preprocess_video,
        analyze_video,
        plan_capabilities,
        read_model_media_artifact,
        read_model_video_artifact,
        load_model_config_file,
        register_model_secret,
        discover_capabilities,
        execute_tool_installation
    ]
}
