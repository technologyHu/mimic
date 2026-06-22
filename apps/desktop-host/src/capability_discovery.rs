use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_SKILL_MD_BYTES: u64 = 8 * 1024;
const MAX_MCP_CONFIG_BYTES: u64 = 64 * 1024;
const MAX_PROJECT_SDK_FILE_BYTES: u64 = 128 * 1024;
const VERSION_TIMEOUT: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityDiscoveryReport {
    pub resources: Vec<DiscoveredCapabilityResource>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredCapabilityResource {
    pub name: String,
    pub kind: String,
    pub source: String,
    pub version: Option<String>,
    pub trust_level: String,
    pub permission_needs: Vec<String>,
    pub risks: Vec<String>,
    pub authorization_state: String,
    pub verification: String,
}

#[derive(Debug, Clone)]
pub struct CapabilityDiscoveryOptions {
    pub path_env: String,
    pub home_dir: PathBuf,
    pub project_dir: PathBuf,
    pub task_related_commands: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandVersionResult {
    Version(String),
    TimedOut,
    Failed(String),
}

pub trait CommandRunner {
    fn version(
        &self,
        command: &str,
        path: &Path,
        args: &[&str],
        timeout: Duration,
    ) -> CommandVersionResult;
}

pub struct SystemCommandRunner;

impl CommandRunner for SystemCommandRunner {
    fn version(
        &self,
        command: &str,
        path: &Path,
        args: &[&str],
        timeout: Duration,
    ) -> CommandVersionResult {
        run_version_command(path, args, timeout).map_failed_prefix(command)
    }
}

pub fn discover_capabilities_from_roots(
    options: CapabilityDiscoveryOptions,
    runner: &dyn CommandRunner,
) -> Result<CapabilityDiscoveryReport, String> {
    let mut warnings = Vec::new();
    let mut resources = discover_cli_resources_from_path(
        &options.path_env,
        &options.task_related_commands,
        runner,
        VERSION_TIMEOUT,
    )?;

    match scan_mcp_configs(&options.home_dir, &options.project_dir) {
        Ok(mut discovered) => resources.append(&mut discovered),
        Err(err) => warnings.push(redact_local_paths(
            &err,
            &options.home_dir,
            &options.project_dir,
        )),
    }
    match scan_skill_roots(&safe_skill_roots(&options.home_dir, &options.project_dir)) {
        Ok(mut discovered) => resources.append(&mut discovered),
        Err(err) => warnings.push(redact_local_paths(
            &err,
            &options.home_dir,
            &options.project_dir,
        )),
    }
    match scan_project_sdk_resources(&options.project_dir) {
        Ok(mut discovered) => resources.append(&mut discovered),
        Err(err) => warnings.push(redact_local_paths(
            &err,
            &options.home_dir,
            &options.project_dir,
        )),
    }
    resources.append(&mut remote_suggestion_resources(
        &options.task_related_commands,
        &resources,
    ));

    dedupe_resources(&mut resources);
    Ok(CapabilityDiscoveryReport {
        resources,
        warnings,
    })
}

pub fn discover_cli_resources_from_path(
    path_env: &str,
    task_related_commands: &[String],
    runner: &dyn CommandRunner,
    timeout: Duration,
) -> Result<Vec<DiscoveredCapabilityResource>, String> {
    let allowlist = command_allowlist(task_related_commands);
    let mut seen = BTreeSet::new();
    let mut resources = Vec::new();

    for path_dir in std::env::split_paths(path_env) {
        if path_dir.as_os_str().is_empty() || is_symlink(&path_dir) {
            continue;
        }
        let Ok(path_dir) = fs::canonicalize(&path_dir) else {
            continue;
        };
        if !path_dir.is_dir() {
            continue;
        }
        for command_name in &allowlist {
            if seen.contains(command_name) {
                continue;
            }
            let candidate = path_dir.join(command_name);
            if is_symlink(&candidate) || !candidate.is_file() {
                continue;
            }
            seen.insert(command_name.clone());
            let Ok(candidate) = fs::canonicalize(candidate) else {
                continue;
            };
            resources.push(cli_resource(command_name, &candidate, runner, timeout));
        }
    }

    Ok(resources)
}

pub fn scan_skill_roots(roots: &[PathBuf]) -> Result<Vec<DiscoveredCapabilityResource>, String> {
    let mut resources = Vec::new();
    for root in roots {
        if !root.exists() || is_symlink(root) {
            continue;
        }
        let Ok(root) = fs::canonicalize(root) else {
            continue;
        };
        if !root.is_dir() {
            continue;
        }
        for entry in fs::read_dir(&root)
            .map_err(|err| format!("failed to read skill root {}: {err}", root.display()))?
        {
            let entry = entry.map_err(|err| format!("failed to read skill entry: {err}"))?;
            let path = entry.path();
            if is_symlink(&path) || !path.is_dir() {
                continue;
            }
            let skill_md = path.join("SKILL.md");
            if is_symlink(&skill_md) || !skill_md.is_file() {
                continue;
            }
            if let Some(resource) = skill_resource(&path, &skill_md)? {
                resources.push(resource);
            }
        }
    }
    Ok(resources)
}

pub fn scan_project_sdk_resources(
    project_dir: &Path,
) -> Result<Vec<DiscoveredCapabilityResource>, String> {
    if !project_dir.exists() || is_symlink(project_dir) {
        return Ok(Vec::new());
    }
    let project_dir = match fs::canonicalize(project_dir) {
        Ok(path) if path.is_dir() => path,
        _ => return Ok(Vec::new()),
    };
    let mut resources = Vec::new();
    scan_package_json(&project_dir.join("package.json"), &mut resources)?;
    scan_pyproject_toml(&project_dir.join("pyproject.toml"), &mut resources)?;
    scan_cargo_toml(&project_dir.join("Cargo.toml"), &mut resources)?;
    Ok(resources)
}

fn cli_resource(
    command_name: &str,
    path: &Path,
    runner: &dyn CommandRunner,
    timeout: Duration,
) -> DiscoveredCapabilityResource {
    let args = version_args(command_name);
    let version_result = runner.version(command_name, path, args, timeout);
    let (version, verification, mut risks) = match version_result {
        CommandVersionResult::Version(version) => (
            Some(clean_version(version)),
            format!(
                "{} {} completed within timeout from allowlisted version command.",
                command_name,
                args.join(" ")
            ),
            vec!["PATH binary trust depends on local machine integrity.".to_string()],
        ),
        CommandVersionResult::TimedOut => (
            Some("unknown".to_string()),
            format!(
                "{} {} timed out; path existence was verified only.",
                command_name,
                args.join(" ")
            ),
            vec!["Version check timed out; verify before relying on this tool.".to_string()],
        ),
        CommandVersionResult::Failed(message) => (
            Some("unknown".to_string()),
            format!(
                "{} {} failed safely: {}; path existence was verified only.",
                command_name,
                args.join(" "),
                message
            ),
            vec!["Version check failed; verify before relying on this tool.".to_string()],
        ),
    };
    if sdk_commands().contains(command_name) {
        risks.push(
            "Runtime behavior depends on project dependencies and local environment.".to_string(),
        );
    }
    DiscoveredCapabilityResource {
        name: command_name.to_string(),
        kind: if sdk_commands().contains(command_name) {
            "sdk".to_string()
        } else {
            "cli".to_string()
        },
        source: format!("PATH:{command_name}"),
        version,
        trust_level: "high".to_string(),
        permission_needs: Vec::new(),
        risks,
        authorization_state: "not_required".to_string(),
        verification,
    }
}

fn scan_mcp_configs(
    home_dir: &Path,
    project_dir: &Path,
) -> Result<Vec<DiscoveredCapabilityResource>, String> {
    let paths = [
        home_dir.join(".codex/mcp.json"),
        home_dir.join(".claude/mcp.json"),
        project_dir.join(".mcp.json"),
        project_dir.join(".codex/mcp.json"),
        project_dir.join(".claude/mcp.json"),
    ];
    let mut resources = Vec::new();
    for path in paths {
        if !path.exists() {
            continue;
        }
        if is_symlink(&path) {
            return Err(format!(
                "unsafe MCP config: {} is a symlink",
                mcp_config_label(&path, home_dir, project_dir)
            ));
        }
        let metadata = fs::metadata(&path).map_err(|err| {
            format!(
                "failed to inspect MCP config {}: {err}",
                mcp_config_label(&path, home_dir, project_dir)
            )
        })?;
        if metadata.len() > MAX_MCP_CONFIG_BYTES {
            return Err(format!(
                "MCP config is too large: {}",
                mcp_config_label(&path, home_dir, project_dir)
            ));
        }
        let content = fs::read_to_string(&path).map_err(|err| {
            format!(
                "failed to read MCP config {}: {err}",
                mcp_config_label(&path, home_dir, project_dir)
            )
        })?;
        let value: Value = serde_json::from_str(&content).map_err(|err| {
            format!(
                "failed to parse MCP config {}: {err}",
                mcp_config_label(&path, home_dir, project_dir)
            )
        })?;
        let Some(servers) = value.get("mcpServers").and_then(Value::as_object) else {
            continue;
        };
        for (name, config) in servers {
            let command = config
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or("configured");
            resources.push(DiscoveredCapabilityResource {
                name: name.clone(),
                kind: "mcp".to_string(),
                source: format!("mcp:{}#{}", mcp_config_label(&path, home_dir, project_dir), name),
                version: Some("configured".to_string()),
                trust_level: "medium".to_string(),
                permission_needs: vec!["用户确认 MCP server 访问范围".to_string()],
                risks: vec![
                    "MCP server may access local or remote resources; confirm scope before use.".to_string(),
                    format!("Configured command name: {}; secret values were not read or returned.", sanitize_token(command)),
                ],
                authorization_state: "required".to_string(),
                verification: "Read safe MCP config summary only; confirm server permissions before execution.".to_string(),
            });
        }
    }
    Ok(resources)
}

fn skill_resource(
    skill_dir: &Path,
    skill_md: &Path,
) -> Result<Option<DiscoveredCapabilityResource>, String> {
    let metadata = fs::metadata(skill_md)
        .map_err(|err| format!("failed to inspect skill {}: {err}", skill_md.display()))?;
    let truncated = metadata.len() > MAX_SKILL_MD_BYTES;
    let file = fs::File::open(skill_md)
        .map_err(|err| format!("failed to open skill {}: {err}", skill_md.display()))?;
    let mut limited = file.take(MAX_SKILL_MD_BYTES);
    let mut content = String::new();
    use std::io::Read;
    limited
        .read_to_string(&mut content)
        .map_err(|err| format!("failed to read skill summary {}: {err}", skill_md.display()))?;
    let fallback_name = skill_dir
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("unknown-skill")
        .to_string();
    let name = frontmatter_value(&content, "name").unwrap_or(fallback_name);
    let description = frontmatter_value(&content, "description").unwrap_or_else(|| {
        first_heading_or_line(&content).unwrap_or_else(|| "existing skill".to_string())
    });
    let mut risks = vec!["Existing skill code should be reviewed before execution.".to_string()];
    if truncated {
        risks.push("SKILL.md summary truncated to safe read limit.".to_string());
    }
    Ok(Some(DiscoveredCapabilityResource {
        name: name.clone(),
        kind: "skill".to_string(),
        source: format!("skill:{name}"),
        version: Some("existing-skill".to_string()),
        trust_level: "medium".to_string(),
        permission_needs: Vec::new(),
        risks,
        authorization_state: "not_required".to_string(),
        verification: format!("SKILL.md summary read with size and symlink limits: {description}"),
    }))
}

fn run_version_command(path: &Path, args: &[&str], timeout: Duration) -> CommandVersionResult {
    let mut child = match Command::new(path)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(err) => return CommandVersionResult::Failed(err.to_string()),
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_status)) => match child.wait_with_output() {
                Ok(output) => {
                    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                    let text = if stdout.is_empty() { stderr } else { stdout };
                    return if text.is_empty() {
                        CommandVersionResult::Failed("empty version output".to_string())
                    } else {
                        CommandVersionResult::Version(text)
                    };
                }
                Err(err) => return CommandVersionResult::Failed(err.to_string()),
            },
            Ok(None) if started.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return CommandVersionResult::TimedOut;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(err) => return CommandVersionResult::Failed(err.to_string()),
        }
    }
}

