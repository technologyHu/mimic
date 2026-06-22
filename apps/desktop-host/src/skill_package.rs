use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use tar::{Builder, EntryType, Header};

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

const MAX_HISTORY_JSON_BYTES: u64 = 1024 * 1024;
const MAX_HISTORY_SKILL_FILES: usize = 128;
const MAX_HISTORY_SKILL_FILE_BYTES: u64 = 512 * 1024;
const MAX_HISTORY_SESSIONS: usize = 200;

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallTarget {
    Codex,
    ClaudeCode,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPackage {
    pub name: String,
    pub files: Vec<SkillFile>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySkillPackageIndex {
    pub exists: bool,
    pub name: Option<String>,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryArtifactIndex {
    pub trace: bool,
    pub task_model: bool,
    pub capability_plan: bool,
    pub generation_report: bool,
    pub skill_package: HistorySkillPackageIndex,
    pub verification: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySessionEntry {
    pub session: serde_json::Value,
    pub artifacts: HistoryArtifactIndex,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySkillFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySkillPackage {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub root_dir: String,
    pub files: Vec<HistorySkillFile>,
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedSessionArtifacts {
    pub session: serde_json::Value,
    pub trace_events: Option<serde_json::Value>,
    pub task_model: Option<serde_json::Value>,
    pub capability_plan: Option<serde_json::Value>,
    pub skill_package: Option<HistorySkillPackage>,
    pub generation_report: Option<serde_json::Value>,
    pub verification: Option<serde_json::Value>,
}

pub fn list_managed_sessions(sessions_root: &Path) -> Result<Vec<HistorySessionEntry>, String> {
    list_managed_sessions_page(sessions_root, 0, MAX_HISTORY_SESSIONS)
}

pub fn list_managed_sessions_with_limit(
    sessions_root: &Path,
    limit: usize,
) -> Result<Vec<HistorySessionEntry>, String> {
    list_managed_sessions_page(sessions_root, 0, limit)
}

pub fn list_managed_sessions_page(
    sessions_root: &Path,
    offset: usize,
    limit: usize,
) -> Result<Vec<HistorySessionEntry>, String> {
    reject_existing_symlink(sessions_root, "session base directory")?;
    fs::create_dir_all(sessions_root).map_err(|err| {
        format!(
            "failed to create sessions root {}: {err}",
            sessions_root.display()
        )
    })?;
    let sessions_root = canonicalize_existing(sessions_root, "session base directory")?;
    let mut entries = Vec::new();
    let mut seen_session_ids = HashSet::new();

    for entry in fs::read_dir(&sessions_root).map_err(|err| {
        format!(
            "failed to read sessions root {}: {err}",
            sessions_root.display()
        )
    })? {
        let entry = entry.map_err(|err| {
            format!(
                "failed to read session entry in {}: {err}",
                sessions_root.display()
            )
        })?;
        let path = entry.path();
        reject_existing_symlink(&path, "session directory")?;
        if !entry
            .file_type()
            .map_err(|err| format!("failed to inspect {}: {err}", path.display()))?
            .is_dir()
        {
            continue;
        }
        let canonical_session = canonicalize_existing(&path, "session directory")?;
        ensure_child_path(&sessions_root, &canonical_session, "session directory")?;
        let session_path = canonical_session.join("session.json");
        if !session_path.is_file() {
            continue;
        }
        let session = read_json_file(&session_path)?;
        let directory_id = entry
            .file_name()
            .to_str()
            .ok_or_else(|| format!("invalid session directory name: {}", path.display()))?
            .to_string();
        if !session_id_matches_directory(&session, &directory_id) {
            continue;
        }
        if !seen_session_ids.insert(directory_id) {
            continue;
        }
        entries.push(HistorySessionEntry {
            artifacts: build_history_artifact_index(&canonical_session)?,
            session,
        });
    }

    entries.sort_by(|left, right| {
        let left_updated = left
            .session
            .get("updatedAt")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        let right_updated = right
            .session
            .get("updatedAt")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        right_updated.cmp(left_updated).then_with(|| {
            let left_id = left
                .session
                .get("id")
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            let right_id = right
                .session
                .get("id")
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            left_id.cmp(right_id)
        })
    });
    Ok(entries
        .into_iter()
        .skip(offset)
        .take(limit.min(MAX_HISTORY_SESSIONS))
        .collect())
}

pub fn load_managed_session_artifacts(
    sessions_root: &Path,
    session_id: &str,
) -> Result<LoadedSessionArtifacts, String> {
    let session_dir = session_dir_from_root(sessions_root, session_id)?;
    if !session_dir.exists() {
        return Err(format!(
            "session directory does not exist: {}",
            session_dir.display()
        ));
    }
    reject_existing_symlink(&session_dir, "session directory")?;
    let sessions_root = canonicalize_existing(sessions_root, "session base directory")?;
    let session_dir = canonicalize_existing(&session_dir, "session directory")?;
    ensure_child_path(&sessions_root, &session_dir, "session directory")?;

    let session = read_json_file(&session_dir.join("session.json"))?;
    validate_session_json_id(&session, session_id)?;
    let skill_package = read_optional_history_skill_package(&session_dir)?;

    Ok(LoadedSessionArtifacts {
        session,
        trace_events: read_optional_history_json_file(&session_dir.join("trace.json"))?,
        task_model: read_optional_history_json_file(&session_dir.join("task-model.json"))?,
        capability_plan: read_optional_history_json_file(
            &session_dir.join("capability-plan.json"),
        )?,
        skill_package,
        generation_report: read_optional_history_json_file(&generation_report_path(&session_dir))?,
        verification: read_optional_history_json_file(&session_dir.join("verification.json"))?,
    })
}

pub fn save_session_verification_result(
    sessions_root: &Path,
    session_id: &str,
    verification: &serde_json::Value,
) -> Result<PathBuf, String> {
    let session_dir = session_dir_from_root(sessions_root, session_id)?;
    if !session_dir.exists() {
        return Err(format!(
            "session directory does not exist: {}",
            session_dir.display()
        ));
    }
    reject_existing_symlink(&session_dir, "session directory")?;
    let sessions_root = canonicalize_existing(sessions_root, "session base directory")?;
    let session_dir = canonicalize_existing(&session_dir, "session directory")?;
    ensure_child_path(&sessions_root, &session_dir, "session directory")?;
    let verification_path = session_dir.join("verification.json");
    reject_existing_symlink(&verification_path, "verification artifact")?;
    let content = serde_json::to_vec_pretty(verification)
        .map_err(|err| format!("failed to serialize verification result: {err}"))?;
    write_file_without_following_symlink(&verification_path, &content)?;
    Ok(verification_path)
}

pub fn write_skill_package(base_dir: &Path, package: &SkillPackage) -> Result<PathBuf, String> {
    validate_skill_name(&package.name)?;
    reject_existing_symlink(base_dir, "skill package base directory")?;

    let root = base_dir.join(&package.name);
    reject_existing_symlink(&root, "package directory")?;
    fs::create_dir_all(&root).map_err(|err| {
        format!(
            "failed to create skill package directory {}: {err}",
            root.display()
        )
    })?;
    let base_dir = canonicalize_existing(base_dir, "skill package base directory")?;
    let root = canonicalize_existing(&root, "skill package directory")?;
    ensure_child_path(&base_dir, &root, "package directory")?;

    for file in &package.files {
        let relative_path = validate_relative_file_path(&file.path)?;
        let target_path = root.join(relative_path);
        ensure_child_path(&root, &target_path, "file path")?;

        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                format!(
                    "failed to create parent directory {}: {err}",
                    parent.display()
                )
            })?;
            let canonical_parent = canonicalize_existing(parent, "file parent directory")?;
            ensure_child_path(&root, &canonical_parent, "file parent directory")?;
        }
        reject_existing_symlink(&target_path, "skill package file")?;

        fs::write(&target_path, file.content.as_bytes())
            .map_err(|err| format!("failed to write {}: {err}", target_path.display()))?;
    }

    Ok(root)
}

pub fn create_session_dir(base_dir: &Path, session_id: &str) -> Result<PathBuf, String> {
    validate_safe_name(session_id, "session id")?;
    let base_dir = canonicalize_existing(base_dir, "session base directory")?;
    let session_dir = base_dir.join(session_id);
    reject_existing_symlink(&session_dir, "session directory")?;
    fs::create_dir_all(&session_dir).map_err(|err| {
        format!(
            "failed to create session directory {}: {err}",
            session_dir.display()
        )
    })?;
    let canonical_session = canonicalize_existing(&session_dir, "session directory")?;
    ensure_child_path(&base_dir, &canonical_session, "session directory")?;
    Ok(canonical_session)
}

pub fn session_dir_from_root(base_dir: &Path, session_id: &str) -> Result<PathBuf, String> {
    validate_safe_name(session_id, "session id")?;
    let base_dir = canonicalize_existing(base_dir, "session base directory")?;
    let session_dir = base_dir.join(session_id);
    if session_dir.exists() {
        let canonical_session = canonicalize_existing(&session_dir, "session directory")?;
        ensure_child_path(&base_dir, &canonical_session, "session directory")?;
    } else {
        ensure_child_path(&base_dir, &session_dir, "session directory")?;
    }
    Ok(session_dir)
}

pub fn import_video_to_managed_session(
    base_dir: &Path,
    session_id: &str,
    source_path: &Path,
) -> Result<PathBuf, String> {
    let session_dir = create_session_dir(base_dir, session_id)?;
    import_video_to_session(&session_dir, source_path)
}

pub fn import_video_to_session(session_dir: &Path, source_path: &Path) -> Result<PathBuf, String> {
    if !source_path.is_file() {
        return Err(format!(
            "source video does not exist: {}",
            source_path.display()
        ));
    }
    reject_existing_symlink(source_path, "source video")?;

    fs::create_dir_all(session_dir).map_err(|err| {
        format!(
            "failed to create session directory {}: {err}",
            session_dir.display()
        )
    })?;

    let extension = source_path
        .extension()
        .and_then(|value| value.to_str())
        .filter(|value| is_supported_video_extension(value))
        .ok_or_else(|| {
            format!(
                "unsupported video file extension for {}",
                source_path.display()
            )
        })?;
    let destination = session_dir.join(format!("source-video.{extension}"));
    reject_existing_symlink(&destination, "imported video")?;
    fs::copy(source_path, &destination).map_err(|err| {
        format!(
            "failed to import video {} to {}: {err}",
            source_path.display(),
            destination.display()
        )
    })?;
    Ok(destination)
}

pub fn install_skill_package(
    source_dir: &Path,
    target_root: &Path,
    _target: InstallTarget,
) -> Result<PathBuf, String> {
    reject_existing_symlink(source_dir, "source skill package directory")?;
    reject_existing_symlink(target_root, "install target root")?;
    if !source_dir.is_dir() {
        return Err(format!(
            "source skill package must be a directory: {}",
            source_dir.display()
        ));
    }

    fs::create_dir_all(target_root).map_err(|err| {
        format!(
            "failed to create install target root {}: {err}",
            target_root.display()
        )
    })?;

    let source_dir = canonicalize_existing(source_dir, "source skill package directory")?;
    let target_root = canonicalize_existing(target_root, "install target root")?;
    let package_name = source_dir
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| {
            format!(
                "invalid source skill package name: {}",
                source_dir.display()
            )
        })?;
    validate_skill_name(package_name)?;

    let destination = target_root.join(package_name);
    if destination.exists() {
        return Err(format!(
            "install target already exists: {}",
            destination.display()
        ));
    }
    ensure_child_path(&target_root, &destination, "install destination")?;
    if let Err(err) = copy_directory_tree(&source_dir, &destination, &source_dir) {
        let _ = fs::remove_dir_all(&destination);
        return Err(err);
    }
    Ok(destination)
}

pub fn export_skill_package(
    sessions_root: &Path,
    exports_root: &Path,
    session_id: &str,
    package_name: &str,
) -> Result<PathBuf, String> {
    let source_dir = managed_skill_dir_from_session(sessions_root, session_id, package_name)?;
    let session_dir = session_dir_from_root(sessions_root, session_id)?;
    reject_existing_symlink(&session_dir, "session directory")?;
    let session_dir = canonicalize_existing(&session_dir, "session directory")?;
    reject_existing_symlink(exports_root, "exports root")?;
    fs::create_dir_all(exports_root).map_err(|err| {
        format!(
            "failed to create exports root {}: {err}",
            exports_root.display()
        )
    })?;
    let archive_path = managed_export_archive_path(exports_root, session_id, package_name)?;

    reject_existing_symlink(&archive_path, "export archive")?;
    if archive_path.exists() {
        fs::remove_file(&archive_path).map_err(|err| {
            format!(
                "failed to replace existing export archive {}: {err}",
                archive_path.display()
            )
        })?;
    }

    let source_name = source_dir
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| format!("invalid skill package directory: {}", source_dir.display()))?;
    if let Err(err) = write_tar_gz_archive(
        &source_dir,
        Path::new(source_name),
        &archive_path,
        &session_dir,
        session_id,
        package_name,
    ) {
        let _ = fs::remove_file(&archive_path);
        return Err(err);
    }

    Ok(archive_path)
}

pub fn managed_export_archive_path(
    exports_root: &Path,
    session_id: &str,
    package_name: &str,
) -> Result<PathBuf, String> {
    validate_safe_name(session_id, "session id")?;
    validate_skill_name(package_name)?;
    reject_existing_symlink(exports_root, "exports root")?;
    let exports_root = canonicalize_existing(exports_root, "exports root")?;
    let archive_path = exports_root.join(format!("{session_id}-{package_name}.tar.gz"));
    ensure_child_path(&exports_root, &archive_path, "export archive")?;
    Ok(archive_path)
}

fn write_tar_gz_archive(
    source_dir: &Path,
    archive_root: &Path,
    archive_path: &Path,
    session_dir: &Path,
    session_id: &str,
    package_name: &str,
) -> Result<(), String> {
    let archive_file = fs::File::create(archive_path).map_err(|err| {
        format!(
            "failed to create export archive {}: {err}",
            archive_path.display()
        )
    })?;
    let encoder = GzEncoder::new(archive_file, Compression::default());
    let mut builder = Builder::new(encoder);
    append_export_entry(&mut builder, source_dir, archive_root)?;
    append_export_metadata(&mut builder, session_dir, session_id, package_name)?;
    let encoder = builder
        .into_inner()
        .map_err(|err| format!("failed to finish export tar stream: {err}"))?;
    encoder
        .finish()
        .map_err(|err| format!("failed to finish export gzip stream: {err}"))?;
    Ok(())
}

fn append_export_metadata<W: io::Write>(
    builder: &mut Builder<W>,
    session_dir: &Path,
    session_id: &str,
    package_name: &str,
) -> Result<(), String> {
    let generation_report = generation_report_path(session_dir);
    let verification = session_dir.join("verification.json");
    let generation_report_included = is_regular_file(&generation_report)?;
    let verification_included = is_regular_file(&verification)?;
    let manifest = serde_json::json!({
        "schemaVersion": 1,
        "exportedBy": "mimic",
        "archiveFormat": "tar.gz",
        "sessionId": session_id,
        "packageName": package_name,
        "packageRoot": package_name,
        "includedReports": {
            "generationReport": generation_report_included,
            "verification": verification_included
        }
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|err| format!("failed to serialize export manifest: {err}"))?;
    append_bytes_file(
        builder,
        Path::new("_mimic-export/manifest.json"),
        &manifest_bytes,
    )?;
    if generation_report_included {
        append_regular_artifact_file(
            builder,
            &generation_report,
            Path::new("_mimic-export/generation-report.json"),
        )?;
    }
    if verification_included {
        append_regular_artifact_file(
            builder,
            &verification,
            Path::new("_mimic-export/verification.json"),
        )?;
    }
    Ok(())
}

fn append_export_entry<W: io::Write>(
    builder: &mut Builder<W>,
    source_path: &Path,
    archive_path: &Path,
) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source_path).map_err(|err| {
        format!(
            "failed to inspect export source {}: {err}",
            source_path.display()
        )
    })?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "unsafe export source entry: {} is a symlink",
            source_path.display()
        ));
    }

    if metadata.is_dir() {
        append_directory_header(builder, archive_path, &metadata)?;
        let mut entries = fs::read_dir(source_path)
            .map_err(|err| {
                format!(
                    "failed to read export source {}: {err}",
                    source_path.display()
                )
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| {
                format!(
                    "failed to read export source entry in {}: {err}",
                    source_path.display()
                )
            })?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            if is_ignored_export_entry(&entry.file_name()) {
                continue;
            }
            let child_archive_path = archive_path.join(entry.file_name());
            append_export_entry(builder, &entry.path(), &child_archive_path)?;
        }
        return Ok(());
    }

    if metadata.is_file() {
        append_regular_file(builder, source_path, archive_path, &metadata)?;
        return Ok(());
    }

    Err(format!(
        "unsupported export source entry: {}",
        source_path.display()
    ))
}

