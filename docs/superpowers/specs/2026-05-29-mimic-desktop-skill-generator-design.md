# Mimic Desktop Skill Generator Design

## Summary

Mimic is a macOS-first desktop recording application that turns a human desktop demonstration into a reviewable, testable local agent skill package. The user manually starts and ends a screen recording, optionally grants local context collection permissions, describes the task goal, and lets the app infer the task purpose, key actions, workflow, and non-GUI automation path.

The MVP generates a local skill package rather than directly operating the GUI. The generated package can be inspected, opened in Finder, manually installed, exported, or installed with one click into Codex or Claude Code.

## Product Shape

The application should feel like a recording tool first. The primary screen focuses on starting a recording, selecting a window or screen, describing the task goal, and seeing recording state. Analysis, skill generation, and verification happen after recording ends.

The app shell has four main areas:

- Recording Sessions: start, pause, stop, describe, analyze, and review a session.
- Permission Center: manage screen recording, accessibility, browser URL, terminal history, file event, and clipboard collection permissions.
- Skill Library: view generated skills, inspect files, rerun verification, export, or install into supported agents.
- Run History: revisit previous recordings, traces, task models, capability plans, generated packages, and verification reports.

The generated result page includes:

- File tree for the generated skill package.
- Content preview for `SKILL.md`, scripts, tests, references, and README.
- One-click install to Codex.
- One-click install to Claude Code.
- Open skill directory.
- Rerun sandbox verification.
- Export package as an archive.

## Scope

### MVP Includes

- macOS desktop app as the primary product surface.
- Manual screen recording start and stop.
- Optional user goal description after or before recording.
- Explicitly authorized context collection.
- Local, stage-based processing pipeline with reviewable intermediate artifacts.
- Task understanding from video, OCR, event timeline, and user goal description.
- Capability acquisition through local discovery, network search, install proposals, generated adapters, and permission escalation.
- Skill package generation for local agent use.
- Sandboxed verification in a temporary directory or user-selected test workspace.
- User-controlled install/export flow rather than automatic installation.

### MVP Excludes

- Perfect automation for every desktop application.
- GUI replay as the final automation mechanism.
- Automatic installation without user review.
- Cross-platform desktop support beyond architecture seams for future work.
- Bypassing application security, service terms, or authorization boundaries.

## Architecture

The architecture is a local pipeline behind a recording-tool desktop shell. Each stage writes structured artifacts so the user and developer can inspect, correct, and rerun the workflow from intermediate states.

### Stage 1: Session Capture

The user starts and stops recording manually. The app records the screen and optional microphone audio, checks macOS permissions, stores session metadata, and records which context collectors were enabled.

Output:

- `session.json`
- Raw screen recording
- Optional audio recording

### Stage 2: Context Collection

The app collects only the context types the user explicitly enabled. Candidate collectors include foreground app, window title, browser URL, terminal command history, file system changes, clipboard changes, and accessibility-derived UI metadata where permission is granted.

Each collector can be enabled or disabled independently.

Output:

- Timestamped context event streams

### Stage 3: Trace Builder

The trace builder aligns video, keyframes, OCR, mouse and keyboard observations, and context events into a single timeline. This stage describes what happened without deciding why it happened.

Output:

- `trace.json`

### Stage 4: Task Understanding

A multimodal model reads the trace, video summary, OCR, context logs, and user goal description. It produces a semantic task model that identifies task purpose, inputs, outputs, preconditions, key actions, irrelevant actions, privacy needs, permission needs, and likely automation boundaries.

Output:

- `task-model.json`

### Stage 5: Capability Acquisition

The capability engine turns the task model into a plan for completing the task without GUI operation. It follows this priority order:

1. Reuse: search local CLI tools, API clients, MCP tools, existing Codex or Claude skills, project scripts, system tools, and package managers.
2. Install: search official documentation, package managers, SDKs, CLI tools, MCP servers, OpenAPI specifications, or trusted repositories. Installation requires user confirmation.
3. Generate: create lightweight scripts, API wrappers, CLI adapters, data converters, validators, fixtures, or test harnesses.
4. Escalate or Reject: request authorization when extra permissions, accounts, API keys, private repositories, paid services, or sensitive data access are required. Reject paths that require bypassing security, impersonation, unauthorized data access, or violating service rules.

Every capability candidate records source, trust level, version, installation method, permission needs, risk, authorization status, and verification method.

Output:

- `capability-plan.json`

### Stage 6: Skill Synthesis

The skill generator creates a local package containing the instructions and code needed by an agent to perform the task through tools, APIs, CLIs, or code.

Expected package shape:

```text
generated-skill/
  SKILL.md
  scripts/
  references/
    task-model.json
    capability-plan.json
  tests/
  README.md
  manifest.json
```

The skill must explain when to use it, what inputs it expects, which permissions or credentials it needs, how it executes, how it validates results, and how it fails safely.