trait VersionResultExt {
    fn map_failed_prefix(self, command: &str) -> CommandVersionResult;
}

impl VersionResultExt for CommandVersionResult {
    fn map_failed_prefix(self, command: &str) -> CommandVersionResult {
        match self {
            CommandVersionResult::Failed(message) => {
                CommandVersionResult::Failed(format!("{command}: {message}"))
            }
            other => other,
        }
    }
}

fn command_allowlist(task_related_commands: &[String]) -> Vec<String> {
    let mut commands: BTreeSet<String> =
        default_commands().into_iter().map(str::to_string).collect();
    let default_set = commands.clone();
    for command in task_related_commands {
        let normalized = command.trim();
        if default_set.contains(normalized) {
            commands.insert(normalized.to_string());
        }
    }
    commands.into_iter().collect()
}

fn default_commands() -> Vec<&'static str> {
    vec![
        "node", "npm", "npx", "pnpm", "yarn", "python", "python3", "pip", "pip3", "uv", "cargo",
        "rustc", "git", "gh", "curl", "ffmpeg", "magick", "convert",
    ]
}

fn sdk_commands() -> BTreeSet<&'static str> {
    [
        "node", "npm", "npx", "pnpm", "yarn", "python", "python3", "pip", "pip3", "uv", "cargo",
        "rustc",
    ]
    .into_iter()
    .collect()
}