fn is_ignored_export_entry(file_name: &std::ffi::OsStr) -> bool {
    let Some(file_name) = file_name.to_str() else {
        return false;
    };
    matches!(
        file_name,
        ".DS_Store"
            | "__MACOSX"
            | ".git"
            | ".env"
            | ".env.local"
            | ".env.development"
            | ".env.production"
            | "node_modules"
            | "target"
            | "tmp"
            | "temp"
            | ".tmp"
            | ".cache"
    ) || file_name.ends_with(".tmp")
        || file_name.ends_with(".temp")
        || file_name.ends_with('~')
}

fn append_regular_artifact_file<W: io::Write>(
    builder: &mut Builder<W>,
    source_path: &Path,
    archive_path: &Path,
) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source_path).map_err(|err| {
        format!(
            "failed to inspect export artifact {}: {err}",
            source_path.display()
        )
    })?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "unsafe export artifact: {} is a symlink",
            source_path.display()
        ));
    }
    if !metadata.is_file() {
        return Err(format!(
            "unsupported export artifact: {}",
            source_path.display()
        ));
    }
    append_regular_file(builder, source_path, archive_path, &metadata)
}

fn append_bytes_file<W: io::Write>(
    builder: &mut Builder<W>,
    archive_path: &Path,
    content: &[u8],
) -> Result<(), String> {
    let mut header = Header::new_gnu();
    header.set_entry_type(EntryType::Regular);
    header.set_mode(0o644);
    header.set_size(content.len() as u64);
    header.set_cksum();
    builder
        .append_data(&mut header, archive_path, content)
        .map_err(|err| {
            format!(
                "failed to append export file {}: {err}",
                archive_path.display()
            )
        })
}

