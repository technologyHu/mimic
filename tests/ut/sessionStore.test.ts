import { describe, expect, it } from "vitest";

import {
  createDefaultModelConfig,
  createEmptySession,
  type CaptureTarget,
  type ContextEvent
} from "../../apps/desktop-ui/src/core/artifacts";
import {
  createInitialSessionState,
  sessionReducer,
  type CapturePipelineState,
  type PermissionState
} from "../../apps/desktop-ui/src/core/sessionStore";

describe("session store reducer", () => {
  const createdAt = "2026-05-30T00:00:00.000Z";
  const startedAt = "2026-05-30T00:01:00.000Z";
  const pausedAt = "2026-05-30T00:02:00.000Z";
  const resumedAt = "2026-05-30T00:03:00.000Z";
  const stoppedAt = "2026-05-30T00:04:00.000Z";

  const createState = () =>
    createInitialSessionState({
      currentSession: createEmptySession({
        id: "session-001",
        createdAt
      })
    });

  it("starts, pauses, resumes, and stops a recording without ending the paused session", () => {
    const target: CaptureTarget = {
      kind: "display",
      displayId: "display-1",
      title: "Main Display"
    };
    const started = sessionReducer(
      createState(),
      { type: "startRecording", now: startedAt, captureTarget: target }
    );

    expect(started.currentSession.status).toBe("recording");
    expect(started.currentSession.startedAt).toBe(startedAt);
    expect(started.currentSession.updatedAt).toBe(startedAt);
    expect(started.currentSession.target).toEqual(target);
    expect(started.captureTarget).toEqual(target);
    expect(started.currentSession.endedAt).toBeNull();

    const paused = sessionReducer(started, {
      type: "pauseRecording",
      now: pausedAt
    });

    expect(paused.currentSession.status).toBe("idle");
    expect(paused.currentSession.startedAt).toBe(startedAt);
    expect(paused.currentSession.endedAt).toBeNull();
    expect(paused.currentSession.updatedAt).toBe(pausedAt);

    const resumed = sessionReducer(paused, {
      type: "resumeRecording",
      now: resumedAt
    });

    expect(resumed.currentSession.status).toBe("recording");
    expect(resumed.currentSession.startedAt).toBe(startedAt);
    expect(resumed.currentSession.endedAt).toBeNull();
    expect(resumed.currentSession.updatedAt).toBe(resumedAt);

    const stopped = sessionReducer(resumed, {
      type: "stopRecording",
      now: stoppedAt,
      goalDescription: "Generate a skill from a recorded terminal workflow",
      recordingPath: "sessions/session-001/source-video.mov"
    });

    expect(stopped.currentSession.status).toBe("captured");
    expect(stopped.currentSession.endedAt).toBe(stoppedAt);
    expect(stopped.currentSession.updatedAt).toBe(stoppedAt);
    expect(stopped.currentSession.goalDescription).toBe(
      "Generate a skill from a recorded terminal workflow"
    );
    expect(stopped.currentSession.videoSource).toEqual({
      kind: "recording",
      recordingPath: "sessions/session-001/source-video.mov"
    });
    expect(stopped.currentSession.artifacts.videoPath).toBe(
      "sessions/session-001/source-video.mov"
    );
  });

  it("starts analysis explicitly after a recording is captured", () => {
    const started = sessionReducer(
      createState(),
      { type: "startRecording", now: startedAt }
    );
    const captured = sessionReducer(started, {
      type: "stopRecording",
      now: stoppedAt,
      goalDescription: "Generate a skill from a recorded terminal workflow",
      recordingPath: "sessions/session-001/source-video.mov"
    });

    const analyzing = sessionReducer(captured, {
      type: "startAnalysis",
      now: "2026-05-30T00:05:00.000Z"
    });

    expect(analyzing.currentSession.status).toBe("analyzing");
    expect(analyzing.currentSession.videoSource).toEqual(captured.currentSession.videoSource);
    expect(analyzing.currentSession.artifacts.videoPath).toBe(
      "sessions/session-001/source-video.mov"
    );
  });

  it("imports an uploaded video as an analyzable session", () => {
    const imported = sessionReducer(createState(), {
      type: "importVideo",
      now: startedAt,
      originalPath: "/Users/henry/Desktop/demo.mov",
      importedPath: "sessions/session-001/source-video.mov",
      goalDescription: "Generate a skill from an uploaded browser demo"
    });

    expect(imported.currentSession.status).toBe("captured");
    expect(imported.currentSession.startedAt).toBe(startedAt);
    expect(imported.currentSession.endedAt).toBe(startedAt);
    expect(imported.currentSession.updatedAt).toBe(startedAt);
    expect(imported.currentSession.goalDescription).toBe(
      "Generate a skill from an uploaded browser demo"
    );
    expect(imported.currentSession.videoSource).toEqual({
      kind: "upload",
      originalPath: "/Users/henry/Desktop/demo.mov",
      importedPath: "sessions/session-001/source-video.mov",
      importedAt: startedAt
    });
    expect(imported.currentSession.artifacts.videoPath).toBe(
      "sessions/session-001/source-video.mov"
    );
  });

  it("updates collector enabled and authorized independently with immutable references", () => {
    const state = createState();
    const originalCollectors = state.currentSession.collectors;
    const originalTerminal = originalCollectors.terminal;

    expect(originalTerminal).toEqual({
      enabled: false,
      authorized: false
    });

    const enabled = sessionReducer(state, {
      type: "setCollectorEnabled",
      collector: "terminal",
      enabled: true,
      now: startedAt
    });

    expect(enabled.currentSession.collectors).not.toBe(originalCollectors);
    expect(enabled.currentSession.collectors.terminal).not.toBe(originalTerminal);
    expect(enabled.currentSession.collectors.terminal).toEqual({
      enabled: true,
      authorized: false
    });
    expect(enabled.currentSession.collectors.clipboard).toBe(originalCollectors.clipboard);

    const authorized = sessionReducer(enabled, {
      type: "setCollectorAuthorized",
      collector: "terminal",
      authorized: true,
      now: pausedAt
    });

    expect(authorized.currentSession.collectors.terminal).toEqual({
      enabled: true,
      authorized: true
    });
    expect(enabled.currentSession.collectors.terminal).toEqual({
      enabled: true,
      authorized: false
    });
  });

  it("selects model configuration without mutating the previous state", () => {
    const state = createState();
    const modelConfig = createDefaultModelConfig({
      id: "vision-model",
      provider: "anthropic",
      model: "claude-4-opus",
      allowVideoUpload: true
    });

    const updated = sessionReducer(state, {
      type: "setModelConfig",
      modelConfig
    });

    expect(updated.modelConfig).toEqual(modelConfig);
    expect(updated.modelConfig).not.toBe(modelConfig);
    expect(updated.currentSession.modelConfigId).toBe("vision-model");
    expect(state.modelConfig).toBeNull();

    const cleared = sessionReducer(updated, {
      type: "setModelConfig",
      modelConfig: null
    });

    expect(cleared.modelConfig).toBeNull();
    expect(cleared.currentSession.modelConfigId).toBeNull();
  });

  it("records the initial model configuration id on newly created sessions", () => {
    const modelConfig = createDefaultModelConfig({
      id: "initial-vision-model",
      provider: "openai",
      model: "gpt-4.1"
    });

    const state = createInitialSessionState({
      sessionId: "session-with-model",
      createdAt,
      modelConfig
    });

    expect(state.modelConfig).toEqual(modelConfig);
    expect(state.modelConfig).not.toBe(modelConfig);
    expect(state.currentSession.modelConfigId).toBe("initial-vision-model");
  });

  it("sets capture target in top-level state and current session", () => {
    const target: CaptureTarget = {
      kind: "window",
      windowId: "window-42",
      appBundleId: "com.apple.Terminal",
      title: "Terminal"
    };

    const updated = sessionReducer(createState(), {
      type: "setCaptureTarget",
      captureTarget: target,
      now: startedAt
    });

    expect(updated.captureTarget).toEqual(target);
    expect(updated.captureTarget).not.toBe(target);
    expect(updated.currentSession.target).toEqual(target);
    expect(updated.currentSession.updatedAt).toBe(startedAt);
  });

  it("tracks macOS permission state separately from collector authorization", () => {
    const state = createState();
    const permission: PermissionState = {
      status: "granted",
      checkedAt: startedAt,
      reason: "Screen recording permission is available"
    };

    const updated = sessionReducer(state, {
      type: "setPermissionState",
      permission: "screenRecording",
      state: permission
    });

    expect(updated.permissions.screenRecording).toEqual(permission);
    expect(updated.permissions.screenRecording).not.toBe(permission);
    expect(updated.currentSession.collectors.screen.authorized).toBe(false);
    expect(state.permissions.screenRecording.status).toBe("unknown");
  });

  it("appends context events without mutating the previous event array", () => {
    const state = createState();
    const payload = {
      command: "npm test",
      details: {
        cwd: "/Users/henry/code/personal/mimic"
      }
    };
    const event: ContextEvent = {
      id: "event-001",
      timestampMs: 1000,
      source: "terminal",
      summary: "Ran npm test",
      payload,
      sensitivity: "normal"
    };

    const updated = sessionReducer(state, {
      type: "appendContextEvent",
      event
    });

    expect(updated.contextEvents).toEqual([event]);
    expect(updated.contextEvents).not.toBe(state.contextEvents);
    expect(state.contextEvents).toEqual([]);
    expect(updated.contextEvents[0]).not.toBe(event);

    payload.details.cwd = "/tmp/mutated";
    expect(updated.contextEvents[0].payload).toEqual({
      command: "npm test",
      details: {
        cwd: "/Users/henry/code/personal/mimic"
      }
    });
  });

  it("updates the managed context events artifact path when native collectors append events", () => {
    const state = createState();
    const event: ContextEvent = {
      id: "ctx-browser-url-001",
      timestampMs: 1000,
      source: "browser-url",
      summary: "浏览器 URL：Safari 当前标签 https://example.test",
      payload: {
        appBundleId: "com.apple.Safari",
        url: "https://example.test"
      },
      sensitivity: "sensitive"
    };

    const updated = sessionReducer(state, {
      type: "appendContextEvent",
      event,
      contextEventsPath: "/managed/sessions/session-001/context-events.jsonl"
    });

    expect(updated.contextEvents).toEqual([event]);
    expect(updated.currentSession.artifacts.contextEventsPath).toBe(
      "/managed/sessions/session-001/context-events.jsonl"
    );
    expect(state.currentSession.artifacts.contextEventsPath).toBeNull();
  });

  it("supports controlled status updates and failure messages", () => {
    const ready = sessionReducer(createState(), {
      type: "setStatus",
      status: "ready",
      now: startedAt
    });

    expect(ready.currentSession.status).toBe("ready");
    expect(ready.currentSession.updatedAt).toBe(startedAt);

    const failed = sessionReducer(ready, {
      type: "failSession",
      errorMessage: "Model configuration is unavailable",
      now: pausedAt
    });

    expect(failed.currentSession.status).toBe("failed");
    expect(failed.currentSession.errorMessage).toBe(
      "Model configuration is unavailable"
    );
    expect(failed.currentSession.updatedAt).toBe(pausedAt);
    expect(failed.capturePipeline).toEqual({
      status: "failed",
      errorMessage: "Model configuration is unavailable"
    });

    const failedAgain = sessionReducer(failed, {
      type: "failSession",
      errorMessage: "Capture pipeline unavailable",
      now: resumedAt
    });

    expect(failedAgain.currentSession.errorMessage).toBe(
      "Capture pipeline unavailable"
    );
    expect(failedAgain.capturePipeline.errorMessage).toBe(
      "Capture pipeline unavailable"
    );
  });

  it("tracks capture pipeline state and error details outside the session status", () => {
    const running: CapturePipelineState = {
      status: "running",
      errorMessage: null
    };
    const degraded: CapturePipelineState = {
      status: "degraded",
      errorMessage: "Clipboard collector unavailable"
    };

    const started = sessionReducer(createState(), {
      type: "setCapturePipelineState",
      pipeline: running
    });
    const updated = sessionReducer(started, {
      type: "setCapturePipelineState",
      pipeline: degraded
    });

    expect(started.capturePipeline).toEqual(running);
    expect(started.capturePipeline).not.toBe(running);
    expect(updated.capturePipeline).toEqual(degraded);
    expect(updated.capturePipeline).not.toBe(degraded);
    expect(started.capturePipeline).toEqual(running);
  });

  it("ignores invalid recording lifecycle transitions", () => {
    const idle = createState();

    const stoppedFromIdle = sessionReducer(idle, {
      type: "stopRecording",
      now: stoppedAt,
      goalDescription: "Should not stop",
      recordingPath: "sessions/session-001/source-video.mov"
    });
    expect(stoppedFromIdle).toBe(idle);

    const pausedFromIdle = sessionReducer(idle, {
      type: "pauseRecording",
      now: pausedAt
    });
    expect(pausedFromIdle).toBe(idle);

    const resumedFromFreshIdle = sessionReducer(idle, {
      type: "resumeRecording",
      now: resumedAt
    });
    expect(resumedFromFreshIdle).toBe(idle);

    const recording = sessionReducer(idle, {
      type: "startRecording",
      now: startedAt
    });
    const startWhileRecording = sessionReducer(recording, {
      type: "startRecording",
      now: resumedAt
    });
    expect(startWhileRecording).toBe(recording);

    const importWhileRecording = sessionReducer(recording, {
      type: "importVideo",
      now: resumedAt,
      originalPath: "replacement.mov",
      importedPath: "sessions/session-001/source-video.mov",
      goalDescription: "Should not import"
    });
    expect(importWhileRecording).toBe(recording);

    const resumedWhileRecording = sessionReducer(recording, {
      type: "resumeRecording",
      now: resumedAt
    });
    expect(resumedWhileRecording).toBe(recording);

    const paused = sessionReducer(recording, {
      type: "pauseRecording",
      now: pausedAt
    });
    const importWhilePaused = sessionReducer(paused, {
      type: "importVideo",
      now: resumedAt,
      originalPath: "replacement.mov",
      importedPath: "sessions/session-001/source-video.mov",
      goalDescription: "Should not import"
    });
    expect(importWhilePaused).toBe(paused);
  });
});