fn version_args(command: &str) -> &'static [&'static str] {
    match command {
        "git" | "gh" | "curl" | "ffmpeg" | "magick" | "convert" => &["--version"],
        _ => &["--version"],
    }
}

fn safe_skill_roots(home_dir: &Path, project_dir: &Path) -> Vec<PathBuf> {
    vec![
        home_dir.join(".codex/skills"),
        home_dir.join(".claude/skills"),
        project_dir.join(".agents/skills"),
        project_dir.join(".codex/skills"),
        project_dir.join(".claude/skills"),
    ]
}

fn frontmatter_value(content: &str, key: &str) -> Option<String> {
    content
        .lines()
        .find_map(|line| line.trim().strip_prefix(&format!("{key}:")).map(str::trim))
        .map(|value| value.trim_matches('"').trim_matches('\'').to_string())
        .filter(|value| !value.is_empty())
}

fn first_heading_or_line(content: &str) -> Option<String> {
    content
        .lines()
        .map(|line| line.trim().trim_start_matches('#').trim())
        .find(|line| !line.is_empty() && *line != "---")
        .map(str::to_string)
}

fn clean_version(version: String) -> String {
    version
        .lines()
        .next()
        .unwrap_or("unknown")
        .trim()
        .chars()
        .take(120)
        .collect()
}

