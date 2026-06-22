# Task 18: Real Context Collectors Design

## Status

Current status: completed first implementation.

Task 18 turns the previous context collector placeholders into real, bounded native collectors. Rust owns macOS/native collection, path safety, process calls, and `context-events.jsonl` persistence. TypeScript owns user opt-in, permission state display, collector toggles, and app state updates. Python core only consumes the resulting context events during later video analysis and capability planning.

## Goals

- Start only collectors that the user enabled and that are authorized or explicitly allowed by product policy.
- Persist native context events to the managed session artifact `context-events.jsonl`.
- Append returned events to frontend `ContextEvent` state so analysis and review can use them immediately.
- Support Safari and Chrome current-tab URL snapshots through a constrained AppleScript adapter.
- Support file event collection only for user-provided directories, with root/home/symlink rejection.
- Support clipboard summaries without saving full clipboard content.
- Support terminal context only as an explicit user-provided summary/import, never by reading shell history.
- Mark sensitive or secret events so downstream prompts and UI can preserve review and redaction boundaries.

## Non-Goals

- Full browser history, cookie, credential, or extension-level collection.
- Silent shell history import.
- Full clipboard body persistence.
- Full Accessibility control tree capture.
- Cross-platform native collectors beyond safe no-op or degraded behavior.

## Ownership Boundaries

| Layer | Responsibility |
| --- | --- |
| Rust desktop host | Collector execution, AppleScript/pbpaste calls, file watcher lifecycle, safe path validation, JSONL write, session metadata update |
| TypeScript UI | Collector toggles, user-entered directory/terminal summary, permission-to-collector sync, event append, degraded status display |
| Python core | Consume context events as evidence; no native collection |

## Native Command Contract

Command: `snapshot_context_collectors`

Input:

- `sessionId`: managed session id.
- `phase`: `start`, `stop`, or `snapshot`.
- `collectors`: map of `{ enabled, authorized }`.
- `fileEventDirectories`: user-entered authorized directories.
- `terminalImportSummary`: optional user-entered terminal summary.
- `nowMs`: optional deterministic timestamp for tests.

Output:

- `sessionId`
- `contextEventsPath`
- `events`
- `startedCollectors`
- `skippedCollectors`

Events are serialized as JSON Lines to `context-events.jsonl` only when at least one event is produced. The same events are returned to the UI and appended to `SessionState.contextEvents`.

## Collector Behavior

### Browser URL

- Collector key: `browser-url`.
- Requires `enabled=true` and `authorized=true`.
- Uses AppleScript for Safari and Google Chrome current active tab only.
- Captures `appBundleId`, `url`, optional `title`, adapter name, and scope.
- Does not read browser history or storage.
- Event sensitivity: `sensitive`.
- Skips with `adapter-unavailable` when no supported current tab is available.

### Accessibility and Window Title

- Collector keys: `accessibility`, `window-title`.
- Requires `enabled=true` and `authorized=true`.
- Uses Accessibility/System Events snapshot of the frontmost app and front window title.
- Does not persist a full control tree in Task 18.
- Event sensitivity: `sensitive`.
- Skips with `permission-or-adapter-unavailable` when authorization or adapter access is unavailable.

### File Events

- Collector key: `file-event`.
- Requires `enabled=true`, `authorized=true`, and at least one user-entered directory.
- `start` phase validates directories and starts a watcher.
- `stop` phase stops the watcher and flushes create/modify/delete summaries.
- Rejects empty, root, home, missing, and symlink directories.
- Event payload stores `relativePath`, `pathSummary`, `kind`, and scope. It does not store absolute paths.
- Event sensitivity: `sensitive`.

### Clipboard

- Collector key: `clipboard`.
- Requires `enabled=true`. It does not require macOS TCC authorization, but remains controlled by the Mimic toggle.
- Reads a one-time text summary through `pbpaste` on macOS.
- Does not save full clipboard content.
- Secret-like text is summarized as hidden body with character count.
- Event sensitivity: `secret` when secret-like content is detected, otherwise `sensitive`.

### Terminal

- Collector key: `terminal`.
- Requires `enabled=true`, `authorized=true`, and a non-empty `terminalImportSummary`.
- Uses only the user-provided summary/import.
- Payload includes `explicitImport=true` and `shellHistoryRead=false`.
- Event sensitivity: `sensitive`.
- Skips with `needs-explicit-import` when enabled without a summary.

## Lifecycle

```mermaid
sequenceDiagram
  participant UI as TypeScript UI
  participant Rust as Rust desktop host
  participant Watcher as File watcher
  participant Disk as Session directory

  UI->>Rust: start_recording_session
  Rust-->>UI: recording started
  UI->>Rust: snapshot_context_collectors(phase=start)
  Rust->>Watcher: start authorized file-event watchers
  Rust->>Disk: update session collector metadata
  Rust-->>UI: start events and skipped collectors
  UI->>UI: append ContextEvent and show degraded skips
  UI->>Rust: stop_recording_session
  Rust-->>UI: recording path
  UI->>Rust: snapshot_context_collectors(phase=stop)
  Rust->>Watcher: stop and flush file events
  Rust->>Disk: append context-events.jsonl
  Rust->>Disk: update contextEventsPath
  Rust-->>UI: flushed events
  UI->>UI: append events and attach to pending save/video library
```

## Safety Rules

- Never start a system collector merely because the UI toggle is enabled; use collector authorization except for clipboard, whose authorization is the explicit Mimic toggle.
- Never silently read shell history.
- Never persist full clipboard text.
- Never store absolute file paths from file-event watcher output.
- Never follow symlink session artifacts or watched directories.
- Clean up a started file watcher if session metadata write fails during `start`.

## Tests

Rust:

- `check_permissions_reports_real_and_explainable_collector_boundaries`
- `snapshot_context_collectors_writes_jsonl_and_skips_unallowed_collectors`
- `snapshot_context_collectors_appends_jsonl_with_stable_phase_fallback_ids`
- `snapshot_context_collectors_requires_authorized_directory_for_file_events`
- `snapshot_context_collectors_requires_explicit_terminal_import`
- `snapshot_context_collectors_records_collector_state_in_session_json`
- `file_event_watcher_records_create_modify_delete_during_recording`
- `file_event_watcher_rejects_root_directory`
- `file_event_watcher_rejects_symlink_directory`
- `file_event_watcher_is_cleaned_up_when_start_metadata_write_fails`

TypeScript:

- `sessionStore.test.ts` verifies immutable context event append and `contextEventsPath` artifact updates.
- `app.test.tsx` verifies start/stop collector calls, enabled/authorized filtering, event append, and degraded skip display.

## Completion Criteria

- Starting recording snapshots authorized/allowed collectors before UI enters recording state.
- Stopping recording flushes long-lived file-event watcher output.
- `context-events.jsonl` is written in the managed session directory.
- Frontend state receives returned events and carries them into analysis/video-library save flows.
- Sensitive collectors mark events as `sensitive` or `secret`.
- Unsupported or unauthorized collectors degrade through `skippedCollectors` instead of crashing the recording flow.