fn append_directory_header<W: io::Write>(
    builder: &mut Builder<W>,
    archive_path: &Path,
    metadata: &fs::Metadata,
) -> Result<(), String> {
    let mut header = Header::new_gnu();
    header.set_metadata(metadata);
    header.set_entry_type(EntryType::Directory);
    header.set_size(0);
    header.set_cksum();
    builder
        .append_data(&mut header, archive_path, io::empty())
        .map_err(|err| {
            format!(
                "failed to append export directory {}: {err}",
                archive_path.display()
            )
        })
}

fn append_regular_file<W: io::Write>(
    builder: &mut Builder<W>,
    source_path: &Path,
    archive_path: &Path,
    metadata: &fs::Metadata,
) -> Result<(), String> {
    let mut file = open_regular_file_without_following_symlink(source_path)?;
    let opened_metadata = file.metadata().map_err(|err| {
        format!(
            "failed to inspect opened export file {}: {err}",
            source_path.display()
        )
    })?;
    ensure_same_file(metadata, &opened_metadata, source_path)?;
    let mut header = Header::new_gnu();
    header.set_metadata(&opened_metadata);
    header.set_entry_type(EntryType::Regular);
    header.set_size(opened_metadata.len());
    header.set_cksum();
    builder
        .append_data(&mut header, archive_path, &mut file)
        .map_err(|err| {
            format!(
                "failed to append export file {}: {err}",
                source_path.display()
            )
        })
}