fn dedupe_resources(resources: &mut Vec<DiscoveredCapabilityResource>) {
    let mut seen = BTreeSet::new();
    resources.retain(|resource| {
        seen.insert((
            resource.kind.clone(),
            resource.name.clone(),
            resource.source.clone(),
        ))
    });
}

fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
}

fn safe_read_project_file(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() || is_symlink(path) || !path.is_file() {
        return Ok(None);
    }
    let metadata = fs::metadata(path).map_err(|err| {
        format!(
            "failed to inspect project sdk file {}: {err}",
            project_file_source(path)
        )
    })?;
    if metadata.len() > MAX_PROJECT_SDK_FILE_BYTES {
        return Ok(None);
    }
    fs::read_to_string(path).map(Some).map_err(|err| {
        format!(
            "failed to read project sdk file {}: {err}",
            project_file_source(path)
        )
    })
}

fn scan_package_json(
    path: &Path,
    resources: &mut Vec<DiscoveredCapabilityResource>,
) -> Result<(), String> {
    let Some(content) = safe_read_project_file(path)? else {
        return Ok(());
    };
    let value: Value = serde_json::from_str(&content)
        .map_err(|err| format!("failed to parse project:package.json: {err}"))?;
    for section in ["dependencies", "devDependencies", "optionalDependencies"] {
        if let Some(deps) = value.get(section).and_then(Value::as_object) {
            for name in deps.keys().take(80) {
                resources.push(project_resource(
                    format!("npm package {name}"),
                    "project:package.json",
                    "npm-library",
                    "Detected from package.json dependency names only.",
                ));
            }
        }
    }
    if let Some(scripts) = value.get("scripts").and_then(Value::as_object) {
        for name in scripts.keys().take(20) {
            resources.push(project_resource(
                format!("npm script {name}"),
                "project:package.json",
                "npm-script",
                "Detected package.json script names only; script bodies are not executed.",
            ));
        }
    }
    Ok(())
}

