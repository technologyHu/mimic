import { describe, expect, it } from "vitest";

import {
  createHistorySessionSummaries,
  createHistorySessionSummary,
  createLoadedHistorySession
} from "../../apps/desktop-ui/src/core/historyStore";

describe("history store", () => {
  const rawSession = {
    id: "session-2026-06-01-a",
    status: "ready",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:05:00.000Z",
    startedAt: "2026-06-01T00:01:00.000Z",
    endedAt: "2026-06-01T00:04:00.000Z",
    target: null,
    videoSource: {
      kind: "upload",
      originalPath: "demo.mov",
      importedPath: "/managed/sessions/session-2026-06-01-a/source-video.mov",
      importedAt: "2026-06-01T00:01:00.000Z"
    },
    goalDescription: "整理浏览器研究资料",
    modelConfigId: "default-model",
    collectors: {
      screen: { enabled: true, authorized: true }
    },
    artifacts: {
      rootPath: "/managed/sessions/session-2026-06-01-a",
      sessionPath: "/managed/sessions/session-2026-06-01-a/session.json",
      videoPath: "/managed/sessions/session-2026-06-01-a/source-video.mov",
      contextEventsPath: null,
      tracePath: "/managed/sessions/session-2026-06-01-a/trace.json",
      taskModelPath: "/managed/sessions/session-2026-06-01-a/task-model.json",
      capabilityPlanPath: "/managed/sessions/session-2026-06-01-a/capability-plan.json",
      generationReportPath: "/managed/sessions/session-2026-06-01-a/generated/generation-report.json",
      skillPackagePath: "/managed/sessions/session-2026-06-01-a/generated/browser-research-skill",
      verificationPath: "/managed/sessions/session-2026-06-01-a/verification.json"
    },
    errorMessage: null
  };

  it("converts backend session entries into safe history summaries", () => {
    const summary = createHistorySessionSummary({
      session: rawSession,
      artifacts: {
        trace: true,
        taskModel: true,
        capabilityPlan: true,
        generationReport: true,
        skillPackage: {
          exists: true,
          name: "browser-research-skill",
          path: "/managed/sessions/session-2026-06-01-a/generated/browser-research-skill"
        },
        verification: true
      }
    });

    expect(summary.session.id).toBe("session-2026-06-01-a");
    expect(summary.session.goalDescription).toBe("整理浏览器研究资料");
    expect(summary.session.collectors.terminal).toEqual({
      enabled: false,
      authorized: false
    });
    expect(summary.artifacts.skillPackage).toMatchObject({
      exists: true,
      name: "browser-research-skill"
    });
    expect(summary.primaryArtifactLabels).toEqual([
      "时间线",
      "任务模型",
      "能力计划",
      "技能包",
      "验证报告"
    ]);
  });

  it("filters invalid backend entries and sorts by updated time descending", () => {
    const older = {
      ...rawSession,
      id: "session-older",
      updatedAt: "2026-06-01T00:04:00.000Z"
    };
    const newer = {
      ...rawSession,
      id: "session-newer",
      updatedAt: "2026-06-01T00:08:00.000Z"
    };

    const summaries = createHistorySessionSummaries([
      { session: older },
      { session: { ...rawSession, id: "" } },
      { session: newer },
      { session: { status: "ready" } },
      null
    ]);

    expect(summaries.map((entry) => entry.session.id)).toEqual([
      "session-newer",
      "session-older"
    ]);
  });

  it("converts a loaded history session with artifacts for preview and retry actions", () => {
    const loaded = createLoadedHistorySession({
      session: rawSession,
      traceEvents: [
        {
          id: "trace-1",
          timestampMs: 1000,
          kind: "context",
          summary: "打开资料页",
          evidence: [],
          sensitivity: "normal"
        }
      ],
      taskModel: {
        id: "task-1",
        goal: "整理浏览器研究资料",
        inputs: ["浏览器页面"],
        outputs: ["摘要"],
        preconditions: [],
        keyActions: ["打开资料页"],
        ignoredActions: [],
        risks: [],
        evidence: ["trace-1"],
        confidence: 0.8
      },
      capabilityPlan: {
        id: "plan-1",
        taskModelId: "task-1",
        taskGoal: "整理浏览器研究资料",
        createdAt: "2026-06-01T00:02:00.000Z",
        candidates: [],
        selectedCandidateId: null,
        summary: "生成技能"
      },
      skillPackage: {
        id: "skill-session-2026-06-01-a",
        name: "browser-research-skill",
        createdAt: "2026-06-01T00:03:00.000Z",
        rootDir: "/managed/sessions/session-2026-06-01-a/generated/browser-research-skill",
        files: [
          {
            path: "SKILL.md",
            content: "---\nname: browser-research-skill\ndescription: Demo\n---\n"
          }
        ],
        metadata: {}
      },
      generationReport: {
        id: "generation-session-2026-06-01-a",
        skillPackageId: "skill-session-2026-06-01-a",
        status: "succeeded",
        createdAt: "2026-06-01T00:03:00.000Z",
        inputSummary: ["Task model: 整理浏览器研究资料"],
        failureStage: null,
        files: ["SKILL.md"],
        checks: [],
        errorMessage: null,
        suggestions: []
      },
      verification: null
    });

    expect(loaded.traceEvents).toHaveLength(1);
    expect(loaded.taskModel?.goal).toBe("整理浏览器研究资料");
    expect(loaded.skillPackage?.rootDir).toContain("browser-research-skill");
    expect(loaded.generationReport?.status).toBe("succeeded");
  });

  it("keeps partially loaded history sessions usable when optional artifacts are missing", () => {
    const loaded = createLoadedHistorySession({
      session: rawSession,
      traceEvents: null,
      taskModel: null,
      capabilityPlan: {
        id: "plan-1",
        taskModelId: "task-1",
        taskGoal: "整理浏览器研究资料",
        createdAt: "2026-06-01T00:02:00.000Z",
        candidates: [],
        selectedCandidateId: null,
        summary: "生成技能"
      },
      skillPackage: null,
      generationReport: null,
      verification: null
    });

    expect(loaded.session.id).toBe("session-2026-06-01-a");
    expect(loaded.traceEvents).toEqual([]);
    expect(loaded.taskModel).toBeNull();
    expect(loaded.capabilityPlan?.taskGoal).toBe("整理浏览器研究资料");
    expect(loaded.skillPackage).toBeNull();
    expect(loaded.generationReport).toBeNull();
    expect(loaded.verification).toBeNull();
  });
});
