import { describe, expect, it } from "vitest";

import {
  createDefaultModelConfig,
  createEmptySession,
  type ContextEvent,
  type ModelConfig,
  type TaskModel,
  type TraceEvent
} from "../../apps/desktop-ui/src/core/artifacts";
import {
  buildReviewTrace,
  buildTrace,
  understandTask,
  modelTask,
  PipelineError,
  type VideoPreprocessResult,
  type TaskUnderstandingInput,
  type TaskUnderstandingModelProvider
} from "../../apps/desktop-ui/src/core/pipeline";

const fixedNow = "2026-05-30T00:00:00.000Z";

function makeTaskModel(overrides: Partial<TaskModel> = {}): TaskModel {
  return {
    id: overrides.id ?? "task-1",
    goal: overrides.goal ?? "整理桌面演示流程",
    inputs: overrides.inputs ?? ["录屏"],
    outputs: overrides.outputs ?? ["可复用技能"],
    preconditions: overrides.preconditions ?? ["用户已授权分析"],
    keyActions: overrides.keyActions ?? ["打开终端", "运行命令"],
    ignoredActions: overrides.ignoredActions ?? ["等待页面加载"],
    risks: overrides.risks ?? [],
    evidence: overrides.evidence ?? ["trace-1"],
    confidence: overrides.confidence ?? 0.86
  };
}

function makeProvider(task: TaskModel): TaskUnderstandingModelProvider {
  return {
    async understandTask() {
      return task;
    }
  };
}

function makeRecordingSession(goalDescription = "分析演示视频") {
  return createEmptySession({
    id: "session-001",
    createdAt: fixedNow,
    goalDescription,
    videoSource: {
      kind: "recording",
      recordingPath: "sessions/session-001/source-video.mov"
    }
  });
}