fn scan_pyproject_toml(
    path: &Path,
    resources: &mut Vec<DiscoveredCapabilityResource>,
) -> Result<(), String> {
    let Some(content) = safe_read_project_file(path)? else {
        return Ok(());
    };
    for line in content.lines().take(400) {
        let trimmed = line.trim().trim_matches(',');
        if let Some(name) = parse_quoted_dependency_name(trimmed) {
            resources.push(project_resource(
                format!("python package {name}"),
                "project:pyproject.toml",
                "python-library",
                "Detected from pyproject.toml dependency names only.",
            ));
        }
    }
    Ok(())
}

fn scan_cargo_toml(
    path: &Path,
    resources: &mut Vec<DiscoveredCapabilityResource>,
) -> Result<(), String> {
    let Some(content) = safe_read_project_file(path)? else {
        return Ok(());
    };
    let mut in_deps = false;
    for line in content.lines().take(600) {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_deps = matches!(
                trimmed,
                "[dependencies]" | "[dev-dependencies]" | "[build-dependencies]"
            );
            continue;
        }
        if in_deps {
            let Some((name, _)) = trimmed.split_once('=') else {
                continue;
            };
            let name = name.trim();
            if is_safe_dependency_name(name) {
                resources.push(project_resource(
                    format!("rust crate {name}"),
                    "project:Cargo.toml",
                    "rust-crate",
                    "Detected from Cargo.toml dependency names only.",
                ));
            }
        }
    }
    Ok(())
}

fn project_resource(
    name: String,
    source: &str,
    version: &str,
    verification: &str,
) -> DiscoveredCapabilityResource {
    DiscoveredCapabilityResource {
        name,
        kind: "sdk".to_string(),
        source: source.to_string(),
        version: Some(version.to_string()),
        trust_level: "medium".to_string(),
        permission_needs: Vec::new(),
        risks: vec![
            "Project dependency metadata was read without executing code or scripts.".to_string(),
        ],
        authorization_state: "not_required".to_string(),
        verification: verification.to_string(),
    }
}

fn parse_quoted_dependency_name(line: &str) -> Option<String> {
    let start = line.find('"')?;
    let rest = &line[start + 1..];
    let end = rest.find('"')?;
    let raw = &rest[..end];
    let name = raw
        .split(['=', '<', '>', '~', '!', '[', ';', ' '])
        .next()
        .unwrap_or("")
        .trim();
    is_safe_dependency_name(name).then(|| name.to_string())
}