Output:

- `skill-package/`

### Stage 7: Sandbox Verification

The verifier runs the generated skill in a temporary directory, a test workspace, or a user-selected test account. Verification focuses on whether the skill can produce the target result through non-GUI mechanisms, not whether it visually reproduces the recording.

Output:

- `verification.json`
- `verification-report.md`

### Stage 8: Skill Export

The app does not automatically install generated skills. It shows the package contents and gives the user explicit actions:

- Install to Codex.
- Install to Claude Code.
- Open skill directory.
- Export archive.
- Rerun verification.
- Edit or regenerate package.

## Core Modules

### Recorder

Owns macOS screen capture, recording state, optional audio capture, and permission status.

### Context Collector

Owns modular collectors for foreground app, window title, browser URL, terminal command history, file events, clipboard changes, and accessibility metadata.

### Trace Builder

Owns event alignment, keyframe indexing, OCR attachment, and timeline normalization.

### Task Modeler

Owns semantic task extraction from trace artifacts and the user goal description.

### Capability Acquisition Engine

Owns local discovery, network search planning, install proposals, generated adapters, permission escalation, and risk classification.

### Skill Generator

Owns package generation for Codex and Claude Code compatible skill formats where possible.

### Sandbox Runner

Owns isolated execution, fixture creation, command invocation, output inspection, and report generation.

### Review UI

Owns user-visible review of timeline, task model, capability plan, generated files, permissions, install targets, and verification status.

## Data Artifacts

### `session.json`

Session index containing recording paths, time range, enabled collectors, user goal description, app version, model versions, and artifact paths.

### `trace.json`

Time-ordered observations such as window changes, URL changes, OCR snippets, visible UI text, typed text, commands, file changes, and clipboard changes.

### `task-model.json`

Semantic task description containing goal, input schema, output schema, preconditions, key actions, irrelevant actions, edge cases, risks, and confidence levels.

### `capability-plan.json`

Capability candidates and selected execution plan, including source, install command, generated code paths, credentials required, authorization status, risk, and verification strategy.

### `skill-package/`

Generated skill directory containing instructions, scripts, references, tests, manifest, and README.

### `verification.json`

Machine-readable verification result containing fixture inputs, commands run, outputs checked, pass/fail status, errors, and repair suggestions.

## User Interaction Flow

1. User opens Mimic and lands on the recording screen.
2. User selects capture target and optional context collectors.
3. App explains required permissions and asks for authorization only when needed.
4. User starts recording and demonstrates a task in any desktop application.
5. User stops recording and optionally adds or edits the task goal description.
6. App builds the trace and shows the timeline.
7. App proposes a task model and lets the user review or correct it.
8. App creates a capability plan. If a tool install, network fetch, credential, or sensitive access is required, it pauses for confirmation.
9. App generates a skill package.
10. App runs sandbox verification and displays the result.
11. User previews generated files.
12. User chooses one-click install to Codex, one-click install to Claude Code, open directory, export, edit, or regenerate.

## Permission And Safety Model

Mimic must make permissions explicit and inspectable. It should never silently install tools, transmit sensitive data, read private resources, use credentials, or publish generated skills.

Authorization prompts must explain:

- What resource will be accessed.
- Why access is required.
- Whether data leaves the machine.
- What will be installed or generated.
- Whether authorization is one-time or persistent.
- What degraded path exists if the user declines.

The app must reject requests that require bypassing security mechanisms, impersonating another user, accessing data without authorization, or violating service rules.

## Error Handling

The pipeline should fail with recoverable, stage-specific errors:

- Missing macOS permission: show the exact permission and how to grant it.
- Low-confidence task model: ask the user to edit the goal, mark key steps, or provide another sample.
- No safe capability found: show searched options and ask whether to authorize install, credentials, or generated adapter code.
- Install failed: show command, error, rollback state, and alternate option.
- Generated code failed tests: show failing test and offer regeneration or manual edit.
- Sandbox verification failed: show fixture, command, output diff, and repair suggestions.

## Testing Strategy

MVP testing should focus on stage boundaries and artifact correctness:

- Unit tests for artifact schemas and validation.
- Unit tests for permission gating and collector enablement.
- Golden tests for trace builder output from sample event streams.
- Model-output contract tests for `task-model.json` and `capability-plan.json`.
- Skill package snapshot tests.
- Sandbox runner integration tests using harmless local fixtures.
- UI tests for recording controls, permission prompts, result preview, install buttons, and open-directory behavior.

## Open Design Notes

- The first implementation should optimize for local transparency and debuggability over invisible automation.
- macOS should be implemented deeply before cross-platform abstractions become a priority.
- Browser companion and diagrams are design aids only; the product itself is a native-style desktop recording tool.
- Installing into Codex and Claude Code should be explicit button actions after content review.