describe("pipeline trace and task modeling", () => {
  it("copies observations, sorts by timestamp, and assigns stable trace ids", () => {
    const observations = [
      { timestampMs: 300, source: "window-title" as const, summary: "窗口切换到浏览器" },
      { timestampMs: 100, source: "terminal" as const, summary: "命令：npm test" },
      { timestampMs: 200, source: "browser-url" as const, summary: "URL：https://example.test" }
    ];

    const trace = buildTrace(observations);

    expect(trace.map((event) => event.timestampMs)).toEqual([100, 200, 300]);
    expect(trace.map((event) => event.id)).toEqual(["trace-1", "trace-2", "trace-3"]);
    expect(observations.map((event) => event.timestampMs)).toEqual([300, 100, 200]);
  });

  it("infers supported trace kinds while preserving evidence and sensitivity", () => {
    const trace = buildTrace([
      {
        timestampMs: 1,
        source: "terminal",
        summary: "命令：git status",
        payload: { command: "git status" },
        evidence: [{ source: "terminal", eventId: "ctx-1", summary: "terminal captured command" }],
        sensitivity: "secret"
      },
      {
        timestampMs: 2,
        source: "browser-url",
        summary: "URL：https://example.test/docs",
        evidence: [{ source: "browser-url", eventId: "ctx-2", summary: "browser url captured" }]
      },
      {
        timestampMs: 3,
        source: "clipboard",
        summary: "剪贴板：复制 token",
        evidence: [{ source: "clipboard", eventId: "ctx-3", summary: "clipboard changed" }]
      },
      {
        timestampMs: 4,
        source: "accessibility",
        summary: "输入：点击保存按钮",
        evidence: [{ source: "accessibility", eventId: "ctx-4", summary: "button click" }]
      },
      {
        timestampMs: 5,
        source: "screen",
        summary: "OCR：Save complete",
        evidence: [{ source: "video", framePath: "frames/0005.png", summary: "frame text" }]
      }
    ]);

    expect(trace.map((event) => event.kind)).toEqual([
      "command",
      "url",
      "clipboard",
      "input",
      "ocr"
    ]);
    expect(trace[0].sensitivity).toBe("secret");
    expect(trace[0].summary).toContain("命令");
    expect(trace[0].evidence).toEqual([
      { source: "terminal", eventId: "ctx-1", summary: "terminal captured command" }
    ]);
    expect(trace[4].evidence[0]).toMatchObject({
      source: "video",
      framePath: "frames/0005.png"
    });
  });

  it("uses a provider to model a task and validates the returned task model", async () => {
    const trace = buildTrace([
      { timestampMs: 1, source: "terminal", summary: "命令：npm test" }
    ]);
    const config = createDefaultModelConfig({ allowVideoUpload: true });

    const task = await modelTask(
      {
        sessionId: "session-001",
        goalDescription: "把演示变成技能",
        videoPath: "sessions/session-001/source-video.mov",
        videoSourceKind: "recording",
        keyframePaths: ["frames/0001.png"],
        ocrText: ["npm test passed"],
        traceEvents: trace,
        contextEvents: [],
        constraints: [],
        risks: []
      },
      config,
      makeProvider(makeTaskModel())
    );

    expect(task.goal).toBe("整理桌面演示流程");
    expect(task.keyActions).toContain("运行命令");
    expect(task.confidence).toBe(0.86);
  });

  it("lowers confidence and records risks when goal or timeline is empty", async () => {
    const config = createDefaultModelConfig({ allowVideoUpload: true });
    const task = await modelTask(
      {
        sessionId: "session-001",
        goalDescription: " ",
        videoPath: "sessions/session-001/source-video.mov",
        videoSourceKind: "recording",
        keyframePaths: [],
        ocrText: [],
        traceEvents: [],
        contextEvents: [],
        constraints: [],
        risks: []
      },
      config,
      makeProvider(makeTaskModel({ goal: "未命名任务", risks: [], confidence: 0.9 }))
    );

    expect(task.goal).toBe("未命名任务");
    expect(task.confidence).toBeLessThan(0.9);
    expect(task).not.toHaveProperty("risks");
  });

  it("blocks task understanding when complete video upload is disabled", async () => {
    const session = makeRecordingSession();
    const config = createDefaultModelConfig({
      provider: "openai",
      allowVideoUpload: false,
      allowContextUpload: true
    });

    await expect(
      understandTask({
        session,
        modelConfig: config,
        provider: makeProvider(makeTaskModel()),
        traceEvents: [],
        contextEvents: [],
        keyframePaths: ["frames/0002.png"],
        ocrText: []
      })
    ).rejects.toMatchObject({
      code: "video-upload-disabled"
    });
  });

  it("blocks local heuristic provider for recording or uploaded video understanding", async () => {
    const session = makeRecordingSession();
    const config = createDefaultModelConfig({
      provider: "local",
      allowVideoUpload: true,
      allowContextUpload: true
    });

    await expect(
      understandTask({
        session,
        modelConfig: config,
        provider: makeProvider(makeTaskModel()),
        traceEvents: [],
        contextEvents: [],
        keyframePaths: [],
        ocrText: []
      })
    ).rejects.toMatchObject({
      code: "missing-model-config"
    });
  });

  it("lowers confidence for a missing goal through the understandTask entrypoint", async () => {
    const session = makeRecordingSession("");

    const task = await understandTask({
      session,
      modelConfig: createDefaultModelConfig({ provider: "openai", allowVideoUpload: true }),
      provider: makeProvider(makeTaskModel({ confidence: 0.92 })),
      traceEvents: buildTrace([{ timestampMs: 1, source: "terminal", summary: "命令：npm test" }]),
      contextEvents: [],
      keyframePaths: [],
      ocrText: []
    });

    expect(task.confidence).toBe(0.55);
    expect(task).not.toHaveProperty("risks");
  });

  it("deep-copies nested context payloads before provider calls", async () => {
    const contextEvents: ContextEvent[] = [
      {
        id: "ctx-nested",
        timestampMs: 1,
        source: "terminal",
        summary: "命令：npm test",
        payload: { nested: { cwd: "/workspace" } },
        sensitivity: "normal"
      }
    ];
    const provider: TaskUnderstandingModelProvider = {
      async understandTask(input) {
        const nested = input.contextEvents[0].payload.nested as { cwd: string };
        nested.cwd = "/mutated";
        return makeTaskModel();
      }
    };

    await understandTask({
      session: makeRecordingSession(),
      modelConfig: createDefaultModelConfig({
        provider: "openai",
        allowVideoUpload: true,
        allowContextUpload: true
      }),
      provider,
      traceEvents: [],
      contextEvents,
      keyframePaths: [],
      ocrText: []
    });

    expect(contextEvents[0].payload).toEqual({ nested: { cwd: "/workspace" } });
  });

  it("copies model config before handing it to the provider", async () => {
    const modelConfig: ModelConfig = createDefaultModelConfig({
      id: "model-copy",
      provider: "openai",
      allowVideoUpload: true,
      allowContextUpload: true
    });
    const provider: TaskUnderstandingModelProvider = {
      async understandTask(_input, config) {
        config.allowVideoUpload = false;
        config.model = "mutated-model";
        return makeTaskModel();
      }
    };

    await understandTask({
      session: makeRecordingSession(),
      modelConfig,
      provider,
      traceEvents: [],
      contextEvents: [],
      keyframePaths: [],
      ocrText: []
    });

    expect(modelConfig.allowVideoUpload).toBe(true);
    expect(modelConfig.model).toBe("gpt-4.1");
  });

  it("throws a structured error when the provider returns an invalid model", async () => {
    const config = createDefaultModelConfig({ allowVideoUpload: true });
    await expect(
      modelTask(
        {
          sessionId: "session-001",
          goalDescription: "分析演示",
          videoPath: "sessions/session-001/source-video.mov",
          videoSourceKind: "recording",
          keyframePaths: [],
          ocrText: [],
          traceEvents: buildTrace([{ timestampMs: 1, source: "terminal", summary: "命令：npm test" }]),
          contextEvents: [],
          constraints: [],
          risks: []
        },
        config,
        makeProvider({ goal: "missing fields", confidence: 2 } as TaskModel)
      )
    ).rejects.toMatchObject({
      name: "PipelineError",
      code: "invalid-model-output"
    });
  });

  it("normalizes recording and uploaded videos into the same task input contract", async () => {
    const config = createDefaultModelConfig({
      provider: "openai",
      allowVideoUpload: true,
      allowContextUpload: true
    });
    const inputs: TaskUnderstandingInput[] = [];
    const provider: TaskUnderstandingModelProvider = {
      async understandTask(input) {
        inputs.push(input);
        return makeTaskModel({ evidence: [input.videoPath ?? "missing"] });
      }
    };

    await understandTask({
      session: makeRecordingSession(""),
      modelConfig: config,
      provider,
      traceEvents: [],
      contextEvents: [],
      keyframePaths: [],
      ocrText: []
    });
    await understandTask({
      session: createEmptySession({
        id: "session-002",
        createdAt: fixedNow,
        goalDescription: "分析上传视频",
        videoSource: {
          kind: "upload",
          originalPath: "/Users/henry/Desktop/demo.mov",
          importedPath: "sessions/session-002/source-video.mov",
          importedAt: fixedNow
        }
      }),
      modelConfig: config,
      provider,
      traceEvents: [],
      contextEvents: [],
      keyframePaths: [],
      ocrText: []
    });

    expect(inputs[0]).toMatchObject({
      videoPath: "sessions/session-001/source-video.mov",
      videoSourceKind: "recording",
      goalDescription: "未命名任务"
    });
    expect(inputs[1]).toMatchObject({
      videoPath: "sessions/session-002/source-video.mov",
      videoSourceKind: "upload",
      goalDescription: "分析上传视频"
    });
  });

  it("fuses video keyframes, OCR, context events, and user notes into review trace events", () => {
    const preprocess: VideoPreprocessResult = {
      sessionId: "session-001",
      keyframesDir: "/managed/sessions/session-001/keyframes",
      keyframes: [
        {
          id: "kf-000001",
          timestampMs: 0,
          path: "/managed/sessions/session-001/keyframes/frame-000001.png",
          summary: "关键帧 00:00"
        }
      ],
      ocrPath: "/managed/sessions/session-001/ocr.json",
      ocr: {
        status: "degraded",
        adapter: "none",
        items: [],
        reason: "OCR adapter unavailable"
      },
      tracePath: "/managed/sessions/session-001/trace.json",
      traceEvents: [],
      degradations: ["OCR adapter unavailable"]
    };
    const contextEvents: ContextEvent[] = [
      {
        id: "ctx-window",
        timestampMs: 250,
        source: "window-title",
        summary: "前台窗口：Terminal - npm test",
        payload: { appName: "Terminal" },
        sensitivity: "sensitive"
      },
      {
        id: "ctx-url",
        timestampMs: 500,
        source: "browser-url",
        summary: "浏览器 URL：https://example.test/docs",
        payload: { url: "https://example.test/docs" },
        sensitivity: "sensitive"
      }
    ];

    const trace = buildReviewTrace({
      session: makeRecordingSession("生成技能"),
      preprocess,
      contextEvents
    });

    expect(trace.map((event) => event.kind)).toEqual([
      "video-frame",
      "user-note",
      "window",
      "url",
      "ocr"
    ]);
    expect(trace[0].evidence[0]).toMatchObject({
      source: "video",
      framePath: "/managed/sessions/session-001/keyframes/frame-000001.png",
      summary: expect.stringContaining("关键帧")
    });
    expect(trace[2].evidence[0]).toMatchObject({
      source: "window-title",
      eventId: "ctx-window"
    });
    expect(trace[4].summary).toContain("OCR 降级");
    expect(trace[4].evidence[0].summary).toContain("ocr.json");
  });

  it("keeps local review trace but blocks understanding when video upload is unauthorized", async () => {
    const preprocess: VideoPreprocessResult = {
      sessionId: "session-001",
      keyframesDir: "/managed/sessions/session-001/keyframes",
      keyframes: [
        {
          id: "kf-secret",
          timestampMs: 0,
          path: "/managed/sessions/session-001/keyframes/secret.png",
          summary: "关键帧显示 secret"
        }
      ],
      ocrPath: "/managed/sessions/session-001/ocr.json",
      ocr: {
        status: "succeeded",
        adapter: "test",
        items: [
          {
            id: "ocr-secret",
            timestampMs: 0,
            frameId: "kf-secret",
            framePath: "/managed/sessions/session-001/keyframes/secret.png",
            text: "secret text",
            evidenceSummary: "OCR fixture from secret frame"
          }
        ]
      },
      tracePath: "/managed/sessions/session-001/trace.json",
      traceEvents: [],
      degradations: []
    };
    const localTrace = buildReviewTrace({
      session: makeRecordingSession("分析 secret"),
      preprocess,
      contextEvents: []
    });

    await expect(
      understandTask({
        session: makeRecordingSession("分析 secret"),
        modelConfig: createDefaultModelConfig({
          provider: "openai",
          allowVideoUpload: false,
          allowContextUpload: false
        }),
        provider: makeProvider(makeTaskModel()),
        traceEvents: localTrace,
        contextEvents: [],
        keyframePaths: preprocess.keyframes.map((keyframe) => keyframe.path),
        ocrText: preprocess.ocr.items.map((item) => item.text)
      })
    ).rejects.toMatchObject({
      code: "video-upload-disabled"
    });

    expect(JSON.stringify(localTrace)).toContain("secret.png");
    expect(localTrace.some((event) => event.kind === "ocr")).toBe(true);
    expect(JSON.stringify(localTrace)).toContain("OCR fixture from secret frame");
  });

  it("throws a structured input error when no source video exists", async () => {
    const session = createEmptySession({
      id: "session-003",
      createdAt: fixedNow,
      goalDescription: "分析演示"
    });

    await expect(
      understandTask({
        session,
        modelConfig: createDefaultModelConfig({ provider: "openai", allowVideoUpload: true }),
        provider: makeProvider(makeTaskModel()),
        traceEvents: [],
        contextEvents: [],
        keyframePaths: [],
        ocrText: []
      })
    ).rejects.toBeInstanceOf(PipelineError);
  });
});