fn is_safe_dependency_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 120
        && name.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b'/' | b'@')
        })
}

fn remote_suggestion_resources(
    task_related_commands: &[String],
    discovered: &[DiscoveredCapabilityResource],
) -> Vec<DiscoveredCapabilityResource> {
    let mut suggestions = Vec::new();
    let command_set: BTreeSet<String> = task_related_commands
        .iter()
        .map(|command| command.trim().to_ascii_lowercase())
        .filter(|command| !command.is_empty())
        .collect();
    let discovered_names: BTreeSet<String> = discovered
        .iter()
        .map(|resource| resource.name.to_ascii_lowercase())
        .collect();
    let mut add = |name: &str, source: &str, reason: &str| {
        suggestions.push(DiscoveredCapabilityResource {
            name: name.to_string(),
            kind: "remote_suggestion".to_string(),
            source: source.to_string(),
            version: Some("suggestion".to_string()),
            trust_level: "medium".to_string(),
            permission_needs: vec!["网络资源搜索授权".to_string(), "安装前二次确认".to_string()],
            risks: vec![
                "仅生成建议候选，不联网、不下载、不安装、不执行。".to_string(),
                "执行安装前必须确认来源、版本、校验方式和回滚路径。".to_string(),
            ],
            authorization_state: "required".to_string(),
            verification: format!(
                "{reason} 用户授权后固定来源、版本和校验方式，再进入安装执行层。"
            ),
        });
    };
    if command_set.contains("ffmpeg") || discovered_names.contains("ffmpeg") {
        add(
            "FFmpeg",
            "suggestion:trusted-install:ffmpeg",
            "任务线索包含 ffmpeg。",
        );
    }
    if command_set.contains("magick") || command_set.contains("convert") {
        add(
            "ImageMagick",
            "suggestion:trusted-install:imagemagick",
            "任务线索包含 ImageMagick/magick/convert。",
        );
    }
    if command_set.contains("gh") {
        add(
            "GitHub CLI",
            "suggestion:trusted-install:gh",
            "任务线索包含 GitHub CLI。",
        );
    }
    if command_set.contains("npm")
        || command_set.contains("node")
        || discovered_names
            .iter()
            .any(|name| name.starts_with("npm package "))
    {
        add(
            "npm package",
            "suggestion:trusted-install:npm-package",
            "任务线索包含 Node/npm 项目能力。",
        );
    }
    suggestions
}

fn mcp_config_label(path: &Path, home_dir: &Path, project_dir: &Path) -> String {
    for (prefix, label) in [
        (home_dir.join(".codex/mcp.json"), "~/.codex/mcp.json"),
        (home_dir.join(".claude/mcp.json"), "~/.claude/mcp.json"),
        (project_dir.join(".mcp.json"), "project:.mcp.json"),
        (
            project_dir.join(".codex/mcp.json"),
            "project:.codex/mcp.json",
        ),
        (
            project_dir.join(".claude/mcp.json"),
            "project:.claude/mcp.json",
        ),
    ] {
        if path == prefix {
            return label.to_string();
        }
    }
    "mcp-config".to_string()
}

fn project_file_source(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| format!("project:{name}"))
        .unwrap_or_else(|| "project:dependency-file".to_string())
}

fn sanitize_token(value: &str) -> String {
    let token = Path::new(value)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(value);
    token
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
        .take(80)
        .collect::<String>()
}

fn redact_local_paths(message: &str, home_dir: &Path, project_dir: &Path) -> String {
    let mut redacted = message.to_string();
    for (path, label) in [(home_dir, "~"), (project_dir, "project")] {
        if let Some(raw) = path.to_str() {
            redacted = redacted.replace(raw, label);
        }
    }
    redacted
}