fn open_regular_file_without_following_symlink(path: &Path) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    options
        .open(path)
        .map_err(|err| format!("failed to open export file {}: {err}", path.display()))
}

fn write_file_without_following_symlink(path: &Path, content: &[u8]) -> Result<(), String> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(path).map_err(|err| {
        format!(
            "failed to write verification result {}: {err}",
            path.display()
        )
    })?;
    file.write_all(content).map_err(|err| {
        format!(
            "failed to write verification result {}: {err}",
            path.display()
        )
    })
}

#[cfg(unix)]
fn ensure_same_file(
    expected: &fs::Metadata,
    actual: &fs::Metadata,
    path: &Path,
) -> Result<(), String> {
    if !actual.is_file()
        || expected.dev() != actual.dev()
        || expected.ino() != actual.ino()
        || expected.len() != actual.len()
        || expected.mtime() != actual.mtime()
        || expected.mtime_nsec() != actual.mtime_nsec()
    {
        return Err(format!(
            "unsafe export source entry changed while reading: {}",
            path.display()
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_same_file(
    _expected: &fs::Metadata,
    actual: &fs::Metadata,
    path: &Path,
) -> Result<(), String> {
    if !actual.is_file() {
        return Err(format!(
            "unsafe export source entry changed while reading: {}",
            path.display()
        ));
    }
    Ok(())
}

pub fn delete_session_artifacts(sessions_root: &Path, session_id: &str) -> Result<(), String> {
    let session_dir = session_dir_from_root(sessions_root, session_id)?;
    if !session_dir.exists() {
        return Ok(());
    }

    reject_existing_symlink(&session_dir, "session directory")?;
    let sessions_root = canonicalize_existing(sessions_root, "session base directory")?;
    let canonical_session = canonicalize_existing(&session_dir, "session directory")?;
    ensure_child_path(&sessions_root, &canonical_session, "session directory")?;
    fs::remove_dir_all(&canonical_session).map_err(|err| {
        format!(
            "failed to delete session {}: {err}",
            canonical_session.display()
        )
    })
}

pub fn managed_skill_dir_from_session(
    sessions_root: &Path,
    session_id: &str,
    package_name: &str,
) -> Result<PathBuf, String> {
    validate_skill_name(package_name)?;
    let session_dir = session_dir_from_root(sessions_root, session_id)?;
    if !session_dir.exists() {
        return Err(format!(
            "session directory does not exist: {}",
            session_dir.display()
        ));
    }

    reject_existing_symlink(&session_dir, "session directory")?;
    let canonical_session = canonicalize_existing(&session_dir, "session directory")?;
    let candidates = [
        canonical_session.join("generated").join(package_name),
        canonical_session.join("skill-package").join(package_name),
    ];

    for candidate in candidates {
        reject_existing_symlink(&candidate, "managed skill package directory")?;
        if candidate.is_dir() {
            let canonical_candidate =
                canonicalize_existing(&candidate, "managed skill package directory")?;
            ensure_child_path(
                &canonical_session,
                &canonical_candidate,
                "managed skill package directory",
            )?;
            return Ok(canonical_candidate);
        }
    }

    Err(format!(
        "managed skill package directory not found for session {session_id:?} and package {package_name:?}"
    ))
}

fn build_history_artifact_index(session_dir: &Path) -> Result<HistoryArtifactIndex, String> {
    let skill_package = find_history_skill_package_dir(session_dir)?
        .map(|path| HistorySkillPackageIndex {
            exists: true,
            name: path
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.to_string()),
            path: Some(path.to_string_lossy().to_string()),
        })
        .unwrap_or(HistorySkillPackageIndex {
            exists: false,
            name: None,
            path: None,
        });

    Ok(HistoryArtifactIndex {
        trace: is_regular_file(&session_dir.join("trace.json"))?,
        task_model: is_regular_file(&session_dir.join("task-model.json"))?,
        capability_plan: is_regular_file(&session_dir.join("capability-plan.json"))?,
        generation_report: is_regular_file(&generation_report_path(session_dir))?,
        skill_package,
        verification: is_regular_file(&session_dir.join("verification.json"))?,
    })
}

fn find_history_skill_package_dir(session_dir: &Path) -> Result<Option<PathBuf>, String> {
    for base in [
        session_dir.join("generated"),
        session_dir.join("skill-package"),
    ] {
        reject_existing_symlink(&base, "skill package root")?;
        if !base.is_dir() {
            continue;
        }
        let canonical_base = canonicalize_existing(&base, "skill package root")?;
        ensure_child_path(session_dir, &canonical_base, "skill package root")?;
        let mut entries = fs::read_dir(&canonical_base)
            .map_err(|err| {
                format!(
                    "failed to read skill package root {}: {err}",
                    canonical_base.display()
                )
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| {
                format!(
                    "failed to read skill package entry in {}: {err}",
                    canonical_base.display()
                )
            })?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            reject_existing_symlink(&path, "skill package directory")?;
            if entry
                .file_type()
                .map_err(|err| format!("failed to inspect {}: {err}", path.display()))?
                .is_dir()
            {
                let canonical = canonicalize_existing(&path, "skill package directory")?;
                ensure_child_path(session_dir, &canonical, "skill package directory")?;
                return Ok(Some(canonical));
            }
        }
    }
    Ok(None)
}

fn read_history_skill_package(session_dir: &Path) -> Result<Option<HistorySkillPackage>, String> {
    let Some(root) = find_history_skill_package_dir(session_dir)? else {
        return Ok(None);
    };
    let name = root
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| format!("invalid skill package directory: {}", root.display()))?
        .to_string();
    let mut files = Vec::new();
    if let Err(err) = collect_history_skill_files(&root, &root, &mut files) {
        if is_history_skill_preview_limit_error(&err) {
            return Ok(None);
        }
        return Err(err);
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));

    Ok(Some(HistorySkillPackage {
        id: format!("skill-{name}"),
        name,
        created_at: "1970-01-01T00:00:00.000Z".to_string(),
        root_dir: root.to_string_lossy().to_string(),
        files,
        metadata: serde_json::json!({}),
    }))
}

fn read_optional_history_skill_package(
    session_dir: &Path,
) -> Result<Option<HistorySkillPackage>, String> {
    match read_history_skill_package(session_dir) {
        Ok(value) => Ok(value),
        Err(err) if is_history_artifact_security_error(&err) => Err(err),
        Err(_) => Ok(None),
    }
}

fn is_history_skill_preview_limit_error(err: &str) -> bool {
    err.contains("too large for history preview")
        || err.contains("too many files for history preview")
        || err.contains("too many skill package files for history preview")
}

fn collect_history_skill_files(
    root: &Path,
    current: &Path,
    files: &mut Vec<HistorySkillFile>,
) -> Result<(), String> {
    reject_existing_symlink(current, "skill package entry")?;
    let canonical_current = canonicalize_existing(current, "skill package entry")?;
    ensure_child_path(root, &canonical_current, "skill package entry")?;

    for entry in fs::read_dir(&canonical_current).map_err(|err| {
        format!(
            "failed to read skill package entry {}: {err}",
            canonical_current.display()
        )
    })? {
        let entry = entry.map_err(|err| {
            format!(
                "failed to read skill package entry in {}: {err}",
                canonical_current.display()
            )
        })?;
        let path = entry.path();
        reject_existing_symlink(&path, "skill package entry")?;
        let file_type = entry
            .file_type()
            .map_err(|err| format!("failed to inspect {}: {err}", path.display()))?;
        if file_type.is_dir() {
            collect_history_skill_files(root, &path, files)?;
        } else if file_type.is_file() {
            if files.len() >= MAX_HISTORY_SKILL_FILES {
                return Err(format!(
                    "skill package has too many files for history preview: {}",
                    root.display()
                ));
            }
            let canonical_file = canonicalize_existing(&path, "skill package file")?;
            ensure_child_path(root, &canonical_file, "skill package file")?;
            let metadata = fs::metadata(&canonical_file).map_err(|err| {
                format!(
                    "failed to inspect skill package file {}: {err}",
                    canonical_file.display()
                )
            })?;
            if metadata.len() > MAX_HISTORY_SKILL_FILE_BYTES {
                return Err(format!(
                    "skill package file is too large for history preview: {}",
                    canonical_file.display()
                ));
            }
            let relative_path = canonical_file
                .strip_prefix(root)
                .map_err(|err| format!("failed to relativize {}: {err}", canonical_file.display()))?
                .to_string_lossy()
                .replace('\\', "/");
            if files.len() >= MAX_HISTORY_SKILL_FILES {
                return Err(format!(
                    "too many skill package files for history preview: {}",
                    root.display()
                ));
            }
            let content = fs::read_to_string(&canonical_file).map_err(|err| {
                format!(
                    "failed to read skill package file {}: {err}",
                    canonical_file.display()
                )
            })?;
            files.push(HistorySkillFile {
                path: relative_path,
                content,
            });
        } else {
            return Err(format!(
                "unsupported skill package entry: {}",
                path.display()
            ));
        }
    }

    Ok(())
}

fn generation_report_path(session_dir: &Path) -> PathBuf {
    let generated_report = session_dir.join("generated").join("generation-report.json");
    if generated_report.exists() {
        generated_report
    } else {
        session_dir.join("generation-report.json")
    }
}

fn read_json_file(path: &Path) -> Result<serde_json::Value, String> {
    reject_existing_symlink(path, "json artifact")?;
    let content = read_to_string_without_following_symlink(path)?;
    serde_json::from_str(&content)
        .map_err(|err| format!("failed to parse json artifact {}: {err}", path.display()))
}

fn validate_session_json_id(
    session: &serde_json::Value,
    expected_session_id: &str,
) -> Result<(), String> {
    if session_id_matches_directory(session, expected_session_id) {
        return Ok(());
    }
    Err(format!(
        "session id mismatch: session.json id must match directory {expected_session_id:?}"
    ))
}

fn session_id_matches_directory(session: &serde_json::Value, directory_id: &str) -> bool {
    session
        .get("id")
        .and_then(|value| value.as_str())
        .is_some_and(|session_id| session_id == directory_id)
}

fn read_to_string_without_following_symlink(path: &Path) -> Result<String, String> {
    let mut file = open_regular_file_without_following_symlink(path)?;
    let metadata = file
        .metadata()
        .map_err(|err| format!("failed to inspect json artifact {}: {err}", path.display()))?;
    if metadata.len() > MAX_HISTORY_JSON_BYTES {
        return Err(format!("json artifact is too large: {}", path.display()));
    }
    let mut content = String::new();
    file.read_to_string(&mut content)
        .map_err(|err| format!("failed to read json artifact {}: {err}", path.display()))?;
    Ok(content)
}

fn read_optional_json_file(path: &Path) -> Result<Option<serde_json::Value>, String> {
    if !is_regular_file(path)? {
        return Ok(None);
    }
    read_json_file(path).map(Some)
}

fn read_optional_history_json_file(path: &Path) -> Result<Option<serde_json::Value>, String> {
    match read_optional_json_file(path) {
        Ok(value) => Ok(value),
        Err(err) if err.contains("failed to parse json artifact") => Ok(None),
        Err(err) => Err(err),
    }
}

fn is_history_artifact_security_error(err: &str) -> bool {
    err.contains("unsafe") || err.contains("symlink")
}

fn is_regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                return Err(format!("unsafe artifact: {} is a symlink", path.display()));
            }
            Ok(metadata.is_file())
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(format!(
            "failed to inspect artifact {}: {err}",
            path.display()
        )),
    }
}

