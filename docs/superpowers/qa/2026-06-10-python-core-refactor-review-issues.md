# Python Core Refactor Review Issues

Date: 2026-06-10

Scope: post-refactor review of the Python core, Rust desktop host, and TS UI boundaries for video analysis, capability planning, and skill generation.

## Recommended Fix Order

1. Restore a usable secret resolution path for Python host calls without sending plaintext API keys in per-operation Tauri IPC payloads.
2. Move model API keys out of frontend localStorage and into a Rust-owned memory registry or secure storage.
3. Add a user confirmation flow that can enable capability-planning network search for a single authorized run.
4. Add contract tests that cover both secret non-leakage and real Python host usability.

## Issue 1: UI-configured API keys no longer reach Python host calls

Priority: P1

Status: Closed

Original problem:
The frontend now correctly sends only `apiKeyRef` to Tauri/Rust for `analyze_video`, `plan_capabilities`, and `generate_skill`. Rust then resolves that ref only from process environment variables such as `MIMIC_MODEL_CONFIG_API_KEY` or `MIMIC_AGENT_MODEL_CONFIG_API_KEY`. There is no path that registers a key typed in the UI into Rust-owned memory, secure storage, or those env vars. A user who only configures the key in the app UI may pass frontend validation but fail when Python host code tries to resolve the secret.

Evidence:
- `apps/desktop-ui/src/App.tsx` persists full model configs through `saveStoredModelConfig` and `saveStoredAgentModelConfig`.
- `apps/desktop-ui/src/App.tsx` sends only `apiKeyRef` in Python host payloads.
- `apps/desktop-host/src/agent_orchestrator.rs` resolves API keys only through `std::env::var(api_key_ref_env_name(...))`.
- `python/mimic_core/task_understanding.py` raises when an `apiKeyRef` has no corresponding environment variable.

Resolution approach:
Introduce a Rust-owned secret resolver. The lowest-risk version is an in-memory registry command that stores the current UI-entered API key under a stable `apiKeyRef` before Python host calls. A more durable version should use macOS Keychain or another secure store and keep only non-secret model config plus `apiKeyRef` in frontend storage. After that, `model_config_with_secret_env` should resolve from the registry/secure store and inject the secret only into the scoped Python child process env.

Suggested tests:
- Frontend: when the user saves or uses a model config with an API key, the app registers the secret out-of-band and still sends only `apiKeyRef` in `analyze_video`, `plan_capabilities`, and `generate_skill`.
- Rust: `model_config_with_secret_env` resolves `apiKeyRef` from the new resolver and never persists or serializes plaintext `apiKey`.
- Integration/contract: a UI-configured key reaches the fake Python host as `MIMIC_MODEL_CONFIG_API_KEY` / `MIMIC_AGENT_MODEL_CONFIG_API_KEY` without appearing in JSON artifacts or IPC payload snapshots.

## Issue 2: Model API keys are still stored in frontend localStorage

Priority: P1

Status: Closed

Problem:
Even though plaintext API keys no longer cross the per-operation Tauri IPC boundary, the current settings path still stores `ModelConfig.apiKey` in browser localStorage. This leaves secrets in frontend runtime storage and devtools-accessible state, which does not match the target design of Rust-resolved secrets through secure storage or a memory registry.

Evidence:
- `apps/desktop-ui/src/App.tsx` writes normalized model config JSON to `mimic.modelConfig`, `mimic.agentModelConfig`, and `mimic.skillVerificationModelConfig`.
- `apps/desktop-ui/src/core/artifacts.ts` still models `apiKey` as part of `ModelConfig`, so the persisted config includes the secret when present.
- Existing tests assert localStorage contains configured model values and still seed localStorage with `apiKey` fixtures.

Resolution approach:
Split model configuration into secret and non-secret parts. Persist provider/model/endpoint/options and an `apiKeyRef` in localStorage. Store the actual API key through the same Rust secret resolver proposed in Issue 1. For migration, load legacy localStorage keys once, register them with Rust, then rewrite localStorage with the plaintext removed.

