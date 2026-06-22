#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEvent {
    pub path: String,
    pub relative_path: String,
    pub kind: String,
}

pub fn validate_authorized_directory(path: &str) -> Result<FileEvent, String> {
    let directory = std::path::PathBuf::from(path);
    if path.trim().is_empty() {
        return Err("needs-directory".to_string());
    }
    if directory == std::path::Path::new("/") {
        return Err("restricted-directory".to_string());
    }
    if std::fs::symlink_metadata(&directory)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err("symlink-directory".to_string());
    }
    if let Ok(home) = std::env::var("HOME") {
        if directory == std::path::PathBuf::from(home) {
            return Err("restricted-directory".to_string());
        }
    }
    if !directory.is_dir() {
        return Err("directory-not-found".to_string());
    }
    let canonical = directory
        .canonicalize()
        .map_err(|_| "directory-not-found".to_string())?;
    if canonical == std::path::Path::new("/") {
        return Err("restricted-directory".to_string());
    }
    if let Ok(home) = std::env::var("HOME") {
        if canonical == std::path::PathBuf::from(home) {
            return Err("restricted-directory".to_string());
        }
    }
    Ok(FileEvent {
        path: canonical.to_string_lossy().to_string(),
        relative_path: ".".to_string(),
        kind: "watch-ready".to_string(),
    })
}

pub fn start_watcher(session_id: &str, directories: &[String]) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::Duration;

    let roots = directories
        .iter()
        .map(|directory| validate_authorized_directory(directory))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|event| std::path::PathBuf::from(event.path))
        .collect::<Vec<_>>();
    if roots.is_empty() {
        return Err("needs-directory".to_string());
    }

    let mut active = active_watchers()
        .lock()
        .map_err(|_| "file-event watcher lock poisoned".to_string())?;
    if active.contains_key(session_id) {
        return Err(format!("file-event watcher already active: {session_id}"));
    }

    let stop = Arc::new(AtomicBool::new(false));
    let events = Arc::new(Mutex::new(Vec::new()));
    let thread_stop = Arc::clone(&stop);
    let thread_events = Arc::clone(&events);
    let thread_roots = roots.clone();
    let initial_snapshot = scan_roots(&roots);
    let handle = thread::spawn(move || {
        let mut previous = initial_snapshot;
        while !thread_stop.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(50));
            let next = scan_roots(&thread_roots);
            let mut changes = diff_snapshots(&previous, &next);
            if !changes.is_empty() {
                if let Ok(mut sink) = thread_events.lock() {
                    sink.append(&mut changes);
                }
            }
            previous = next;
        }
        let next = scan_roots(&thread_roots);
        let mut changes = diff_snapshots(&previous, &next);
        if !changes.is_empty() {
            if let Ok(mut sink) = thread_events.lock() {
                sink.append(&mut changes);
            }
        }
    });

    active.insert(
        session_id.to_string(),
        ActiveFileWatcher {
            stop,
            events,
            handle: Some(handle),
        },
    );
    Ok(())
}

pub fn stop_watcher(session_id: &str) -> Result<Vec<FileEvent>, String> {
    use std::sync::atomic::Ordering;

    let watcher = active_watchers()
        .lock()
        .map_err(|_| "file-event watcher lock poisoned".to_string())?
        .remove(session_id);
    let Some(mut watcher) = watcher else {
        return Ok(Vec::new());
    };

    watcher.stop.store(true, Ordering::Relaxed);
    if let Some(handle) = watcher.handle.take() {
        handle
            .join()
            .map_err(|_| "file-event watcher thread panicked".to_string())?;
    }
    let events = watcher
        .events
        .lock()
        .map_err(|_| "file-event watcher events lock poisoned".to_string())?
        .clone();
    Ok(events)
}

struct ActiveFileWatcher {
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    events: std::sync::Arc<std::sync::Mutex<Vec<FileEvent>>>,
    handle: Option<std::thread::JoinHandle<()>>,
}

fn active_watchers(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, ActiveFileWatcher>> {
    static ACTIVE_WATCHERS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, ActiveFileWatcher>>,
    > = std::sync::OnceLock::new();
    ACTIVE_WATCHERS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileFingerprint {
    len: u64,
    modified_ms: u128,
}

fn scan_roots(roots: &[std::path::PathBuf]) -> std::collections::BTreeMap<String, FileFingerprint> {
    let mut files = std::collections::BTreeMap::new();
    for root in roots {
        scan_directory(root, root, &mut files);
    }
    files
}

fn scan_directory(
    root: &std::path::Path,
    directory: &std::path::Path,
    files: &mut std::collections::BTreeMap<String, FileFingerprint>,
) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            scan_directory(root, &path, files);
            continue;
        }
        if !metadata.is_file() {
            continue;
        }
        let relative_path = path
            .strip_prefix(root)
            .unwrap_or(path.as_path())
            .to_string_lossy()
            .to_string();
        files.insert(
            relative_path.clone(),
            FileFingerprint {
                len: metadata.len(),
                modified_ms: metadata
                    .modified()
                    .ok()
                    .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|duration| duration.as_millis())
                    .unwrap_or_default(),
            },
        );
    }
}

fn diff_snapshots(
    previous: &std::collections::BTreeMap<String, FileFingerprint>,
    next: &std::collections::BTreeMap<String, FileFingerprint>,
) -> Vec<FileEvent> {
    let mut events = Vec::new();
    for (relative_path, fingerprint) in next {
        match previous.get(relative_path) {
            None => events.push(file_event(relative_path, "create")),
            Some(previous_fingerprint) if previous_fingerprint != fingerprint => {
                events.push(file_event(relative_path, "modify"));
            }
            Some(_) => {}
        }
    }
    for relative_path in previous.keys() {
        if !next.contains_key(relative_path) {
            events.push(file_event(relative_path, "delete"));
        }
    }
    events
}

fn file_event(relative_path: &str, kind: &str) -> FileEvent {
    FileEvent {
        path: redact_path(relative_path),
        relative_path: relative_path.to_string(),
        kind: kind.to_string(),
    }
}

fn redact_path(relative_path: &str) -> String {
    std::path::Path::new(relative_path)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| relative_path.to_string())
}