fn copy_directory_tree(
    source: &Path,
    destination: &Path,
    source_root: &Path,
) -> Result<(), String> {
    reject_existing_symlink(source, "source skill package entry")?;
    let canonical_source = canonicalize_existing(source, "source skill package entry")?;
    ensure_child_path(source_root, &canonical_source, "source skill package entry")?;

    fs::create_dir(destination).map_err(|err| {
        format!(
            "failed to create directory {}: {err}",
            destination.display()
        )
    })?;

    for entry in fs::read_dir(source)
        .map_err(|err| format!("failed to read directory {}: {err}", source.display()))?
    {
        let entry = entry.map_err(|err| {
            format!(
                "failed to read directory entry in {}: {err}",
                source.display()
            )
        })?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        reject_existing_symlink(&source_path, "source skill package entry")?;
        let file_type = entry
            .file_type()
            .map_err(|err| format!("failed to read file type {}: {err}", source_path.display()))?;

        if file_type.is_dir() {
            copy_directory_tree(&source_path, &destination_path, source_root)?;
        } else if file_type.is_file() {
            if let Some(parent) = destination_path.parent() {
                ensure_child_path(destination, parent, "install file parent")?;
            }
            fs::copy(&source_path, &destination_path).map_err(|err| {
                format!(
                    "failed to copy {} to {}: {err}",
                    source_path.display(),
                    destination_path.display()
                )
            })?;
        } else {
            return Err(format!(
                "unsupported source skill package entry: {}",
                source_path.display()
            ));
        }
    }

    Ok(())
}

fn validate_skill_name(value: &str) -> Result<(), String> {
    let is_valid = value.len() <= 63
        && value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || (byte == b'-' && index > 0)
        })
        && !value.ends_with('-');

    if value.is_empty() || !is_valid {
        return Err(format!("unsafe package name: {value:?}"));
    }
    Ok(())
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

fn validate_relative_file_path(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.contains('\\') || path.contains("//") {
        return Err(format!("unsafe file path: {path:?}"));
    }

    let candidate = Path::new(path);
    if candidate.is_absolute() {
        return Err(format!("unsafe file path: {path:?}"));
    }

    let mut cleaned = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(value) => {
                let segment = value
                    .to_str()
                    .ok_or_else(|| format!("unsafe file path: {path:?}"))?;
                if segment.is_empty() || segment == "." || segment == ".." {
                    return Err(format!("unsafe file path: {path:?}"));
                }
                cleaned.push(segment);
            }
            _ => return Err(format!("unsafe file path: {path:?}")),
        }
    }

    if cleaned.as_os_str().is_empty() {
        return Err(format!("unsafe file path: {path:?}"));
    }

    Ok(cleaned)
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

fn is_supported_video_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "mov" | "mp4" | "m4v" | "webm"
    )
}