Suggested tests:
- Loading a legacy localStorage config with `apiKey` migrates the key into the secret resolver and rewrites stored JSON without `apiKey`.
- Saving model settings never writes plaintext `apiKey` into localStorage.
- UI still displays masked key state based on resolver metadata or local transient state.

## Issue 3: Network search authorization bridge has no reachable UI confirmation flow

Priority: P2

Status: Closed

Problem:
The Rust/Python bridge for capability-planning network search is implemented: when `allowedNetworkSearch` is true, Rust injects `MIMIC_CAPABILITY_NETWORK_AUTHORIZED=1` into the Python child process. However the UI currently creates `CAPABILITY_NETWORK_SEARCH` as a constant with `authorized: false`, so the authorized path is not reachable from normal app usage.

Evidence:
- `apps/desktop-ui/src/App.tsx` defines `CAPABILITY_NETWORK_SEARCH` with `authorized: false`.
- `apps/desktop-ui/src/core/capabilityPlanning.ts` can describe enabled, pending, and disabled states, but no UI state transitions currently enable it.
- `apps/desktop-host/src/commands.rs` only injects `MIMIC_CAPABILITY_NETWORK_AUTHORIZED=1` when `allowedNetworkSearch` is true.

Resolution approach:
Replace the constant with per-run state and a confirmation dialog. The default should remain disabled. If capability planning needs remote discovery, show a clear network-search confirmation and set `allowedNetworkSearch: true` only for that run after user approval. Keep install authorization separate from network authorization.

Suggested tests:
- Default skill generation sends `allowedNetworkSearch: false` and displays the local-only copy.
- Confirming network search sends `allowedNetworkSearch: true`.
- Rust injects network env only for the confirmed run and never injects install authorization env as a side effect.

## Issue 4: Coverage verifies secret non-leakage but not real usability

Priority: P2

Status: Closed

Problem:
Current tests cover that IPC payloads and runtime config artifacts do not contain plaintext API keys. Rust tests also cover env injection when process env vars are manually set. Missing coverage is the end-to-end contract that a key entered in the UI remains usable by Python host calls after being removed from IPC payloads.

Evidence:
- `tests/ut/app.test.tsx` asserts `analyze_video` and `generate_skill` payloads do not contain `apiKey`.
- `tests/ut/capabilityPlanning.test.ts` asserts `plan_capabilities` payloads do not contain `apiKey`.
- `tests/ut/app.test.tsx` covers registering newly entered and legacy-migrated UI keys through `register_model_secret` while rewriting localStorage without plaintext `apiKey`.
- `apps/desktop-host/tests/task04.rs` covers resolver-backed env injection for `analyze_video`: the test registers `mimic://model-config/api-key`, invokes the Rust host with only `apiKeyRef`, verifies the runtime config omits plaintext `apiKey`, and verifies the fake Python host receives `MIMIC_MODEL_CONFIG_API_KEY`.
- `apps/desktop-host/src/agent_orchestrator.rs` unit tests cover process-env resolution, memory-registry resolution, and ignoring plaintext `apiKey` from IPC payloads.
- `tests/ut/test_video_analysis_agent.py`, `tests/ut/test_capability_planning_agent.py`, and `tests/ut/test_generate_skill.py` cover Python-side `apiKeyRef/apiKeyEnv` propagation to Agent configuration without exposing `apiKey`.

Resolution:
Implemented the secret resolver contract across the UI, Rust host, and Python Agent boundary. The UI registers keys through `register_model_secret` and persists only non-secret config plus `apiKeyRef`; Rust resolves `apiKeyRef` from the memory registry or process env and injects the secret only into the scoped Python child process env; Python receives `apiKeyEnv`/`apiKeyRef` metadata without plaintext `apiKey`.

Verification:
- `npm test -- --run`
- `python3 -m pytest tests/ut`
- `/Users/henry/.cargo/bin/cargo test --manifest-path apps/desktop-host/Cargo.toml`
