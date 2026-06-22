# Mimic macOS MVP E2E Smoke Tests

This directory holds manual and semi-automated acceptance checks for the macOS MVP.

Run the mock smoke test:

```sh
npm run test:e2e:mock
```

The mock script does not open the Tauri GUI, install skills, call model providers, or use the network. It checks that the repository exposes the expected acceptance path and writes reports to `tests/e2e/.artifacts/`.

The real macOS path is documented in `docs/superpowers/qa/macos-mvp-smoke-test.md` and must be run on a Mac with explicit model configuration, user-selected sample video, and confirmed Codex or Claude Code install target.
