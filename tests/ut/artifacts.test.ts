import { describe, expect, it } from "vitest";

import {
  ARTIFACT_FILENAMES,
  CAPABILITY_KINDS,
  COLLECTOR_KEYS,
  createDefaultCollectors,
  createEmptySession,
  createSessionArtifacts,
  createSkillPackage,
  createTaskModel,
  type VideoSource
} from "../../apps/desktop-ui/src/core/artifacts";

describe("artifact domain models", () => {
  const fixedNow = "2026-05-30T00:00:00.000Z";

  it("creates an idle recording session with empty staged artifacts", () => {
    const session = createEmptySession({
      id: "session-001",
      createdAt: fixedNow,
      target: { kind: "display", displayId: "display-1", title: "Main Display" },
      goalDescription: "Generate a skill from a demo"
    });

    expect(session.status).toBe("idle");
    expect(session.createdAt).toBe(fixedNow);
    expect(session.goalDescription).toBe("Generate a skill from a demo");
    expect(session.videoSource).toBeNull();
    expect(session.collectors).toEqual(createDefaultCollectors());
    expect(session.artifacts.sessionPath).toBe("sessions/session-001/session.json");
    expect(session.artifacts.videoPath).toBeNull();
    expect(session.artifacts.skillPackagePath).toBeNull();
  });

  it("creates default collector states for every collector key", () => {
    const collectors = createDefaultCollectors();

    expect(Object.keys(collectors).sort()).toEqual([...COLLECTOR_KEYS].sort());
    expect(collectors.screen).toEqual({ enabled: true, authorized: false });
    expect(collectors["window-title"]).toEqual({
      enabled: false,
      authorized: false
    });
    expect(collectors["browser-url"]).toEqual({
      enabled: false,
      authorized: false
    });
    expect(collectors["file-event"]).toEqual({
      enabled: false,
      authorized: false
    });
    expect(collectors.clipboard).toEqual({ enabled: false, authorized: false });
    expect(collectors.terminal).toEqual({ enabled: false, authorized: false });
    expect(collectors.accessibility).toEqual({
      enabled: false,
      authorized: false
    });

    const terminalOnly = createDefaultCollectors({
      terminal: { enabled: true, authorized: true }
    });
    expect(terminalOnly.terminal.enabled).toBe(true);
    expect(terminalOnly.terminal.authorized).toBe(true);
  });

  it("supports recording and upload video sources with import metadata", () => {
    const recording: VideoSource = {
      kind: "recording",
      recordingPath: "sessions/session-001/source-video.mov"
    };
    const upload: VideoSource = {
      kind: "upload",
      originalPath: "/Users/henry/Desktop/demo.mov",
      importedPath: "sessions/session-002/source-video.mov",
      importedAt: fixedNow
    };

    expect(recording.kind).toBe("recording");
    expect(upload).toMatchObject({
      kind: "upload",
      originalPath: "/Users/henry/Desktop/demo.mov",
      importedPath: "sessions/session-002/source-video.mov",
      importedAt: fixedNow
    });
  });

  it("creates the expected session artifact path contract", () => {
    const artifacts = createSessionArtifacts("session-003", {
      includePendingPaths: true
    });

    expect(ARTIFACT_FILENAMES).toEqual({
      session: "session.json",
      video: "source-video.mov",
      contextEvents: "context-events.jsonl",
      keyframes: "keyframes/",
      ocr: "ocr.json",
      trace: "trace.json",
      videoAnalysisReport: "video-analysis-report.json",
      taskModel: "task-model.json",
      capabilityPlan: "capability-plan.json",
      generationReport: "generation-report.json",
      skillPackage: "skill-package/",
      verification: "verification.json"
    });
    expect(artifacts).toEqual({
      rootPath: "sessions/session-003",
      sessionPath: "sessions/session-003/session.json",
      videoPath: "sessions/session-003/source-video.mov",
      contextEventsPath: "sessions/session-003/context-events.jsonl",
      keyframesPath: "sessions/session-003/keyframes/",
      ocrPath: "sessions/session-003/ocr.json",
      tracePath: "sessions/session-003/trace.json",
      taskModelPath: "sessions/session-003/task-model.json",
      capabilityPlanPath: "sessions/session-003/capability-plan.json",
      generationReportPath: "sessions/session-003/generation-report.json",
      skillPackagePath: "sessions/session-003/skill-package/",
      verificationPath: "sessions/session-003/verification.json"
    });
  });

  it("rejects unsafe paths inside skill packages", () => {
    const unsafePaths = [
      "/tmp/secret.txt",
      "C:\\Users\\henry\\secret.txt",
      "../SKILL.md",
      "references/../../secret.txt",
      "..\\secret.txt",
      "references//secret.txt",
      " "
    ];

    for (const unsafePath of unsafePaths) {
      expect(() =>
        createSkillPackage({
          id: "skill-001",
          name: "desktop-demo-skill",
          createdAt: fixedNow,
          files: [
            { path: "SKILL.md", content: "# Demo\n" },
            { path: unsafePath, content: "not allowed" }
          ]
        })
      ).toThrow(/safe relative paths/i);
    }
  });

  it("rejects unsafe session ids for artifact paths", () => {
    for (const unsafeSessionId of ["../session", "session/001", "session 001", ""]) {
      expect(() => createSessionArtifacts(unsafeSessionId)).toThrow(/session id/i);
    }
  });

  it("keeps artifact paths inside a safe relative base path", () => {
    expect(
      createSessionArtifacts("session-004", {
        basePath: "custom-sessions"
      }).sessionPath
    ).toBe("custom-sessions/session-004/session.json");

    for (const unsafeBasePath of ["/tmp/sessions", "../sessions", "sessions/../other", "sessions//nested"]) {
      expect(() =>
        createSessionArtifacts("session-004", {
          basePath: unsafeBasePath
        })
      ).toThrow(/base path/i);
    }
  });

  it("copies mutable inputs when creating task models and skill packages", () => {
    const inputs = ["first"];
    const files = [{ path: "SKILL.md", content: "# Demo\n" }];
    const metadata = { source: "test" };

    const task = createTaskModel({
      id: "task-copy",
      goal: "Avoid shared mutable state",
      confidence: 0.5,
      inputs
    });
    const skillPackage = createSkillPackage({
      id: "skill-copy",
      name: "copy-demo",
      createdAt: fixedNow,
      files,
      metadata
    });

    inputs.push("mutated");
    files[0].content = "mutated";
    metadata.source = "mutated";

    expect(task.inputs).toEqual(["first"]);
    expect(skillPackage.files[0].content).toBe("# Demo\n");
    expect(skillPackage.metadata).toEqual({ source: "test" });
  });

  it("accepts confidence boundaries and rejects out-of-range confidence", () => {
    expect(
      createTaskModel({
        id: "task-low",
        goal: "Summarize a recording",
        confidence: 0
      }).confidence
    ).toBe(0);
    expect(
      createTaskModel({
        id: "task-high",
        goal: "Summarize a recording",
        confidence: 1
      }).confidence
    ).toBe(1);
    expect(() =>
      createTaskModel({
        id: "task-invalid",
        goal: "Summarize a recording",
        confidence: 1.1
      })
    ).toThrow(/confidence/i);
  });

  it("models all capability candidate kinds", () => {
    expect(CAPABILITY_KINDS).toEqual([
      "reuse",
      "install",
      "generate",
      "authorize",
      "reject"
    ]);
  });
});
