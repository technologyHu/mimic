# Mimic

Mimic is a macOS-first desktop app for turning a recorded desktop workflow into a reviewable local skill package for agent tools such as Codex or Claude Code.

The app lets a user record a task demonstration, or import an existing video, then reviews the task with authorized local context, plans non-GUI capabilities, generates a skill package, verifies it in a sandbox-like flow, and offers explicit export or installation actions.

## What It Does

- Record a desktop task or import an existing demonstration video.
- Capture only user-authorized context such as permissions state, browser URL snapshots, file events, clipboard state, or accessibility metadata.
- Analyze the video and context into a task model with goals, inputs, outputs, workflow steps, evidence, and confidence.
- Discover or plan non-GUI capabilities such as local CLIs, generated adapters, installable tools, or authorization-gated actions.
- Generate a local skill package with `SKILL.md`, references, reports, scripts, tests, and metadata.
- Preview, verify, export, open, delete, regenerate, or install generated skills through explicit user confirmation.
- Keep session artifacts and history so a previous run can be reviewed or regenerated.

## Architecture

Mimic is split into three main layers:

```text
React + TypeScript UI
  Recording, upload, permissions, model settings, analysis review,
  capability plan review, skill preview, verification, history.

Tauri + Rust desktop host
  macOS capture and permissions, safe session directories, native commands,
  Python process hosting, package export, installation, and verification.

Python mimic_core
  Video analysis, task understanding, capability planning, capability
  acquisition, skill generation, schema validation, and deterministic fallbacks.
```

The current MVP is intentionally auditable: intermediate artifacts are written into managed session directories rather than hidden behind a single opaque model response.

## Repository Layout

```text
apps/desktop-ui/       React/Vite desktop UI
apps/desktop-host/     Tauri 2 Rust host and macOS integrations
python/mimic_core/     Python core package for analysis and generation
tests/ut/              TypeScript and Python unit tests
tests/e2e/             Mock macOS MVP smoke test
docs/superpowers/      Design notes, implementation plans, QA docs
specs/                 Spec Kit feature specification and checklist
.specify/              Spec Kit project configuration and templates
.agents/skills/        Project-local Spec Kit skills
```

## Requirements

- macOS for the real desktop app workflow.
- Node.js and npm for the React/Vite UI and Tauri CLI.
- Rust toolchain for the Tauri host.
- Python 3.11+ for `mimic_core`.
- macOS Screen Recording and Accessibility permissions for real recording and context collection.
- Optional model or agent runtime configuration for real video understanding and DeepAgent-backed skill generation.

Tests can run with mocks and deterministic fallbacks, but full product validation requires a macOS machine with permissions, sample video data, model credentials, and target agent install locations.

## Setup

Install JavaScript dependencies:

```bash
npm install
```

Install Python dependencies in your preferred environment:

```bash
python -m pip install -e ".[test]"
```

The Python package depends on `openjiuwen` from the configured development branch. If installation cannot reach that source, deterministic or fake runtime paths are still used by parts of the test suite.

## Development

Run the Vite UI only:

```bash
npm run dev
```

Run the full Tauri desktop app in development mode:

```bash
npm run tauri:dev
```

Build the web assets:

```bash
npm run build
```

Build the macOS Tauri app:

```bash
npm run build:macos
```

Sign a debug macOS build:

```bash
npm run sign:macos:debug
```

## Tests

Run the TypeScript/Vitest suite:

```bash
npm test -- --run
```

Run the mock macOS MVP smoke test:

```bash
npm run smoke:macos
```

Run Python unit tests:

```bash
python -m pytest
```

## Python Core CLI

The Python core can be invoked directly for lower-level workflows:

```bash
python -m mimic_core analyze-video --session-dir <dir> --config-path <model.json> --report-path <report.json>
python -m mimic_core plan-capabilities --session-dir <dir> --options-path <options.json> --report-path <report.json>
python -m mimic_core acquire-capability --session-dir <dir> --request-path <request.json> --report-path <report.json>
python -m mimic_core generate-skill --session-dir <dir> --output-dir <dir> --report-path <report.json>
```

These commands are designed to communicate through files and reports so the Rust host can keep process boundaries, timeouts, and artifact handling explicit.

## Safety Model

Mimic treats recording, context capture, model upload, external installation, credential use, generated file writes, export, deletion, and target-agent installation as actions that need clear user intent. The app should not silently install generated skills or send user data that has not been authorized for the current workflow.

Generated skills are meant to be inspected before use. Verification reports, generation reports, task models, capability plans, and source artifacts are retained with the session so the user can understand why a skill was produced and what evidence was used.

## Current Status

The repository contains an MVP implementation of the desktop app, native host, Python core, tests, Spec Kit documentation, and QA material. Several real-world paths still require manual validation with actual macOS permissions, real model keys, sample videos, DeepAgent runtime configuration, and Codex or Claude Code install targets.
