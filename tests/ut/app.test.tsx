import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../apps/desktop-ui/src/App";
import { SkillResultPanel } from "../../apps/desktop-ui/src/components/SkillResultPanel";
import { describePendingAction } from "../../apps/desktop-ui/src/core/actionConfirmations";
import type { PendingAction } from "../../apps/desktop-ui/src/core/artifacts";
import { localTaskUnderstandingProvider } from "../../apps/desktop-ui/src/core/localTaskUnderstandingProvider";

function createDeferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function mockGeneratedSkill(options: { failed?: boolean; missingVerificationEntry?: boolean } = {}) {
  const files = [
    {
      path: "SKILL.md",
      bytes: 120,
      contentPreview: [
        "---",
        "name: demo-generated-skill",
        "description: Demo generated skill.",
        "---",
        "# demo-generated-skill"
      ].join("\n")
    },
    {
      path: "references/task-model.json",
      bytes: 20,
      contentPreview: "{}"
    },
    {
      path: "references/capability-plan.json",
      bytes: 20,
      contentPreview: "{}"
    },
    ...(options.missingVerificationEntry
      ? []
      : [
          {
            path: "scripts/run.py",
            bytes: 20,
            contentPreview: "print('dry run')\n"
          }
        ])
  ];

  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === "list_sessions_page") {
      return Promise.resolve([]);
    }
    if (command === "list_sessions") {
      return Promise.resolve([]);
    }
    if (command === "generate_skill") {
      return Promise.resolve({
        skillPackageDir: "/tmp/mimic/local-recording-session/skill-package/demo-generated-skill",
        reportPath: "/tmp/mimic/local-recording-session/generation-report.json",
        files,
        report: {
          status: options.failed ? "failed" : "succeeded",
          files,
          checks: [
            {
              name: "skill_frontmatter",
              status: options.failed ? "failed" : "passed",
              message: options.failed ? "failed" : "ok"
            }
          ],
          inputSummary: ["Task model: 未命名任务"],
          suggestions: ["验证通过后再选择安装目标。"],
          failureStage: options.failed ? "generation" : null,
          errorMessage: options.failed ? "生成失败" : null,
          agentRequest: {
            agent: "anthropic",
            requiredSkill: "skill-creator",
            runtimeNote: "Python Agent 编排层请求 Anthropic skill-creator。",
            summary: ["使用 Anthropic skill-creator 技能创建/更新技能。"]
          }
        }
      });
    }
    if (command === "plan_capabilities") {
      const input = (args as {
        input?: { sessionId?: string; taskModel?: { id?: string; goal?: string } };
      })?.input;
      const goal = input?.taskModel?.goal ?? "未命名任务";
      return Promise.resolve({
        capabilityPlan: {
          id: `plan-${input?.sessionId ?? "session"}`,
          taskModelId: input?.taskModel?.id ?? "task-local-recording-session",
          taskGoal: goal,
          createdAt: "2026-06-01T00:03:00.000Z",
          candidates: [
            {
              id: "candidate-python-core",
              kind: "reuse",
              title: "Python core capability",
              source: "python-core",
              trustLevel: "high",
              permissionNeeds: [],
              risks: [],
              verification: ["capability-plan.json"],
              selected: true,
              authorizationState: "not_required"
            }
          ],
          selectedCandidateId: "candidate-python-core",
          summary: `Python core 已生成能力计划：${goal}`
        },
        reportPath: `/tmp/mimic/${input?.sessionId ?? "session"}/capability-plan-report.json`,
        report: {
          status: "succeeded",
          agentMode: "deepagent",
          fallbackUsed: false
        }
      });
    }
    if (command === "install_skill") {
      return Promise.resolve("/Users/demo/.codex/skills/demo-generated-skill");
    }
    if (command === "open_skill_directory") {
      return Promise.resolve(undefined);
    }
    if (command === "export_skill_package") {
      return Promise.resolve("/tmp/mimic/exports/local-recording-session-demo-generated-skill.tar.gz");
    }
    if (command === "open_export_archive_directory") {
      return Promise.resolve(undefined);
    }
    if (command === "delete_session") {
      return Promise.resolve(undefined);
    }
    if (command === "save_verification_result") {
      return Promise.resolve("/tmp/mimic/local-recording-session/verification.json");
    }
    if (command === "verify_skill") {
      const mode = ((args as { input?: { mode?: "basic" | "sandbox" } })?.input?.mode ?? "basic");
      return Promise.resolve(
        verificationResultFixture({
          mode,
          status: options.missingVerificationEntry ? "failed" : "passed",
          executionStatus: options.missingVerificationEntry ? "not_run" : "passed",
          message: options.missingVerificationEntry
            ? "结构验证失败：未进入沙盒命令执行阶段。"
            : mode === "basic"
              ? "基础验证通过：结构和验证入口存在，未执行沙箱脚本。"
              : "沙盒验证通过：允许的 dry-run 命令执行成功。",
          errorMessage: options.missingVerificationEntry
            ? "缺少 scripts/ 或 tests/ 中的最小验证入口"
            : null
        })
      );
    }
    return mockNativeVideoInvoke(command, args);
  });
}

function mockPythonCapabilityPlanWithDemoInstall(args?: unknown) {
  const input = (args as {
    input?: { sessionId?: string; taskModel?: { id?: string; goal?: string } };
  })?.input;
  const sessionId = input?.sessionId ?? "local-recording-session";
  const goal = input?.taskModel?.goal ?? "未命名任务";
  return Promise.resolve({
    capabilityPlan: {
      id: `plan-${sessionId}`,
      taskModelId: input?.taskModel?.id ?? "task-local-recording-session",
      taskGoal: goal,
      createdAt: "2026-06-01T00:03:00.000Z",
      candidates: [
        {
          id: "candidate-demo-tool",
          kind: "install",
          title: "建议安装外部能力：demo-tool",
          source: "npm:demo-tool",
          version: "1.2.3",
          trustLevel: "medium",
          permissionNeeds: ["网络下载", "安装前二次确认"],
          risks: ["会安装 npm 全局可执行文件。"],
          verification: "npm registry integrity metadata",
          selected: false,
          authorizationState: "required"
        },
        {
          id: "candidate-generate-adapter",
          kind: "generate",
          title: "生成轻量适配代码",
          source: "task-model",
          trustLevel: "medium",
          version: "generated-adapter-v1",
          permissionNeeds: [],
          risks: ["需要审查生成代码，确认只执行任务所需操作。"],
          verification: "审查生成代码后运行验证检查。",
          selected: true,
          authorizationState: "not_required"
        }
      ],
      selectedCandidateId: "candidate-generate-adapter",
      summary: "Python core 已生成能力计划：安装建议来自已授权的能力计划输入。"
    },
    reportPath: `/tmp/mimic/${sessionId}/capability-plan-report.json`,
    report: {
      status: "succeeded",
      agentMode: "deepagent",
      fallbackUsed: false
    }
  });
}

function verificationResultFixture({
  mode = "sandbox",
  status = "passed",
  executionStatus = "passed",
  message = "沙盒验证通过：允许的 dry-run 命令执行成功。",
  errorMessage = null
}: {
  mode?: "basic" | "sandbox";
  status?: "passed" | "failed";
  executionStatus?: "passed" | "failed" | "not_run";
  message?: string;
  errorMessage?: string | null;
} = {}) {
  return {
    id: "verification-1",
    mode,
    status,
    command: "后端结构验证 + 隔离工作区 dry-run/fixture 验证",
    testInput: [
      "SKILL.md frontmatter",
      "references/task-model.json",
      "references/capability-plan.json",
      "允许的 scripts/verify.*、scripts/run.* --dry-run 或 fixture"
    ],
    executionResult: {
      status: executionStatus,
      summary:
        executionStatus === "passed"
          ? "python3 scripts/run.py --dry-run 执行成功。"
          : "结构验证未通过，因此没有执行外部命令。",
      logs: ["执行命令：python3 scripts/run.py --dry-run"],
      command: executionStatus === "passed" ? "python3 scripts/run.py --dry-run" : null,
      exitCode: executionStatus === "passed" ? 0 : null,
      stdout: executionStatus === "passed" ? "dry run\n" : "",
      stderr: "",
      timedOut: false
    },
    checkedOutputs: [
      "SKILL.md",
      "SKILL.md frontmatter:name",
      "SKILL.md frontmatter:description",
      "references/task-model.json",
      "references/capability-plan.json",
      "scripts/run.py"
    ],
    reportArtifacts: {
      jsonPath: "/tmp/mimic/local-recording-session/verification.json",
      markdownPath: "/tmp/mimic/local-recording-session/verification-report.md"
    },
    message,
    errorMessage,
    suggestions:
      status === "passed"
        ? ["可继续安装。"]
        : ["添加 scripts/verify.py、scripts/run.py 或 tests/fixture.json 作为沙盒验证入口。"],
    createdAt: "2026-06-01T00:05:00.000Z"
  };
}

function mockHistoryInvoke() {
  const sessionA = historySession({
    id: "history-session-a",
    goalDescription: "整理浏览器研究资料",
    skillName: "browser-research-skill"
  });
  const sessionB = historySession({
    id: "history-session-b",
    goalDescription: "生成会议纪要",
    skillName: "meeting-notes-skill"
  });
  const sessionC = historySession({
    id: "history-session-c",
    goalDescription: "缺失技能包但可重新生成",
    skillName: null
  });

  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === "list_sessions_page") {
      return Promise.resolve([
        historyListEntry(sessionA, "browser-research-skill"),
        historyListEntry(sessionB, "meeting-notes-skill"),
        historyListEntry(sessionC, null)
      ]);
    }
    if (command === "list_sessions") {
      return Promise.resolve([
        {
          session: sessionA,
          artifacts: {
            trace: true,
            taskModel: true,
            capabilityPlan: true,
            generationReport: true,
            skillPackage: {
              exists: true,
              name: "browser-research-skill",
              path: sessionA.artifacts.skillPackagePath
            },
            verification: true
          }
        },
        {
          session: sessionB,
          artifacts: {
            trace: true,
            taskModel: true,
            capabilityPlan: true,
            generationReport: true,
            skillPackage: {
              exists: true,
              name: "meeting-notes-skill",
              path: sessionB.artifacts.skillPackagePath
            },
            verification: false
          }
        },
        {
          session: sessionC,
          artifacts: {
            trace: true,
            taskModel: true,
            capabilityPlan: true,
            generationReport: false,
            skillPackage: {
              exists: false,
              name: null,
              path: null
            },
            verification: false
          }
        }
      ]);
    }
    if (command === "load_session_artifacts") {
      const sessionId = (args as { sessionId: string }).sessionId;
      const session =
        sessionId === "history-session-c"
          ? sessionC
          : sessionId === "history-session-b"
            ? sessionB
            : sessionA;
      const skillName =
        session.id === "history-session-c"
          ? null
          : session.id === "history-session-b"
            ? "meeting-notes-skill"
            : "browser-research-skill";
      return Promise.resolve({
        session,
        traceEvents: [
          {
            id: `trace-${session.id}`,
            timestampMs: 1000,
            kind: "context",
            summary: `历史时间线 ${session.goalDescription}`,
            evidence: [],
            sensitivity: "normal"
          }
        ],
        taskModel: {
          id: `task-${session.id}`,
          goal: session.goalDescription,
          inputs: ["历史视频"],
          outputs: ["技能包"],
          preconditions: [],
          keyActions: ["打开资料"],
          ignoredActions: [],
          risks: [],
          evidence: [`trace-${session.id}`],
          confidence: 0.8
        },
        capabilityPlan: {
          id: `plan-${session.id}`,
          taskModelId: `task-${session.id}`,
          taskGoal: session.goalDescription,
          createdAt: "2026-06-01T00:03:00.000Z",
          candidates: [],
          selectedCandidateId: null,
          summary: "生成技能"
        },
        skillPackage: skillName
          ? {
              id: `skill-${session.id}`,
              name: skillName,
              createdAt: "2026-06-01T00:04:00.000Z",
              rootDir: session.artifacts.skillPackagePath,
              files: [
                {
                  path: "SKILL.md",
                  content: `---\nname: ${skillName}\ndescription: Demo\n---\n`
                },
                {
                  path: "references/task-model.json",
                  content: "{}"
                },
                {
                  path: "references/capability-plan.json",
                  content: "{}"
                },
                {
                  path: "scripts/run.py",
                  content: "print('dry run')\n"
                }
              ],
              metadata: {}
            }
          : null,
        generationReport: skillName
          ? {
              id: `generation-${session.id}`,
              skillPackageId: `skill-${session.id}`,
              status: "succeeded",
              createdAt: "2026-06-01T00:04:00.000Z",
              inputSummary: [`Task model: ${session.goalDescription}`],
              failureStage: null,
              files: ["SKILL.md"],
              checks: [],
              errorMessage: null,
              suggestions: []
            }
          : null,
        verification: null
      });
    }
    if (command === "generate_skill") {
      const input = (args as { input: { sessionId: string; taskModel: { goal: string } } }).input;
      return Promise.resolve({
        skillPackageDir: `/managed/sessions/${input.sessionId}/generated/regenerated-skill`,
        reportPath: `/managed/sessions/${input.sessionId}/generated/generation-report.json`,
        files: [
          {
            path: "SKILL.md",
            contentPreview: "---\nname: regenerated-skill\ndescription: Demo\n---\n"
          },
          { path: "references/task-model.json", contentPreview: "{}" },
          { path: "references/capability-plan.json", contentPreview: "{}" },
          { path: "scripts/run.py", contentPreview: "print('dry run')\n" }
        ],
        report: {
          status: "succeeded",
          files: [
            {
              path: "SKILL.md",
              contentPreview: "---\nname: regenerated-skill\ndescription: Demo\n---\n"
            },
            { path: "references/task-model.json", contentPreview: "{}" },
            { path: "references/capability-plan.json", contentPreview: "{}" },
            { path: "scripts/run.py", contentPreview: "print('dry run')\n" }
          ],
          inputSummary: [`Task model: ${input.taskModel.goal}`],
          checks: [],
          suggestions: ["验证通过后再选择安装目标。"]
        }
      });
    }
    if (command === "delete_session") {
      return Promise.resolve(undefined);
    }
    if (command === "save_verification_result") {
      return Promise.resolve("/managed/sessions/history-session-b/verification.json");
    }
    if (command === "verify_skill") {
      const mode = ((args as { input?: { mode?: "basic" | "sandbox" } })?.input?.mode ?? "basic");
      return Promise.resolve(
        verificationResultFixture({
          mode,
          status: "passed",
          executionStatus: "passed",
          message:
            mode === "basic"
              ? "基础验证通过：结构和验证入口存在，未执行沙箱脚本。"
              : "沙盒验证通过：允许的 dry-run 命令执行成功。"
        })
      );
    }
    return mockNativeVideoInvoke(command, args);
  });
}

function mockNativeVideoInvoke(command: string, args?: unknown) {
  if (command === "check_permissions") {
    return Promise.resolve({
      permissions: [
        {
          name: "screenCapture",
          granted: true,
          status: "granted",
          reason: "Screen Recording 已授权"
        }
      ]
    });
  }
  if (command === "check_screen_recording_permission") {
    return Promise.resolve({
      name: "screenCapture",
      granted: true,
      status: "granted",
      reason: "Screen Recording 已授权"
    });
  }
  if (command === "request_screen_recording_permission") {
    return Promise.resolve({
      name: "screenCapture",
      granted: true,
      status: "granted",
      reason: "Screen Recording 已授权"
    });
  }
  if (command === "list_sessions") {
    return Promise.resolve([]);
  }
  if (command === "load_model_config_file") {
    return Promise.resolve(null);
  }
  if (command === "register_model_secret") {
    return Promise.resolve(null);
  }
  if (command === "read_model_media_artifact") {
    return Promise.resolve({
      dataUrl: "data:image/png;base64,dGVzdC1mcmFtZQ==",
      mimeType: "image/png"
    });
  }
  if (command === "read_model_video_artifact") {
    return Promise.resolve({
      dataUrl: "data:video/mp4;base64,dGVzdC12aWRlbw==",
      mimeType: "video/mp4"
    });
  }
  if (command === "list_capture_targets") {
    return Promise.resolve([
      {
        kind: "display",
        displayId: "1",
        title: "主显示器（窗口枚举暂不可用，已降级为整屏录制）"
      },
      {
        kind: "display",
        displayId: "2",
        title: "显示器 2"
      }
    ]);
  }
  if (command === "start_recording_session") {
    const input = (args as { input: { sessionId: string } }).input;
    return Promise.resolve({
      sessionId: input.sessionId,
      status: "recording",
      videoPath: `/managed/sessions/${input.sessionId}/source-video.mov`
    });
  }
  if (command === "save_recording_video") {
    const input = (args as {
      input: { sessionId: string; recordingPath: string; fileName: string };
    }).input;
    const extension = input.recordingPath.split(".").pop() ?? "mov";
    const fileName = input.fileName.endsWith(`.${extension}`)
      ? input.fileName
      : `${input.fileName}.${extension}`;
    return Promise.resolve({
      sessionId: input.sessionId,
      displayName: fileName,
      videoPath: `/managed/sessions/${input.sessionId}/${fileName}`
    });
  }
  if (command === "snapshot_context_collectors") {
    return Promise.resolve({
      sessionId: "local-recording-session",
      contextEventsPath: "/managed/sessions/local-recording-session/context-events.jsonl",
      events: [],
      startedCollectors: [],
      skippedCollectors: []
    });
  }
  if (command === "preprocess_video") {
    const input = (args as {
      input: {
        sessionId: string;
        videoPath: string;
        videoSourceKind: "recording" | "upload";
        goalDescription: string;
        contextEvents?: {
          id: string;
          timestampMs: number;
          source: string;
          summary: string;
          sensitivity: string;
        }[];
      };
    }).input;
    const videoSummary =
      input.videoSourceKind === "upload"
        ? "上传视频已导入，准备构建任务时间线。"
        : "录制视频已保存，准备构建任务时间线。";
    const sourceLabel = input.videoSourceKind === "upload" ? "上传视频路径" : "录制视频路径";
    const goal = input.goalDescription.trim() || "未命名任务";
    return Promise.resolve({
      sessionId: input.sessionId,
      keyframesDir: `/managed/sessions/${input.sessionId}/keyframes`,
      keyframes: [],
      ocrPath: `/managed/sessions/${input.sessionId}/ocr.json`,
      ocr: {
        status: "degraded",
        adapter: "none",
        items: [],
        reason: "OCR adapter unavailable in test"
      },
      tracePath: `/managed/sessions/${input.sessionId}/trace.json`,
      traceEvents: [
        {
          id: "trace-1",
          timestampMs: 0,
          kind: "video-frame",
          summary: videoSummary,
          evidence: [
            {
              source: "video",
              framePath: input.videoPath,
              summary: `${sourceLabel} ${input.videoPath}`
            }
          ],
          sensitivity: "normal"
        },
        {
          id: "trace-2",
          timestampMs: 1,
          kind: "user-note",
          summary: `用户目标描述：${goal}`,
          evidence: [
            {
              source: "accessibility",
              summary: "目标描述文本"
            }
          ],
          sensitivity: "normal"
        }
      ].concat(
        (input.contextEvents ?? []).map((event, index) => ({
          id: `trace-context-${index + 1}`,
          timestampMs: event.timestampMs,
          kind: event.source === "browser-url" ? "url" : "context",
          summary: event.summary,
          evidence: [
            {
              source: event.source,
              eventId: event.id,
              summary: event.summary
            }
          ],
          sensitivity: event.sensitivity
        }))
      ),
      degradations: ["OCR adapter unavailable in test"]
    });
  }
  if (command === "analyze_video") {
    const input = (args as {
      input: {
        sessionId: string;
        goalDescription: string;
        videoSourceKind: "recording" | "upload";
        contextEvents?: {
          id: string;
          timestampMs: number;
          source: string;
          summary: string;
          sensitivity: string;
        }[];
      };
    }).input;
    const goal = input.goalDescription.trim() || "未命名任务";
    const videoSummary =
      input.videoSourceKind === "upload"
        ? "上传视频已由 Python core 分析。"
        : "录制视频已由 Python core 分析。";
    return Promise.resolve({
      sessionId: input.sessionId,
      reportPath: `/managed/sessions/${input.sessionId}/video-analysis-report.json`,
      report: {
        status: "succeeded",
        artifacts: {
          tracePath: `/managed/sessions/${input.sessionId}/trace.json`,
          taskModelPath: `/managed/sessions/${input.sessionId}/task-model.json`,
          videoAnalysisReportPath: `/managed/sessions/${input.sessionId}/video-analysis-report.json`
        }
      },
      traceEvents: [
        {
          id: "trace-1",
          timestampMs: 0,
          kind: "video-frame",
          summary: videoSummary,
          evidence: [
            {
              source: "video",
              summary: "Python core analyze-video report"
            }
          ],
          sensitivity: "normal"
        }
      ].concat(
        (input.contextEvents ?? []).map((event, index) => ({
          id: `trace-context-${index + 1}`,
          timestampMs: event.timestampMs,
          kind: event.source === "browser-url" ? "url" : "context",
          summary: event.summary,
          evidence: [
            {
              source: event.source,
              eventId: event.id,
              summary: event.summary
            }
          ],
          sensitivity: event.sensitivity
        }))
      ),
      task: {
        id: `task-${input.sessionId}`,
        goal,
        inputs: ["录屏或上传视频"],
        outputs: ["可复用 workflow"],
        preconditions: ["已授权模型分析"],
        keyActions: ["识别关键动作"],
        workflow: ["打开目标工具", "执行核心操作", "确认输出结果"],
        ignoredActions: [],
        evidence: ["trace-1"],
        confidence: goal === "未命名任务" ? 0.52 : 0.82
      }
    });
  }
  if (command === "stop_recording_session") {
    const sessionId = (args as { sessionId: string }).sessionId;
    return Promise.resolve({
      sessionId,
      status: "stopped",
      videoPath: `/managed/sessions/${sessionId}/source-video.mov`
    });
  }
  if (command === "select_video_file") {
    return Promise.resolve("/Users/demo/Videos/selected-demo.mov");
  }
  if (command === "import_video") {
    const { sessionId, sourcePath } = args as {
      sessionId: string;
      sourcePath: string;
    };
    const extension = sourcePath.split(".").pop() ?? "mov";
    return Promise.resolve(`/managed/sessions/${sessionId}/source-video.${extension}`);
  }
  return Promise.reject(new Error("Tauri invoke is unavailable in tests"));
}

function historySession({
  id,
  goalDescription,
  skillName
}: {
  id: string;
  goalDescription: string;
  skillName: string | null;
}) {
  return {
    id,
    status: "ready",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:05:00.000Z",
    startedAt: "2026-06-01T00:01:00.000Z",
    endedAt: "2026-06-01T00:04:00.000Z",
    target: null,
    videoSource: null,
    goalDescription,
    modelConfigId: "default-model",
    collectors: {
      screen: { enabled: true, authorized: true }
    },
    artifacts: {
      rootPath: `/managed/sessions/${id}`,
      sessionPath: `/managed/sessions/${id}/session.json`,
      videoPath: `/managed/sessions/${id}/source-video.mov`,
      contextEventsPath: null,
      tracePath: `/managed/sessions/${id}/trace.json`,
      taskModelPath: `/managed/sessions/${id}/task-model.json`,
      capabilityPlanPath: `/managed/sessions/${id}/capability-plan.json`,
      generationReportPath: skillName
        ? `/managed/sessions/${id}/generated/generation-report.json`
        : null,
      skillPackagePath: skillName
        ? `/managed/sessions/${id}/generated/${skillName}`
        : null,
      verificationPath: `/managed/sessions/${id}/verification.json`
    },
    errorMessage: null
  };
}

function historyListEntry(session: ReturnType<typeof historySession>, skillName: string | null) {
  return {
    session,
    artifacts: {
      trace: true,
      taskModel: true,
      capabilityPlan: true,
      generationReport: Boolean(skillName),
      skillPackage: {
        exists: Boolean(skillName),
        name: skillName,
        path: session.artifacts.skillPackagePath
      },
      verification: false
    }
  };
}

function historyLoadedPayload(
  session: ReturnType<typeof historySession>,
  skillName: string | null
) {
  return {
    session,
    traceEvents: [
      {
        id: `trace-${session.id}`,
        timestampMs: 1000,
        kind: "context",
        summary: `历史时间线 ${session.goalDescription}`,
        evidence: [],
        sensitivity: "normal"
      }
    ],
    taskModel: {
      id: `task-${session.id}`,
      goal: session.goalDescription,
      inputs: ["历史视频"],
      outputs: ["技能包"],
      preconditions: [],
      keyActions: ["打开资料"],
      ignoredActions: [],
      risks: [],
      evidence: [`trace-${session.id}`],
      confidence: 0.8
    },
    capabilityPlan: {
      id: `plan-${session.id}`,
      taskModelId: `task-${session.id}`,
      taskGoal: session.goalDescription,
      createdAt: "2026-06-01T00:03:00.000Z",
      candidates: [],
      selectedCandidateId: null,
      summary: "生成技能"
    },
    skillPackage: skillName
      ? {
          id: `skill-${session.id}`,
          name: skillName,
          createdAt: "2026-06-01T00:04:00.000Z",
          rootDir: session.artifacts.skillPackagePath,
          files: [
            {
              path: "SKILL.md",
              content: `---\nname: ${skillName}\ndescription: Demo\n---\n`
            },
            { path: "references/task-model.json", content: "{}" },
            { path: "references/capability-plan.json", content: "{}" },
            { path: "scripts/run.py", content: "print('dry run')\n" }
          ],
          metadata: {}
        }
      : null,
    generationReport: skillName
      ? {
          id: `generation-${session.id}`,
          skillPackageId: `skill-${session.id}`,
          status: "succeeded",
          createdAt: "2026-06-01T00:04:00.000Z",
          inputSummary: [`Task model: ${session.goalDescription}`],
          failureStage: null,
          files: ["SKILL.md"],
          checks: [],
          errorMessage: null,
          suggestions: []
        }
      : null,
    verification: null
  };
}

async function generateSkillFromUpload() {
  const file = new File(["video"], "task12-demo.mov", {
    type: "video/quicktime"
  });
  fireEvent.change(screen.getByLabelText("上传视频"), {
    target: { files: [file] }
  });
  await confirmStartAnalysis();
  expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "生成技能包" }));
  expect(await screen.findByRole("tree", { name: "技能包文件树" })).toBeInTheDocument();
}

async function generateSkillFromUploadWithFallbackConfirmation() {
  const file = new File(["video"], "task12-demo.mov", {
    type: "video/quicktime"
  });
  fireEvent.change(screen.getByLabelText("上传视频"), {
    target: { files: [file] }
  });
  await confirmStartAnalysis();
  expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "生成技能包" }));
  expect(
    await screen.findByRole("heading", { name: "确认使用降级能力计划" })
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));
  expect(await screen.findByRole("tree", { name: "技能包文件树" })).toBeInTheDocument();
}

async function confirmStartAnalysis() {
  const saveDialog = await screen
    .findByRole("dialog", { name: "保存录制视频" }, { timeout: 500 })
    .catch(() => null);
  if (saveDialog) {
    fireEvent.click(within(saveDialog).getByRole("button", { name: "保存视频" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "保存录制视频" })).not.toBeInTheDocument();
    });
  }

  fireEvent.click(screen.getByRole("button", { name: "开始分析" }));
  const picker = await screen.findByRole("dialog", { name: "选择分析视频" });
  fireEvent.click(within(picker).getByRole("button", { name: "确认分析" }));
}

async function renderApp() {
  const result = render(<App />);
  await flushAppAsyncUpdates();
  return result;
}

async function flushAppAsyncUpdates() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("App", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "gemini",
        model: "gemini-2.5-flash",
        apiKey: "gemini-test-key",
        allowVideoUpload: true,
        allowContextUpload: false
      })
    );
    window.localStorage.setItem(
      "mimic.agentModelConfig",
      JSON.stringify({
        provider: "anthropic",
        model: "claude-skill-writer",
        apiKey: "agent-direct-test-token",
        allowVideoUpload: false,
        allowContextUpload: false
      })
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = String(init?.body ?? "");
      const goalMatch = body.match(/\\"goalDescription\\":\\"([^"\\]*)\\"/);
      const goalDescription = goalMatch?.[1] ?? "";
      const goal = goalDescription.trim() || "未命名任务";
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      id: "task-from-gemini",
                      goal,
                      inputs: ["完整演示视频"],
                      outputs: ["任务模型"],
                      preconditions: ["已授权上传视频"],
                      keyActions: ["理解完整视频演示流程"],
                      ignoredActions: [],
                      risks: [],
                      evidence: ["完整视频"],
                      confidence: 0.82
                    })
                  }
                ]
              }
            }
          ]
        }),
        { status: 200 }
      );
    });
    Object.defineProperty(File.prototype, "path", {
      configurable: true,
      get() {
        return `/Users/demo/Videos/${this.name}`;
      }
    });
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "list_sessions_page") {
        return Promise.resolve([]);
      }
      if (command === "list_sessions") {
        return Promise.resolve([]);
      }
      if (command === "load_model_config_file") {
        return Promise.resolve(null);
      }
      if (command === "list_capture_targets") {
        return Promise.resolve([
          {
            kind: "display",
            displayId: "1",
            title: "主显示器（窗口枚举暂不可用，已降级为整屏录制）"
          },
          {
            kind: "display",
            displayId: "2",
            title: "显示器 2"
          }
        ]);
      }
      if (command === "start_recording_session") {
        const input = (args as { input: { sessionId: string } }).input;
        return Promise.resolve({
          sessionId: input.sessionId,
          status: "recording",
          videoPath: `/managed/sessions/${input.sessionId}/source-video.mov`,
          message: "录屏会话已创建。"
        });
      }
      if (command === "stop_recording_session") {
        const sessionId = (args as { sessionId: string }).sessionId;
        return Promise.resolve({
          sessionId,
          status: "stopped",
          videoPath: `/managed/sessions/${sessionId}/source-video.mov`
        });
      }
      if (command === "select_video_file") {
        return Promise.resolve("/Users/demo/Videos/selected-demo.mov");
      }
      if (command === "import_video") {
        const { sessionId, sourcePath } = args as {
          sessionId: string;
          sourcePath: string;
        };
        const extension = sourcePath.split(".").pop() ?? "mov";
        return Promise.resolve(`/managed/sessions/${sessionId}/source-video.${extension}`);
      }
      return mockNativeVideoInvoke(command, args);
    });
  });

  afterEach(async () => {
    await flushAppAsyncUpdates();
  });

  it("渲染录制工作区初始界面", async () => {
    await renderApp();

    expect(screen.getByRole("heading", { name: "录制会话" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始录屏" })).toBeEnabled();
    expect(screen.getByText("上传视频")).toBeInTheDocument();
    expect(screen.getByLabelText("任务目标描述")).toBeInTheDocument();
    expect(screen.getByText("准备录制")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
  });

  it("开始录制后调用原生录屏命令并更新按钮状态", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("start_recording_session", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        target: expect.objectContaining({ kind: "display" })
      })
    });
    expect(screen.getByRole("button", { name: "开始录屏" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "暂停" })).toBeEnabled();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
  });

  it("开始录屏不再用 Screen Recording preflight 结果阻止录制", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_screen_recording_permission") {
        return Promise.resolve({
          name: "screenCapture",
          granted: false,
          status: "denied",
          reason: "Screen Recording 未授权"
        });
      }
      if (command === "request_screen_recording_permission") {
        return Promise.resolve({
          name: "screenCapture",
          granted: false,
          status: "denied",
          reason: "Screen Recording 授权请求已发起"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("check_screen_recording_permission");
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "request_screen_recording_permission"
    );
  });

  it("原生录屏明确未授权时显示可关闭的手动授权提醒", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "start_recording_session") {
        return Promise.resolve({
          sessionId: "local-recording-session",
          status: "failed",
          message: "macOS Screen Recording 未授权，无法开始录屏。"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    const dialog = await screen.findByRole("dialog", { name: "屏幕录制授权提醒" });
    expect(dialog).toHaveTextContent("系统设置 > 隐私与安全性 > 屏幕录制");
    expect(dialog).toHaveTextContent("手动允许 Mimic");
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("request_screen_recording_permission");
    fireEvent.click(within(dialog).getByRole("button", { name: "知道了" }));
    expect(screen.queryByRole("dialog", { name: "屏幕录制授权提醒" })).not.toBeInTheDocument();
  });

  it("原生录屏普通启动失败时不显示手动授权提醒", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "start_recording_session") {
        return Promise.resolve({
          sessionId: "local-recording-session",
          status: "failed",
          message: "录屏进程启动后立即退出，请重试录制。"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "录屏进程启动后立即退出，请重试录制。"
    );
    expect(screen.queryByRole("dialog", { name: "屏幕录制授权提醒" })).not.toBeInTheDocument();
  });

  it("重启后如果 Screen Recording 已授权则直接开始录屏", async () => {
    const { unmount } = await renderApp();
    unmount();
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockImplementation((command, args) => mockNativeVideoInvoke(command, args));

    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("request_screen_recording_permission");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("start_recording_session", {
      input: expect.objectContaining({
        sessionId: "local-recording-session"
      })
    });
  });

  it("Screen Recording 已授权时开始录屏不会再次请求授权", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("request_screen_recording_permission");
  });

  it("通用权限刷新失败时仍会直接尝试开始录制", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.reject(new Error("permissions unavailable"));
      }
      if (command === "check_screen_recording_permission") {
        return Promise.resolve({
          name: "screenCapture",
          granted: true,
          status: "granted",
          reason: "Screen Recording 已授权"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("request_screen_recording_permission");
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("check_screen_recording_permission");
  });

  it("启动录屏命令未返回时显示启动中状态", async () => {
    const start = createDeferred<{
      sessionId: string;
      status: string;
      videoPath: string;
    }>();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "start_recording_session") {
        return start.promise;
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("状态：正在启动录屏")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启动中" })).toBeDisabled();
  });

  it("collector start 未完成前不解除 pending，不能提前 stop", async () => {
    const collectorStart = createDeferred<{
      sessionId: string;
      contextEventsPath: string;
      events: unknown[];
      startedCollectors: string[];
      skippedCollectors: unknown[];
    }>();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "snapshot_context_collectors") {
        const input = (args as { input: { phase: string } }).input;
        if (input.phase === "start") {
          return collectorStart.promise;
        }
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "snapshot_context_collectors",
        expect.objectContaining({
          input: expect.objectContaining({ phase: "start" })
        })
      );
    });
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("stop_recording_session", {
      sessionId: "local-recording-session"
    });
    expect(screen.queryByText("录制中")).not.toBeInTheDocument();

    collectorStart.resolve({
      sessionId: "local-recording-session",
      contextEventsPath:
        "/managed/sessions/local-recording-session/context-events.jsonl",
      events: [],
      startedCollectors: [],
      skippedCollectors: []
    });

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
  });

  it("collector start 失败会停止已启动录屏并标记失败", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "snapshot_context_collectors") {
        return Promise.reject(new Error("file-event watcher start failed"));
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "file-event watcher start failed"
    );
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("stop_recording_session", {
      sessionId: "local-recording-session"
    });
    expect(screen.queryByText("录制中")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
  });

  it("录制开始后只快照启用且授权或允许的上下文采集器并追加事件", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.resolve({
          permissions: [
            {
              name: "browserUrl",
              granted: true,
              status: "granted",
              reason: "Safari/Chrome AppleScript 当前标签采样可用"
            },
            {
              name: "fileEvents",
              granted: false,
              status: "restricted",
              reason: "需要用户选择目录"
            },
            {
              name: "terminal",
              granted: false,
              status: "restricted",
              reason: "终端历史不应被静默读取"
            }
          ]
        });
      }
      if (command === "snapshot_context_collectors") {
        const input = (args as { input: { phase: string; collectors: Record<string, { enabled: boolean; authorized: boolean }> } }).input;
        if (input.phase === "start") {
          expect(input.collectors["browser-url"]).toEqual({
            enabled: true,
            authorized: true
          });
          expect(input.collectors["file-event"]).toEqual({
            enabled: true,
            authorized: true
          });
          expect(input.collectors.terminal).toEqual({
            enabled: true,
            authorized: false
          });
          expect(input.terminalImportSummary).toBeUndefined();
        }
        return Promise.resolve({
          sessionId: input.sessionId,
          contextEventsPath:
            "/managed/sessions/local-recording-session/context-events.jsonl",
          events: [
            {
              id: "ctx-browser-url-1",
              timestampMs: 100,
              source: "browser-url",
              summary: "浏览器 URL：Safari 当前标签 https://example.test",
              payload: {
                appBundleId: "com.apple.Safari",
                url: "https://example.test"
              },
              sensitivity: "sensitive"
            }
          ],
          startedCollectors: ["browser-url"],
          skippedCollectors: [
            {
              collector: "file-event",
              reason: "needs-directory"
            },
            {
              collector: "terminal",
              reason: "needs-explicit-import"
            }
          ]
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("浏览器 URL"));
    fireEvent.click(screen.getByLabelText("文件事件"));
    fireEvent.click(screen.getByLabelText("终端历史"));
    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));
    fireEvent.change(screen.getByLabelText("文件事件授权目录"), {
      target: { value: "/Users/demo/project" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText("录制中")).toBeInTheDocument();
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "snapshot_context_collectors",
        expect.objectContaining({
          input: expect.objectContaining({
            sessionId: "local-recording-session",
            phase: "start",
            fileEventDirectories: ["/Users/demo/project"]
          })
        })
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect(
      (await screen.findAllByText("浏览器 URL：Safari 当前标签 https://example.test")).length
    ).toBeGreaterThan(0);
  });

  it("启用文件事件但未输入目录时显示 needs-directory 降级说明", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "snapshot_context_collectors") {
        const input = (args as { input: { fileEventDirectories: string[] } }).input;
        expect(input.fileEventDirectories).toEqual([]);
        return Promise.resolve({
          sessionId: "local-recording-session",
          contextEventsPath:
            "/managed/sessions/local-recording-session/context-events.jsonl",
          events: [],
          startedCollectors: [],
          skippedCollectors: [
            {
              collector: "file-event",
              reason: "needs-directory"
            }
          ]
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("文件事件"));
    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(await screen.findByText(/file-event:needs-directory/)).toBeInTheDocument();
  });

  it("终端摘要只在用户显式输入后传给后端", async () => {
    const snapshotInputs: unknown[] = [];
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "snapshot_context_collectors") {
        const input = (args as { input: unknown }).input;
        snapshotInputs.push(input);
        return Promise.resolve({
          sessionId: "local-recording-session",
          contextEventsPath:
            "/managed/sessions/local-recording-session/context-events.jsonl",
          events: [],
          startedCollectors: [],
          skippedCollectors: []
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    const firstRender = await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("终端历史"));
    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    await waitFor(() => expect(snapshotInputs).toHaveLength(1));
    expect(snapshotInputs[0]).not.toHaveProperty("terminalImportSummary");

    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();
    await screen.findByRole("heading", { name: "分析结果" });

    firstRender.unmount();
    vi.mocked(invoke).mockClear();
    snapshotInputs.length = 0;
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("终端历史"));
    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));
    fireEvent.change(screen.getByLabelText("终端摘要"), {
      target: { value: "npm test -- --run" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    await waitFor(() => expect(snapshotInputs).toHaveLength(1));
    expect(snapshotInputs[0]).toMatchObject({
      terminalImportSummary: "npm test -- --run",
      collectors: expect.objectContaining({
        terminal: {
          enabled: true,
          authorized: true
        }
      })
    });
  });

  it("录屏 start 返回前禁用 stop，避免提前停止未登记的原生进程", async () => {
    const start = createDeferred<{
      sessionId: string;
      status: string;
      videoPath: string;
    }>();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "list_sessions") {
        return Promise.resolve([]);
      }
      if (command === "start_recording_session") {
        return start.promise;
      }
      if (command === "stop_recording_session") {
        return Promise.resolve({
          sessionId: "local-recording-session",
          status: "completed",
          videoPath: "/managed/sessions/local-recording-session/source-video.mov"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    expect(screen.queryByText("录制中")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "stop_recording_session",
      expect.anything()
    );

    start.resolve({
      sessionId: "local-recording-session",
      status: "recording",
      videoPath: "/managed/sessions/local-recording-session/source-video.mov"
    });
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
  });

  it("录制中可以暂停并恢复", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "暂停" }));

    expect(screen.getByText("已暂停")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "恢复" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "恢复" }));

    expect(screen.getByText("录制中")).toBeInTheDocument();
  });

  it("结束录制会调用原生停止命令并写入真实受管路径", async () => {
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "生成一个整理会议纪要的技能" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("stop_recording_session", {
        sessionId: "local-recording-session"
      });
    });
    expect(await screen.findByRole("dialog", { name: "保存录制视频" })).toBeInTheDocument();
    expect(screen.getByText("待分析")).toBeInTheDocument();
    expect(screen.getByText("source-video.mov")).toBeInTheDocument();
    expect(
      screen.getByText("分析目标：生成一个整理会议纪要的技能")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
    expect(screen.getByLabelText("上传视频")).toBeEnabled();
    expect(screen.queryByRole("heading", { name: "分析结果" })).not.toBeInTheDocument();
  });

  it("结束录制后的保存确认以覆盖式弹窗显示", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    const dialog = await screen.findByRole("dialog", { name: "保存录制视频" });
    expect(dialog.closest(".modal-overlay")).toBeInTheDocument();
  });

  it("结束录制后不会自动分析，保存后仍需手动选择分析", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    expect(await screen.findByText("待分析")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "分析结果" })).not.toBeInTheDocument();
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "analyze_video",
      expect.anything()
    );

    const dialog = await screen.findByRole("dialog", { name: "保存录制视频" });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存视频" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "保存录制视频" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "开始分析" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "开始分析" }));
    const picker = await screen.findByRole("dialog", { name: "选择分析视频" });
    fireEvent.click(within(picker).getByRole("button", { name: "确认分析" }));
    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("analyze_video", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        videoPath: "/managed/sessions/local-recording-session/source-video.mov"
      })
    });
  });

  it("展示 Python core task workflow 并通过 analyze_video host 调用分析", async () => {
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "提取可复用视频工作流" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    const dialog = await screen.findByRole("dialog", { name: "保存录制视频" });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存视频" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "保存录制视频" })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "开始分析" }));
    const picker = await screen.findByRole("dialog", { name: "选择分析视频" });
    fireEvent.click(within(picker).getByRole("button", { name: "确认分析" }));

    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    expect(screen.getByText("工作流")).toBeInTheDocument();
    expect(screen.getByText("打开目标工具")).toBeInTheDocument();
    expect(screen.getByText("执行核心操作")).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("analyze_video", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        goalDescription: "提取可复用视频工作流",
        videoSourceKind: "recording"
      })
    });
  });

  it("录制视频保存命名后进入视频库，开始分析需选择视频，视频可删除", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    const saveDialog = await screen.findByRole("dialog", { name: "保存录制视频" });
    fireEvent.change(within(saveDialog).getByLabelText("视频文件名"), {
      target: { value: "演示任务录屏.mov" }
    });
    expect(screen.queryByRole("heading", { name: "分析结果" })).not.toBeInTheDocument();
    fireEvent.click(within(saveDialog).getByRole("button", { name: "保存视频" }));

    const library = await screen.findByRole("region", { name: "视频库" });
    expect(within(library).getByText("演示任务录屏.mov")).toBeInTheDocument();
    expect(within(library).getByText("录制")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "开始分析" }));
    const picker = await screen.findByRole("dialog", { name: "选择分析视频" });
    expect(within(picker).getByLabelText(/演示任务录屏.mov/)).toBeChecked();
    fireEvent.click(within(picker).getByRole("button", { name: "确认分析" }));

    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("save_recording_video", {
      input: {
        sessionId: "local-recording-session",
        recordingPath: "/managed/sessions/local-recording-session/source-video.mov",
        fileName: "演示任务录屏.mov"
      }
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("analyze_video", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        videoPath: "/managed/sessions/local-recording-session/演示任务录屏.mov"
      })
    });

    fireEvent.click(within(library).getByRole("button", { name: "删除 演示任务录屏.mov" }));
    expect(within(library).queryByText("演示任务录屏.mov")).not.toBeInTheDocument();
  });

  it("结束录制后即使停止阶段上下文快照未完成也会弹出保存确认", async () => {
    const snapshot = createDeferred<{
      sessionId: string;
      contextEventsPath: string;
      events: [];
      startedCollectors: [];
      skippedCollectors: [];
    }>();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "snapshot_context_collectors") {
        const phase = (args as { input?: { phase?: string } })?.input?.phase;
        if (phase === "stop") {
          return snapshot.promise;
        }
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    expect(await screen.findByRole("dialog", { name: "保存录制视频" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
  });

  it("录屏 stop 请求期间忽略重复 stop，防止重复进入分析", async () => {
    const stop = createDeferred<{
      sessionId: string;
      status: string;
      videoPath: string;
    }>();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "list_sessions") {
        return Promise.resolve([]);
      }
      if (command === "start_recording_session") {
        return Promise.resolve({
          sessionId: "local-recording-session",
          status: "recording",
          videoPath: "/managed/sessions/local-recording-session/source-video.mov"
        });
      }
      if (command === "stop_recording_session") {
        return stop.promise;
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    await waitFor(() => {
      expect(
        vi.mocked(invoke).mock.calls.filter(([command]) => command === "stop_recording_session")
      ).toHaveLength(1);
    });
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();

    stop.resolve({
      sessionId: "local-recording-session",
      status: "completed",
      videoPath: "/managed/sessions/local-recording-session/source-video.mov"
    });
    await confirmStartAnalysis();
    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
  });

  it("上传视频通过原生文件选择和 import_video 导入受管 session", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "上传视频" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("select_video_file");
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("import_video", {
        sessionId: "local-recording-session",
        sourcePath: "/Users/demo/Videos/selected-demo.mov"
      });
    });

    expect(
      within(screen.getByRole("region", { name: "视频库" })).getByText(
        "selected-demo.mov"
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText("视频已导入视频库，可点击开始分析并选择该视频。")
    ).toBeInTheDocument();
    await confirmStartAnalysis();
    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始录屏" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "结束录制" })).toBeDisabled();
    expect(screen.getByLabelText("上传视频")).toBeEnabled();

    expect(
      await screen.findByRole("heading", { name: "分析结果" })
    ).toBeInTheDocument();
  });

  it("选择录制目标会调用后端并显示候选和降级说明", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: /录制目标/ }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("list_capture_targets");
    });
    expect(screen.getByText("显示器 2")).toBeInTheDocument();
    expect(screen.getByText(/窗口枚举不可用/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "显示器 2" }));

    expect(screen.getByRole("button", { name: /录制目标 显示器 2/ })).toBeInTheDocument();
  });

  it("录屏停止失败时显示错误且不进入分析", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "list_sessions") {
        return Promise.resolve([]);
      }
      if (command === "start_recording_session") {
        const input = (args as { input: { sessionId: string } }).input;
        return Promise.resolve({
          sessionId: input.sessionId,
          status: "recording",
          videoPath: `/managed/sessions/${input.sessionId}/source-video.mov`
        });
      }
      if (command === "stop_recording_session") {
        return Promise.resolve({
          sessionId: "local-recording-session",
          status: "failed",
          videoPath: null,
          message: "录屏进程已退出，但未生成非空视频文件。"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "录屏进程已退出，但未生成非空视频文件。"
    );
    expect(screen.queryByRole("heading", { name: "分析结果" })).not.toBeInTheDocument();
  });

  it("启动录屏失败后保留失败会话并自动允许新一轮录制和上传", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "start_recording_session") {
        return Promise.resolve({
          sessionId: (args as { input: { sessionId: string } }).input.sessionId,
          status: "failed",
          message: "用户取消录制授权。"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "取消后重试" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "开始录屏" })).toBeEnabled();
    });
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).not.toContain("delete_session");
    expect(screen.getByRole("button", { name: "开始录屏" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "上传视频" })).toBeEnabled();
    expect(screen.getByLabelText("任务目标描述")).toHaveValue("取消后重试");
  });

  it("连续启动录屏失败不会把 retry 后缀无限追加到 session id", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "start_recording_session") {
        return Promise.resolve({
          sessionId: (args as { input: { sessionId: string } }).input.sessionId,
          status: "failed",
          message: "Screen Recording 未授权。"
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "开始录屏" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "start_recording_session",
        expect.objectContaining({
          input: expect.objectContaining({
            sessionId: "local-recording-session-retry-1"
          })
        })
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "start_recording_session",
        expect.objectContaining({
          input: expect.objectContaining({
            sessionId: "local-recording-session-retry-2"
          })
        })
      );
    });
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "start_recording_session",
      expect.objectContaining({
        input: expect.objectContaining({
          sessionId: "local-recording-session-retry-1-retry-2"
        })
      })
    );
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).not.toContain("delete_session");
  });

  it("取消上传视频后保留会话并自动允许继续录制和上传", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "select_video_file") {
        return Promise.resolve(null);
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "上传视频" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "开始录屏" })).toBeEnabled();
    });
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).not.toContain("delete_session");
    expect(screen.getByRole("button", { name: "开始录屏" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "上传视频" })).toBeEnabled();
    expect(screen.getByText("准备录制")).toBeInTheDocument();
  });

  it("浏览器文件上传缺少真实路径时显示明确降级错误", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "list_sessions") {
        return Promise.resolve([]);
      }
      if (command === "select_video_file") {
        return Promise.reject(new Error("dialog unavailable"));
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    const file = new File(["video"], "browser-only.mov", {
      type: "video/quicktime"
    });
    Object.defineProperty(file, "path", {
      configurable: true,
      value: undefined
    });
    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法获取视频的真实文件路径"
    );
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "import_video",
      expect.anything()
    );
  });

  it("目标描述输入由应用持有并可见更新", async () => {
    await renderApp();

    const goalInput = screen.getByLabelText("任务目标描述");
    fireEvent.change(goalInput, {
      target: { value: "把录屏转换成 Codex 技能" }
    });

    expect(goalInput).toHaveValue("把录屏转换成 Codex 技能");
  });

  it("左侧导航项存在", async () => {
    await renderApp();

    expect(screen.getByText("Mimic")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "录制会话" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByRole("button", { name: "设置" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "技能库" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "运行历史" })).toBeInTheDocument();
  });

  it("点击设置显示采集器列表、模型配置表单和真实权限查询结果", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.resolve({
          permissions: [
        {
          name: "screenCapture",
          granted: true,
          status: "granted",
          reason: "Screen Recording 已授权",
          accessScope: "用户选择的显示器或窗口视频",
          usage: "生成时间线",
          dataLeavesDevice: false,
          degradation: "可上传已有演示视频"
        },
        { name: "accessibility", granted: false, status: "denied" },
        {
          name: "fileEvents",
          granted: false,
          status: "restricted",
          reason: "需要用户选择目录",
          accessScope: "授权目录内文件变化",
          usage: "还原输入输出",
          dataLeavesDevice: false,
          degradation: "跳过文件事件"
        },
        {
          name: "clipboard",
          granted: false,
          status: "unknown",
          reason: "无需系统授权，受 Mimic 开关控制",
          accessScope: "用户启用后的剪贴板变化摘要",
          usage: "识别复制粘贴摘要",
          dataLeavesDevice: false,
          degradation: "关闭时不读取剪贴板"
        }
          ]
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    expect(screen.getByRole("heading", { name: "设置" })).toBeInTheDocument();
    expect(screen.getByText("开启采集不等于系统授权")).toBeInTheDocument();
    expect(screen.getByLabelText("屏幕录制")).toBeChecked();
    expect(screen.getByLabelText("剪贴板")).not.toBeChecked();
    expect(screen.getByText("macOS 权限状态")).toBeInTheDocument();
    expect(await screen.findByText("屏幕录制：已授权")).toBeInTheDocument();
    expect(screen.getByText("系统权限：已授权")).toBeInTheDocument();
    expect(screen.getByText("系统权限：受限")).toBeInTheDocument();
    expect(screen.getByText("用户选择的显示器或窗口视频")).toBeInTheDocument();
    expect(screen.getByText("授权目录内文件变化")).toBeInTheDocument();
    expect(screen.getAllByText("不会因采集器本身离开本机").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/跳过文件事件/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/无需系统授权，受 Mimic 开关控制/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/关闭时不读取剪贴板/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("剪贴板")).not.toBeChecked();
    expect(screen.getByLabelText("模型供应商")).toBeInTheDocument();
    expect(screen.getByLabelText("模型名")).toBeInTheDocument();
    expect(screen.getByLabelText("API Key")).toBeInTheDocument();
    expect(screen.getByLabelText("启用真实沙箱验证")).not.toBeChecked();
    expect(screen.getByLabelText("Skill 生成模型供应商")).toBeInTheDocument();
    expect(screen.getByLabelText("Skill 生成模型名")).toBeInTheDocument();
  });

  it("权限查询失败时在设置页展示降级说明", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.reject(new Error("permissions unavailable"));
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    expect(await screen.findByRole("status", { name: "权限状态摘要" })).toHaveTextContent(
      "权限状态暂不可用：permissions unavailable"
    );
    expect(screen.getByText(/当前按未知权限降级继续/)).toBeInTheDocument();
  });

  it("设置页可以手动刷新原生权限状态", async () => {
    let permissionChecks = 0;
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        permissionChecks += 1;
        return Promise.resolve({
          permissions: [
            {
              name: "screenCapture",
              granted: permissionChecks > 1,
              status: permissionChecks > 1 ? "granted" : "denied",
              reason: permissionChecks > 1 ? "Screen Recording 已授权" : "等待用户授权",
              accessScope: "用户选择的显示器或窗口视频",
              usage: "生成时间线",
              dataLeavesDevice: false,
              degradation: "可上传已有演示视频"
            }
          ]
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(await screen.findByText("屏幕录制：已拒绝")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "刷新权限状态" }));

    expect(await screen.findByText("屏幕录制：已授权")).toBeInTheDocument();
    expect(permissionChecks).toBeGreaterThanOrEqual(2);
  });

  it("切换剪贴板采集后显示已开启状态", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("剪贴板"));

    expect(screen.getByLabelText("剪贴板")).toBeChecked();
    expect(screen.getByText("剪贴板采集已开启")).toBeInTheDocument();
  });

  it("剪贴板原生状态即使返回 granted 也不会自动授权采集器", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.resolve({
          permissions: [
            {
              name: "clipboard",
              granted: true,
              status: "granted",
              reason: "模拟原生返回 granted",
              accessScope: "用户启用后的剪贴板变化摘要",
              usage: "识别复制粘贴摘要",
              dataLeavesDevice: false,
              degradation: "关闭时不读取剪贴板"
            }
          ]
        });
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const clipboardRow = screen.getByLabelText("剪贴板").closest("article");

    expect(clipboardRow).not.toBeNull();
    await waitFor(() => {
      expect(within(clipboardRow as HTMLElement).getByText("authorized：未授权")).toBeInTheDocument();
    });
    expect(
      within(clipboardRow as HTMLElement).getByText(
        "系统权限：无需系统授权，受 Mimic 开关控制"
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("剪贴板：已授权")).not.toBeInTheDocument();
    expect(
      screen.getByText("剪贴板：无需系统授权，受 Mimic 开关控制")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("剪贴板")).not.toBeChecked();

    fireEvent.click(screen.getByLabelText("剪贴板"));

    expect(screen.getByLabelText("剪贴板")).toBeChecked();
    expect(within(clipboardRow as HTMLElement).getByText("authorized：未授权")).toBeInTheDocument();
  });

  it("模型配置修改后表单值和录制页摘要更新", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "gemini",
        model: "gemini-2.5-flash",
        apiKey: "gemini-test-key",
        allowVideoUpload: false,
        allowContextUpload: false
      })
    );
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText("模型供应商"), {
      target: { value: "anthropic" }
    });
    fireEvent.change(screen.getByLabelText("模型名"), {
      target: { value: "claude-sonnet-4" }
    });
    fireEvent.change(screen.getByLabelText("Endpoint"), {
      target: { value: "https://api.anthropic.com" }
    });
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "anthropic-test-key" }
    });
    fireEvent.click(screen.getByLabelText("允许上传视频"));
    fireEvent.change(screen.getByLabelText("每秒抽帧数"), {
      target: { value: "2" }
    });
    fireEvent.change(screen.getByLabelText("最长视频秒数"), {
      target: { value: "120" }
    });

    expect(screen.getByLabelText("模型供应商")).toHaveValue("anthropic");
    expect(screen.getByLabelText("模型名")).toHaveValue("claude-sonnet-4");
    expect(screen.getByText("当前模型：anthropic / claude-sonnet-4")).toBeInTheDocument();
    expect(screen.getByText("API Key：已设置：anth...-key")).toBeInTheDocument();
    expect(screen.getByText("视频上传：允许")).toBeInTheDocument();
    expect(screen.getByText("上下文上传：禁止")).toBeInTheDocument();
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("register_model_secret", {
        apiKeyRef: "mimic://model-config/api-key",
        apiKey: "anthropic-test-key"
      });
    });
    expect(window.localStorage.getItem("mimic.modelConfig")).not.toContain(
      "anthropic-test-key"
    );

    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));

    expect(screen.queryByText("anthropic / claude-sonnet-4")).not.toBeInTheDocument();
  });

  it("启动时迁移旧 localStorage API Key 到 secret registry 并重写脱敏配置", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "openai",
        model: "gpt-legacy",
        apiKey: "legacy-model-key",
        allowVideoUpload: true,
        allowContextUpload: false
      })
    );
    window.localStorage.setItem(
      "mimic.agentModelConfig",
      JSON.stringify({
        provider: "anthropic",
        model: "claude-legacy",
        apiKey: "legacy-agent-key",
        allowVideoUpload: false,
        allowContextUpload: false
      })
    );

    await renderApp();

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("register_model_secret", {
        apiKeyRef: "mimic://model-config/api-key",
        apiKey: "legacy-model-key"
      });
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("register_model_secret", {
        apiKeyRef: "mimic://agent-model-config/api-key",
        apiKey: "legacy-agent-key"
      });
    });
    expect(window.localStorage.getItem("mimic.modelConfig")).toContain(
      "mimic://model-config/api-key"
    );
    expect(window.localStorage.getItem("mimic.agentModelConfig")).toContain(
      "mimic://agent-model-config/api-key"
    );
    expect(window.localStorage.getItem("mimic.modelConfig")).not.toContain(
      "legacy-model-key"
    );
    expect(window.localStorage.getItem("mimic.agentModelConfig")).not.toContain(
      "legacy-agent-key"
    );
  });

  it("多模态、Skill 生成和 Skill 验证模型支持复用或独立配置", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText("模型供应商"), {
      target: { value: "openai" }
    });
    fireEvent.change(screen.getByLabelText("模型名"), {
      target: { value: "gpt-vision-understanding" }
    });
    fireEvent.change(screen.getByLabelText("Skill 生成模型供应商"), {
      target: { value: "anthropic" }
    });
    fireEvent.change(screen.getByLabelText("Skill 生成模型名"), {
      target: { value: "claude-skill-writer" }
    });
    fireEvent.change(screen.getByLabelText("Skill 生成 API Key"), {
      target: { value: "anthropic-skill-key" }
    });

    expect(screen.getByText("当前模型：openai / gpt-vision-understanding")).toBeInTheDocument();
    expect(screen.getByText("Skill 生成模型：anthropic / claude-skill-writer")).toBeInTheDocument();
    expect(screen.getByLabelText("Skill 生成和验证使用相同模型配置")).toBeChecked();
    expect(screen.getByText("Skill 验证模型：anthropic / claude-skill-writer")).toBeInTheDocument();
    expect(window.localStorage.getItem("mimic.modelConfig")).toContain("gpt-vision-understanding");
    expect(window.localStorage.getItem("mimic.agentModelConfig")).toContain("claude-skill-writer");
    expect(window.localStorage.getItem("mimic.modelConfig")).not.toContain("claude-skill-writer");

    fireEvent.click(screen.getByLabelText("Skill 生成和验证使用相同模型配置"));
    fireEvent.change(screen.getByLabelText("Skill 验证模型供应商"), {
      target: { value: "openai" }
    });
    fireEvent.change(screen.getByLabelText("Skill 验证模型名"), {
      target: { value: "gpt-skill-verifier" }
    });

    expect(screen.getByText("Skill 验证模型：openai / gpt-skill-verifier")).toBeInTheDocument();
    expect(window.localStorage.getItem("mimic.skillVerificationModelConfig")).toContain("gpt-skill-verifier");
  });

  it("模型配置支持直接输入 API Key 并测试连接", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "gemini-direct-key" }
    });
    fireEvent.click(screen.getAllByRole("button", { name: "测试连接" })[0]);

    expect(await screen.findByText("模型连接成功。")).toBeInTheDocument();
    await waitFor(() => {
      expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledWith(
        expect.stringContaining("generativelanguage.googleapis.com"),
        expect.objectContaining({
          headers: expect.objectContaining({
            "x-goog-api-key": "gemini-direct-key"
          })
        })
      );
    });
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("register_model_secret", {
        apiKeyRef: "mimic://model-config/api-key",
        apiKey: "gemini-direct-key"
      });
    });
    expect(window.localStorage.getItem("mimic.modelConfig")).not.toContain("gemini-direct-key");
  });

  it("启动时从本地配置读取模型设置", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "local",
        model: "qwen2.5-vl",
        endpoint: "http://127.0.0.1:11434",
        allowVideoUpload: false,
        allowContextUpload: true
      })
    );

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.getByText("当前模型：local / qwen2.5-vl")).toBeInTheDocument();
  });

  it("启动时读取可选模型配置文件并合并到运行时配置", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "load_model_config_file") {
        return Promise.resolve(
          JSON.stringify({
            provider: "anthropic",
            model: "claude-file",
            apiKey: "anthropic-file-key",
            allowContextUpload: true,
            maxOutputTokens: 900
          })
        );
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(await screen.findByText("当前模型：anthropic / claude-file")).toBeInTheDocument();
    expect(screen.getByText("API Key：已设置：anth...-key")).toBeInTheDocument();
    expect(window.localStorage.getItem("mimic.modelConfig")).toContain("maxOutputTokens");
  });

  it("模型配置文件错误时显示配置不可用且不静默回默认", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "load_model_config_file") {
        return Promise.resolve(
          JSON.stringify({
            provider: "custom",
            model: "bad",
            endpoint: "file:///tmp/model.sock"
          })
        );
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(await screen.findByText(/配置不可用/)).toBeInTheDocument();
    expect(screen.getByText(/endpoint/)).toBeInTheDocument();
  });

  it("模型数值配置会忽略空值并限制最小值", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    const frameSampleRate = screen.getByLabelText("每秒抽帧数");
    const maxVideoSeconds = screen.getByLabelText("最长视频秒数");

    fireEvent.change(frameSampleRate, {
      target: { value: "" }
    });
    fireEvent.change(maxVideoSeconds, {
      target: { value: "0" }
    });

    expect(frameSampleRate).toHaveValue(1);
    expect(maxVideoSeconds).toHaveValue(1);
  });

  it("点击运行历史显示当前 session id、状态和目标", async () => {
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "整理浏览器录屏为技能" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    expect(await screen.findByText("录制中")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("stop_recording_session", {
        sessionId: "local-recording-session"
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));

    expect(screen.getByRole("heading", { name: "运行历史" })).toBeInTheDocument();
    expect(screen.getByText("local-recording-session")).toBeInTheDocument();
    expect(
      screen.getByText((_, element) =>
        element?.textContent === "状态：captured"
      )
    ).toBeInTheDocument();
    expect(screen.getByText("整理浏览器录屏为技能")).toBeInTheDocument();
    expect(screen.getByText("视频路径：/managed/sessions/local-recording-session/source-video.mov")).toBeInTheDocument();
  });

  it("从设置切回录制会话不会重置当前 session", async () => {
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "保留这段目标描述" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));

    expect(screen.getByLabelText("任务目标描述")).toHaveValue("保留这段目标描述");
    expect(await screen.findByText("录制中")).toBeInTheDocument();
  });

  it("结束录屏后展示分析结果、时间线、证据和生成入口", async () => {
    await renderApp();

    expect(
      screen.queryByRole("button", { name: "生成技能包" })
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "生成一个整理会议纪要的技能" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect(
      await screen.findByRole("heading", { name: "分析结果" })
    ).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("analyze_video", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        videoPath: "/managed/sessions/local-recording-session/source-video.mov",
        modelConfig: expect.objectContaining({
          frameSampleRate: 1,
          maxVideoSeconds: 600
        })
      })
    });
    expect(screen.getByText("任务目标：生成一个整理会议纪要的技能")).toBeInTheDocument();
    expect(screen.getByText("置信度：82%")).toBeInTheDocument();
    expect(screen.getByText("输入")).toBeInTheDocument();
    expect(screen.getByDisplayValue("录屏或上传视频")).toBeInTheDocument();
    expect(screen.getByText("输出")).toBeInTheDocument();
    expect(screen.getByDisplayValue("可复用 workflow")).toBeInTheDocument();
    expect(screen.getByText("前置条件")).toBeInTheDocument();
    expect(screen.getByDisplayValue("已授权模型分析")).toBeInTheDocument();
    expect(screen.getByText("可忽略动作")).toBeInTheDocument();
    expect(screen.getByDisplayValue("识别关键动作")).toBeInTheDocument();
    expect(screen.getByText("工作流")).toBeInTheDocument();

    const timeline = screen.getByRole("list", { name: "分析时间线" });
    expect(within(timeline).getByText("录制视频已由 Python core 分析。")).toBeInTheDocument();
    expect(screen.getByText("证据：Python core analyze-video report")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "生成技能包" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始录屏" })).toBeDisabled();
    expect(screen.getByLabelText("上传视频")).toBeEnabled();
  });

  it("开始分析后实时展示分析进度和中间结果", async () => {
    let analysisEventHandler:
      | ((event: { payload: { type: string; label: string; message: string } }) => void)
      | null = null;
    vi.mocked(listen).mockImplementation(async (_event, handler) => {
      analysisEventHandler = handler as typeof analysisEventHandler;
      return () => {};
    });
    await renderApp();

    const file = new File(["video"], "progress-demo.mov", {
      type: "video/quicktime"
    });
    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });
    await confirmStartAnalysis();

    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    expect(
      screen.getByText("请修改或确认本次视频分析结果；60 秒后将自动确认。")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认分析结果" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "视频分析进展" })).toBeInTheDocument();
    await waitFor(() => expect(analysisEventHandler).not.toBeNull());
    act(() => {
      analysisEventHandler?.({
        payload: {
          type: "tool.started",
          label: "读取视频",
          message: "正在读取视频并准备受控工具输入。"
        }
      });
    });
    expect(screen.getAllByText("视频分析 Agent").length).toBeGreaterThan(0);
    expect(screen.queryByText("视频预处理")).not.toBeInTheDocument();
    expect(screen.queryByText("视频理解模型分析")).not.toBeInTheDocument();
    const progressPanel = screen.getByLabelText("视频分析进展");
    const progressText = progressPanel.textContent ?? "";
    expect(progressText.indexOf("视频分析 Agent")).toBeLessThan(
      progressText.indexOf("任务模型生成")
    );
    expect(screen.getByText("执行过程 1: 读取视频")).toBeInTheDocument();
    expect(
      screen.getAllByText("正在读取视频并准备受控工具输入。").length
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("中间结果").length).toBeGreaterThan(0);
    expect(screen.getByText("时间线预览 1")).toBeInTheDocument();
    expect(screen.getAllByText("任务模型预览").length).toBeGreaterThan(0);
  });

  it("缺少视频理解模型 key 时到模型调用阶段才明确提示", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "gemini",
        model: "gemini-2.5-flash",
        apiKey: "",
        allowVideoUpload: true,
        allowContextUpload: false
      })
    );
    await renderApp();

    const file = new File(["video"], "missing-model-demo.mov", {
      type: "video/quicktime"
    });
    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });
    expect((await screen.findAllByText("missing-model-demo.mov")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "开始分析" }));
    const picker = await screen.findByRole("dialog", { name: "选择分析视频" });
    fireEvent.click(within(picker).getByRole("button", { name: "确认分析" }));

    expect(
      (
        await screen.findAllByText(
          "视频理解模型未配置：真实模型 provider 需要配置 API Key。"
        )
      ).length
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("视频分析 Agent").length).toBeGreaterThan(0);
  });

  it("analyze_video host 调用使用直接配置的 API Key 和模型参数", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "openai",
        model: "gpt-4.1",
        apiKey: "openai-test-key",
        allowVideoUpload: true,
        allowContextUpload: false,
        frameSampleRate: 1,
        maxVideoSeconds: 600
      })
    );
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "analyze_video") {
        const input = (args as { input: { sessionId: string } }).input;
        return Promise.resolve({
          sessionId: input.sessionId,
          reportPath: `/managed/sessions/${input.sessionId}/video-analysis-report.json`,
          report: {
            status: "succeeded",
            artifacts: {
              tracePath: `/managed/sessions/${input.sessionId}/trace.json`,
              taskModelPath: `/managed/sessions/${input.sessionId}/task-model.json`
            }
          },
          traceEvents: [
            {
              id: "trace-1",
              timestampMs: 0,
              kind: "video-frame",
              summary: "OpenAI host analysis returned",
              evidence: [{ source: "video", summary: "host report" }],
              sensitivity: "normal"
            }
          ],
          task: {
            id: "task-from-openai",
            goal: "真实模型结果",
            inputs: ["完整视频"],
            outputs: ["任务模型"],
            preconditions: ["已授权"],
            keyActions: ["查看完整视频"],
            workflow: ["查看完整视频", "生成任务模型"],
            ignoredActions: [],
            evidence: ["trace-1"],
            confidence: 0.81
          }
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "真实 provider 分析" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect(await screen.findByText("任务目标：真实模型结果")).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("register_model_secret", {
      apiKeyRef: "mimic://model-config/api-key",
      apiKey: "openai-test-key"
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("analyze_video", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        modelConfig: expect.objectContaining({
          provider: "openai",
          model: "gpt-4.1",
          apiKeyRef: "mimic://model-config/api-key",
          allowVideoUpload: true,
          frameSampleRate: 1,
          maxVideoSeconds: 600
        })
      })
    });
    const analyzeCall = vi
      .mocked(invoke)
      .mock.calls.find(([command]) => command === "analyze_video");
    expect(JSON.stringify(analyzeCall?.[1])).not.toContain("openai-test-key");
    expect(JSON.stringify(analyzeCall?.[1])).not.toContain("\"apiKey\"");
  });

  it("等待模型 secret 注册完成后才启动 analyze_video", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "openai",
        model: "gpt-4.1",
        apiKey: "openai-test-key",
        allowVideoUpload: true,
        allowContextUpload: false,
        frameSampleRate: 1,
        maxVideoSeconds: 600
      })
    );
    const registerDeferred = createDeferred<null>();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "register_model_secret") {
        return registerDeferred.promise;
      }
      if (command === "analyze_video") {
        const input = (args as { input: { sessionId: string } }).input;
        return Promise.resolve({
          sessionId: input.sessionId,
          reportPath: `/managed/sessions/${input.sessionId}/video-analysis-report.json`,
          report: { status: "succeeded", artifacts: {} },
          traceEvents: [
            {
              id: "trace-1",
              timestampMs: 0,
              kind: "video-frame",
              summary: "analysis after secret registration",
              evidence: [{ source: "video", summary: "host report" }],
              sensitivity: "normal"
            }
          ],
          task: {
            id: "task-from-openai",
            goal: "等待 secret 后分析",
            inputs: ["完整视频"],
            outputs: ["任务模型"],
            preconditions: ["已授权"],
            keyActions: ["查看完整视频"],
            workflow: ["查看完整视频", "生成任务模型"],
            ignoredActions: [],
            evidence: ["trace-1"],
            confidence: 0.81
          }
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("register_model_secret", {
        apiKeyRef: "mimic://model-config/api-key",
        apiKey: "openai-test-key"
      });
    });
    expect(
      vi.mocked(invoke).mock.calls.some(([command]) => command === "analyze_video")
    ).toBe(false);

    await act(async () => {
      registerDeferred.resolve(null);
      await registerDeferred.promise;
    });

    expect(await screen.findByText("任务目标：等待 secret 后分析")).toBeInTheDocument();
  });

  it("使用非空后端 trace 时保留并展示 OCR 事件", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "analyze_video") {
        const input = (args as {
          input: { sessionId: string; videoPath: string };
        }).input;
        const framePath = `/managed/sessions/${input.sessionId}/keyframes/frame-000001.png`;
        return Promise.resolve({
          sessionId: input.sessionId,
          reportPath: `/managed/sessions/${input.sessionId}/video-analysis-report.json`,
          report: {
            status: "succeeded",
            artifacts: {
              tracePath: `/managed/sessions/${input.sessionId}/trace.json`,
              taskModelPath: `/managed/sessions/${input.sessionId}/task-model.json`
            }
          },
          traceEvents: [
            {
              id: "trace-1",
              timestampMs: 1000,
              kind: "ocr",
              summary: "OCR：Build succeeded",
              evidence: [
                {
                  source: "video",
                  eventId: "ocr-000001",
                  framePath,
                  summary: "OCR fixture from frame-000001.png"
                }
              ],
              sensitivity: "normal"
            }
          ],
          task: {
            id: "task-ocr",
            goal: "验证 OCR trace",
            inputs: ["视频"],
            outputs: ["任务模型"],
            preconditions: ["已授权"],
            keyActions: ["读取 OCR"],
            workflow: ["读取 OCR", "生成任务模型"],
            ignoredActions: [],
            evidence: ["trace-1"],
            confidence: 0.83
          }
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "验证 OCR trace" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect((await screen.findAllByText("OCR：Build succeeded")).length).toBeGreaterThan(0);
    expect(
      screen.getByText("证据：OCR fixture from frame-000001.png")
    ).toBeInTheDocument();
    expect(
      screen.getByText(`关键帧：/managed/sessions/local-recording-session/keyframes/frame-000001.png`)
    ).toBeInTheDocument();
  });

  it("analyze_video 返回到已取消分析 effect 时不会继续调用 provider", async () => {
    const analysis = createDeferred<unknown>();
    const providerSpy = vi.spyOn(localTaskUnderstandingProvider, "understandTask");
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "analyze_video") {
        return analysis.promise;
      }
      return mockNativeVideoInvoke(command, args);
    });
    const { unmount } = await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "取消旧分析" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "analyze_video",
        expect.any(Object)
      );
    });

    unmount();
    analysis.resolve({
      sessionId: "local-recording-session",
      reportPath: "/managed/sessions/local-recording-session/video-analysis-report.json",
      report: { status: "succeeded" },
      traceEvents: [
        {
          id: "trace-stale",
          timestampMs: 0,
          kind: "ocr",
          summary: "OCR：stale OCR",
          evidence: [],
          sensitivity: "normal"
        }
      ],
      task: {
        id: "task-stale",
        goal: "stale",
        inputs: [],
        outputs: [],
        preconditions: [],
        keyActions: [],
        workflow: [],
        ignoredActions: [],
        evidence: [],
        confidence: 0.5
      }
    });
    await Promise.resolve();

    expect(providerSpy).not.toHaveBeenCalled();
    providerSpy.mockRestore();
  });

  it("analyze_video 失败时分析失败且不会调用 provider", async () => {
    const providerSpy = vi.spyOn(localTaskUnderstandingProvider, "understandTask");
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "analyze_video") {
        return Promise.reject(new Error("source video must stay inside session"));
      }
      return mockNativeVideoInvoke(command, args);
    });
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "预处理失败不应继续分析" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "source video must stay inside session"
    );
    expect(providerSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "分析结果" })).not.toBeInTheDocument();
    providerSpy.mockRestore();
  });

  it("没有目标描述时分析结果显示未命名任务", async () => {
    await renderApp();

    const file = new File(["video"], "unnamed-demo.mov", {
      type: "video/quicktime"
    });

    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });
    await confirmStartAnalysis();

    expect(
      await screen.findByRole("heading", { name: "分析结果" })
    ).toBeInTheDocument();
    expect(screen.getByText("任务目标：未命名任务")).toBeInTheDocument();
  });

  it("轻量修改任务目标和关键动作后更新分析结果", async () => {
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "整理浏览器资料" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect(await screen.findByText("任务目标：整理浏览器资料")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("修正任务目标"), {
      target: { value: "整理浏览器资料并生成摘要" }
    });
    fireEvent.change(screen.getByLabelText("修正关键动作 1"), {
      target: { value: "打开会议记录并提炼行动项" }
    });
    fireEvent.change(screen.getByLabelText("修正输出 1"), {
      target: { value: "会议摘要和行动项" }
    });

    await waitFor(() => {
      expect(screen.getByText("任务目标：整理浏览器资料并生成摘要")).toBeInTheDocument();
    });
    expect(screen.getByDisplayValue("打开会议记录并提炼行动项")).toBeInTheDocument();
    expect(screen.getByDisplayValue("会议摘要和行动项")).toBeInTheDocument();
  });

  it("点击生成技能包入口会进入技能库并展示技能包预览但不会自动安装", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "generate_skill") {
        return Promise.resolve({
          skillPackageDir: "/tmp/mimic/local-recording-session/skill-package/organize-browser-research-and-summarize",
          reportPath: "/tmp/mimic/local-recording-session/generation-report.json",
          files: [
            {
              path: "SKILL.md",
              bytes: 120,
              contentPreview: [
                "---",
                "name: organize-browser-research-and-summarize",
                "description: Use when organizing browser research and producing a concise summary from a reviewed Mimic session.",
                "---",
                "# organize-browser-research-and-summarize"
              ].join("\n")
            },
            {
              path: "references/task-model.json",
              bytes: 20,
              contentPreview: "{}"
            },
            {
              path: "references/capability-plan.json",
              bytes: 20,
              contentPreview: "{}"
            },
            {
              path: "scripts/run.py",
              bytes: 20,
              contentPreview: "print('dry run')\n"
            }
          ],
          report: {
            status: "succeeded",
            files: [
              {
                path: "SKILL.md",
                bytes: 120,
                contentPreview: [
                  "---",
                  "name: organize-browser-research-and-summarize",
                  "description: Use when organizing browser research and producing a concise summary from a reviewed Mimic session.",
                  "---",
                  "# organize-browser-research-and-summarize"
                ].join("\n")
              },
              {
                path: "references/task-model.json",
                bytes: 20,
                contentPreview: "{}"
              },
              {
                path: "references/capability-plan.json",
                bytes: 20,
                contentPreview: "{}"
              },
              {
                path: "scripts/run.py",
                bytes: 20,
                contentPreview: "print('dry run')\n"
              }
            ],
            checks: [
              {
                name: "skill_frontmatter",
                status: "passed",
                message: "ok"
              }
            ],
            inputSummary: ["Task model: 整理浏览器资料并生成摘要"],
            suggestions: ["验证通过后再选择安装目标。"],
            agentRequest: {
              agent: "anthropic",
              requiredSkill: "skill-creator",
              runtimeNote: "Python Agent 编排层请求 Anthropic skill-creator。",
              summary: ["使用 Anthropic skill-creator 技能创建/更新技能。"]
            },
            runtime: {
              mode: "agent",
              label: "真实 Agent runtime"
            }
          }
        });
      }
      if (command === "plan_capabilities") {
        const input = (args as {
          input?: { sessionId?: string; taskModel?: { id?: string; goal?: string } };
        })?.input;
        const goal = input?.taskModel?.goal ?? "未命名任务";
        return Promise.resolve({
          capabilityPlan: {
            id: `plan-${input?.sessionId ?? "session"}`,
            taskModelId: input?.taskModel?.id ?? "task-local-recording-session",
            taskGoal: goal,
            createdAt: "2026-06-01T00:03:00.000Z",
            candidates: [
              {
                id: "candidate-python-core",
                kind: "reuse",
                title: "Python core capability",
                source: "python-core",
                trustLevel: "high",
                permissionNeeds: [],
                risks: [],
                verification: ["capability-plan.json"],
                selected: true,
                authorizationState: "not_required"
              }
            ],
            selectedCandidateId: "candidate-python-core",
            summary: `Python core 已生成能力计划：${goal}`
          },
          reportPath: `/tmp/mimic/${input?.sessionId ?? "session"}/capability-plan-report.json`,
          report: {
            status: "succeeded",
            agentMode: "deepagent",
            fallbackUsed: false
          }
        });
      }
      if (command === "verify_skill") {
        const mode = ((args as { input?: { mode?: "basic" | "sandbox" } })?.input?.mode ?? "basic");
        return Promise.resolve(
          verificationResultFixture({
            mode,
            message: mode === "basic"
              ? "基础验证通过：结构和验证入口存在，未执行沙箱脚本。"
              : "沙盒验证通过：允许的 dry-run 命令执行成功。"
          })
        );
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "整理浏览器资料" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();

    expect(await screen.findByText("任务目标：整理浏览器资料")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("修正任务目标"), {
      target: { value: "整理浏览器资料并生成摘要" }
    });
    fireEvent.click(screen.getByRole("button", { name: "生成技能包" }));

    expect(screen.getByRole("heading", { name: "技能库" })).toBeInTheDocument();
    expect(
      screen.getByText("已选择审查后的任务模型：整理浏览器资料并生成摘要")
    ).toBeInTheDocument();
    expect(await screen.findByText(/网络搜索未授权/)).toBeInTheDocument();
    expect(screen.getByText("未授权，未请求 Python 网络工具。")).toBeInTheDocument();
    expect(screen.queryByText(/可用网络资源/)).not.toBeInTheDocument();
    expect(await screen.findByRole("tree", { name: "技能包文件树" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "SKILL.md" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "references/task-model.json" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "references/capability-plan.json" })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "scripts/run.py" })).toBeInTheDocument();
    expect(screen.getByText("name: organize-browser-research-and-summarize")).toBeInTheDocument();
    expect(screen.getByText("description: Use when organizing browser research and producing a concise summary from a reviewed Mimic session.")).toBeInTheDocument();
    expect(screen.getByText(/使用 Anthropic skill-creator 技能/)).toBeInTheDocument();
    expect(screen.getByText("真实 Agent runtime")).toBeInTheDocument();
    expect(screen.getByText("不会自动安装。请先预览、验证，再选择安装目标。")).toBeInTheDocument();
    expect(screen.getByText("结构预检通过，尚未执行沙盒")).toBeInTheDocument();
    expect(
      screen.getAllByText("结构预检和最小 dry-run 入口检查（前端 fallback，未执行外部命令）").length
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("结构预检通过：已确认技能包包含最小 dry-run 所需入口；普通安装前仍需真实沙箱验证通过。").length
    ).toBeGreaterThan(0);
    expect(screen.getByText("测试输入")).toBeInTheDocument();
    expect(screen.getByText("最小 dry-run 入口文件")).toBeInTheDocument();
    expect(screen.getByText("执行结果")).toBeInTheDocument();
    expect(screen.getByText("已完成结构预检；真实沙盒命令需要后端 verify_skill 执行。")).toBeInTheDocument();
    expect(screen.getByText("报告产物")).toBeInTheDocument();
    expect(screen.getAllByText("verification.json").length).toBeGreaterThan(0);
    expect(screen.getAllByText("verification-report.md").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "打开目录" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "验证" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "安装到 Claude Code" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "验证" }));
    await waitFor(() => {
      expect(
        screen.getAllByText("基础验证通过：结构和验证入口存在，未执行沙箱脚本。").length
      ).toBeGreaterThan(0);
    });
    expect(screen.getByText("最后验证")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "安装到 Claude Code" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出" })).toBeEnabled();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("verify_skill", {
      input: {
        sessionId: "local-recording-session",
        packageName: "organize-browser-research-and-summarize",
        mode: "basic",
        verificationModelConfig: expect.objectContaining({
          provider: "anthropic",
          model: "claude-skill-writer"
        })
      }
    });
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "install_skill_package",
      expect.anything()
    );
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("generate_skill", {
      input: expect.objectContaining({
        sessionId: "local-recording-session",
        taskModel: expect.objectContaining({
          goal: "整理浏览器资料并生成摘要"
        }),
        capabilityPlan: expect.objectContaining({
          taskGoal: "整理浏览器资料并生成摘要"
        }),
        agentModelConfig: expect.objectContaining({
          provider: "anthropic",
          apiKeyRef: "mimic://agent-model-config/api-key"
        }),
        authorizationSummary: expect.objectContaining({
          collectors: expect.objectContaining({
            screen: expect.objectContaining({
              enabled: true,
              authorized: true,
              permission: "screenRecording"
            })
          }),
          permissions: expect.objectContaining({
            screenRecording: expect.objectContaining({
              status: "granted"
            })
          })
        }),
        traceSummary: expect.objectContaining({
          contextEventSummaries: expect.arrayContaining([
            "trace-1"
          ])
        })
      })
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("plan_capabilities", {
      input: expect.objectContaining({
        options: expect.objectContaining({
          allowedNetworkSearch: false
        })
      })
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("plan_capabilities", {
      input: expect.objectContaining({
        options: expect.objectContaining({
          allowedNetworkSearch: false,
          allowedInstall: false
        })
      })
    });
    expect(screen.getAllByText(/网络搜索未授权/).length).toBeGreaterThan(0);
    const generateCall = vi
      .mocked(invoke)
      .mock.calls.find(([command]) => command === "generate_skill");
    expect(JSON.stringify(generateCall?.[1])).not.toContain("agent-direct-test-token");
    expect(JSON.stringify(generateCall?.[1])).not.toContain("\"apiKey\"");
  });

  it("生成能力计划前调用真实能力发现并复用发现到的本机工具", async () => {
    mockGeneratedSkill();
    const baseInvoke = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "plan_capabilities") {
        return Promise.reject(new Error("force TypeScript fallback"));
      }
      if (command === "discover_capabilities") {
        return Promise.resolve({
          resources: [
            {
              name: "npm",
              kind: "sdk",
              source: "PATH:npm",
              version: "10.8.1",
              trustLevel: "high",
              permissionNeeds: [],
              risks: ["PATH binary trust depends on local machine integrity."],
              authorizationState: "not_required",
              verification: "npm --version completed within timeout"
            }
          ],
          warnings: []
        });
      }
      return baseInvoke ? baseInvoke(command, args) : mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "运行 npm test 并生成技能" }
    });
    await generateSkillFromUploadWithFallbackConfirmation();

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("discover_capabilities", {
        taskRelatedCommands: expect.arrayContaining(["npm"])
      });
    });
    const generateCall = vi
      .mocked(invoke)
      .mock.calls.find(([command]) => command === "generate_skill");
    expect(generateCall?.[1]).toEqual({
      input: expect.objectContaining({
        capabilityPlan: expect.objectContaining({
          candidates: expect.arrayContaining([
            expect.objectContaining({
              kind: "reuse",
              title: expect.stringContaining("npm"),
              source: "PATH:npm",
              version: "10.8.1",
              selected: true
            })
          ]),
          summary: expect.stringContaining("真实发现")
        })
      })
    });
    const generatedPlan = (generateCall?.[1] as {
      input?: { capabilityPlan?: { candidates?: Array<{ kind?: string }>; summary?: string } };
    })?.input?.capabilityPlan;
    expect(generatedPlan?.candidates?.some((candidate) => candidate.kind === "install")).toBe(false);
    expect(generatedPlan?.summary).toContain("未授权网络搜索");
  });

  it("确认后仅本次能力计划启用网络搜索授权", async () => {
    mockGeneratedSkill();
    await renderApp();

    const file = new File(["video"], "network-search-demo.mov", {
      type: "video/quicktime"
    });
    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });
    await confirmStartAnalysis();
    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "允许本次网络搜索" }));
    expect(await screen.findByRole("heading", { name: "确认启用网络搜索" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));

    fireEvent.click(screen.getByRole("button", { name: "生成技能包" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("plan_capabilities", {
        input: expect.objectContaining({
          options: expect.objectContaining({
            allowedNetworkSearch: true,
            allowedInstall: false
          })
        })
      });
    });
    expect(await screen.findByText("已授权，Python 网络搜索工具可用。")).toBeInTheDocument();
  });

  it("fallback 能力计划必须确认后才继续生成技能", async () => {
    mockGeneratedSkill();
    const baseInvoke = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "plan_capabilities") {
        return Promise.resolve({
          capabilityPlan: {
            id: "capability-plan-fallback",
            taskModelId: "task-1",
            taskGoal: "整理浏览器资料并生成摘要",
            createdAt: "2026-06-01T00:03:00.000Z",
            candidates: [
              {
                id: "fallback-reuse-local",
                kind: "reuse",
                title: "本机摘要脚本",
                source: "PATH:summary-tool",
                selected: true,
                trustLevel: "medium",
                version: "unknown",
                permissionNeeds: [],
                risks: ["fallback 计划未经过完整 Agent 能力发现。"],
                authorizationState: "not_required",
                verification: "人工确认 fallback 计划后再生成技能",
                reason: "Python core 使用 fallback 计划。"
              }
            ],
            selectedCandidateId: "fallback-reuse-local",
            summary: "已使用 fallback 能力计划。"
          },
          reportPath: "/tmp/mimic/local-recording-session/capability-report.json",
          report: {
            status: "degraded",
            agentMode: "deterministic-fallback",
            fallbackUsed: true,
            fallbackReason: "DeepAgent 调用失败，已使用确定性 fallback。"
          }
        });
      }
      return baseInvoke ? baseInvoke(command, args) : mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    const file = new File(["video"], "task12-demo.mov", {
      type: "video/quicktime"
    });
    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });
    await confirmStartAnalysis();
    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成技能包" }));

    expect(
      await screen.findByRole("heading", { name: "确认使用降级能力计划" })
    ).toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.map(([called]) => called)).not.toContain(
      "generate_skill"
    );

    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));
    expect(await screen.findByRole("tree", { name: "技能包文件树" })).toBeInTheDocument();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("generate_skill", {
      input: expect.objectContaining({
        capabilityPlan: expect.objectContaining({
          id: "capability-plan-fallback",
          summary: "已使用 fallback 能力计划。"
        })
      })
    });
  });

  it("discovery failure is visible in the generated capability plan summary", async () => {
    mockGeneratedSkill();
    const baseInvoke = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "plan_capabilities") {
        return Promise.reject(new Error("force TypeScript fallback"));
      }
      if (command === "discover_capabilities") {
        return Promise.reject(
          new Error(
            "failed to read /Users/henry/code/personal/mimic/.codex/mcp.json"
          )
        );
      }
      return baseInvoke ? baseInvoke(command, args) : mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    await generateSkillFromUploadWithFallbackConfirmation();

    const generateCall = vi
      .mocked(invoke)
      .mock.calls.find(([command]) => command === "generate_skill");
    expect(generateCall?.[1]).toEqual({
      input: expect.objectContaining({
        capabilityPlan: expect.objectContaining({
          summary: expect.stringContaining("能力发现失败")
        })
      })
    });
    const planSummary = (generateCall?.[1] as {
      input?: { capabilityPlan?: { summary?: string } };
    })?.input?.capabilityPlan?.summary ?? "";
    expect(planSummary).toContain("降级");
    expect(planSummary).not.toContain("/Users/");
    expect(planSummary).not.toContain("henry/code/personal/mimic");
    expect(screen.getAllByText(/能力发现失败/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\/Users\//)).not.toBeInTheDocument();
  });

  it("能力计划里的建议安装只打开确认面板，不会直接执行外部安装", async () => {
    mockGeneratedSkill();
    const baseInvoke = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "plan_capabilities") {
        return mockPythonCapabilityPlanWithDemoInstall(args);
      }
      if (command === "execute_tool_installation") {
        return Promise.resolve({
          id: "record-plan-demo-tool",
          planId: "install-demo-tool",
          status: "succeeded",
          command: "npm install --global demo-tool@1.2.3",
          exitCode: 0,
          stdout: "installed",
          stderr: "",
          failureReason: null,
          installedPath: "global npm prefix",
          rollback: ["npm uninstall --global demo-tool"],
          reviewRequired: false,
          recordPath: "/managed/sessions/local-recording-session/tool-installation-records/install-demo-tool.json",
          createdAt: "2026-06-01T00:00:00.000Z"
        });
      }
      return baseInvoke ? baseInvoke(command, args) : mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    await generateSkillFromUpload();

    fireEvent.click(screen.getByRole("button", { name: "准备安装 demo-tool" }));

    expect(screen.getByRole("heading", { name: "确认安装外部工具" })).toBeInTheDocument();
    expect(screen.getByText("来源：npm:demo-tool")).toBeInTheDocument();
    expect(screen.getByText("版本：1.2.3")).toBeInTheDocument();
    expect(screen.getByText("校验方式：npm registry integrity metadata")).toBeInTheDocument();
    expect(screen.getByText("拟执行命令：npm install --global demo-tool@1.2.3")).toBeInTheDocument();
    expect(screen.getByText("写入位置：global npm prefix")).toBeInTheDocument();
    expect(screen.getByText("卸载建议：npm uninstall --global demo-tool")).toBeInTheDocument();
    expect(screen.getByText(/回滚建议：npm uninstall --global demo-tool/)).toBeInTheDocument();
    expect(screen.getByText(/会安装 npm 全局可执行文件/)).toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.map(([called]) => called)).not.toContain(
      "execute_tool_installation"
    );

    fireEvent.click(screen.getByRole("button", { name: /确认执行/ }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("execute_tool_installation", {
        input: expect.objectContaining({
          userConfirmed: true,
          dryRun: false,
          plan: expect.objectContaining({
            kind: "npm",
            source: "npm:demo-tool",
            version: "1.2.3",
            command: {
              program: "npm",
              args: ["install", "--global", "demo-tool@1.2.3"]
            }
          })
        })
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("外部工具安装完成：global npm prefix");
  });

  it("adapter 生成写入确认后调用受管写入 command，并提示审查和验证", async () => {
    mockGeneratedSkill();
    const baseInvoke = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "plan_capabilities") {
        return Promise.reject(new Error("force TypeScript fallback"));
      }
      if (command === "execute_tool_installation") {
        return Promise.resolve({
          id: "record-adapter",
          planId: "generate-adapter-local-recording-session",
          status: "succeeded",
          command: "write adapter adapters/generated-adapter.ts",
          exitCode: null,
          stdout: "adapter written",
          stderr: "",
          failureReason: null,
          installedPath: "/managed/sessions/local-recording-session/adapters/generated-adapter.ts",
          rollback: ["删除 adapters/generated-adapter.ts 后重新生成。"],
          reviewRequired: true,
          recordPath: "/managed/sessions/local-recording-session/tool-installation-records/generate-adapter-local-recording-session.json",
          createdAt: "2026-06-01T00:00:00.000Z"
        });
      }
      return baseInvoke ? baseInvoke(command, args) : mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    await generateSkillFromUploadWithFallbackConfirmation();

    fireEvent.click(screen.getByRole("button", { name: "生成 adapter" }));

    expect(screen.getByRole("heading", { name: "确认生成 adapter" })).toBeInTheDocument();
    expect(screen.getByText("写入位置：adapters/generated-adapter.ts")).toBeInTheDocument();
    expect(screen.getByText(/不会自动执行生成代码/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("execute_tool_installation", {
        input: expect.objectContaining({
          userConfirmed: true,
          plan: expect.objectContaining({
            kind: "customAdapter",
            adapter: expect.objectContaining({
              relativePath: "adapters/generated-adapter.ts"
            })
          })
        })
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("adapter 已写入，等待审查或验证");
  });

  it("外部工具执行返回 failed record 时展示失败原因和回滚建议", async () => {
    mockGeneratedSkill();
    const baseInvoke = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "plan_capabilities") {
        return mockPythonCapabilityPlanWithDemoInstall(args);
      }
      if (command === "execute_tool_installation") {
        return Promise.resolve({
          id: "record-plan-demo-tool-failed",
          planId: "install-demo-tool",
          status: "failed",
          command: "npm install --global demo-tool@1.2.3",
          exitCode: null,
          stdout: "",
          stderr: "installer program npm was not found on PATH",
          failureReason: "installer program npm was not found on PATH",
          installedPath: "global npm prefix",
          rollback: ["npm uninstall --global demo-tool"],
          reviewRequired: false,
          recordPath: "/managed/sessions/local-recording-session/tool-installation-records/record-plan-demo-tool-failed.json",
          createdAt: "2026-06-01T00:00:00.000Z"
        });
      }
      return baseInvoke ? baseInvoke(command, args) : mockNativeVideoInvoke(command, args);
    });

    await renderApp();
    await generateSkillFromUpload();

    fireEvent.click(screen.getByRole("button", { name: "准备安装 demo-tool" }));
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        "外部工具安装失败：installer program npm was not found on PATH"
      );
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "回滚建议：npm uninstall --global demo-tool"
    );
  });

  it("生成失败但返回半成品文件时自动展示结构检查失败", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "generate_skill") {
        return Promise.resolve({
          skillPackageDir: "/tmp/mimic/local-recording-session/skill-package/broken-skill",
          reportPath: "/tmp/mimic/local-recording-session/generation-report.json",
          files: [
            {
              path: "references/task-model.json",
              bytes: 20,
              contentPreview: "{}"
            }
          ],
          report: {
            status: "failed",
            files: [
              {
                path: "references/task-model.json",
                bytes: 20,
                contentPreview: "{}"
              }
            ],
            checks: [
              {
                name: "skill_frontmatter",
                status: "failed",
                message: "missing skill file"
              }
            ],
            inputSummary: ["Task model: 未命名任务"],
            suggestions: ["重新生成技能包。"],
            failureStage: "generation",
            errorMessage: "missing SKILL.md",
            agentRequest: {
              agent: "anthropic",
              requiredSkill: "skill-creator",
              runtimeNote: "Python Agent 编排层请求 Anthropic skill-creator。",
              summary: ["使用 Anthropic skill-creator 技能创建/更新技能。"]
            }
          }
        });
      }
      if (command === "plan_capabilities") {
        const input = (args as {
          input?: { sessionId?: string; taskModel?: { id?: string; goal?: string } };
        })?.input;
        const goal = input?.taskModel?.goal ?? "未命名任务";
        return Promise.resolve({
          capabilityPlan: {
            id: `plan-${input?.sessionId ?? "session"}`,
            taskModelId: input?.taskModel?.id ?? "task-local-recording-session",
            taskGoal: goal,
            createdAt: "2026-06-01T00:03:00.000Z",
            candidates: [
              {
                id: "candidate-python-core",
                kind: "reuse",
                title: "Python core capability",
                source: "python-core",
                trustLevel: "high",
                permissionNeeds: [],
                risks: [],
                verification: ["capability-plan.json"],
                selected: true,
                authorizationState: "not_required"
              }
            ],
            selectedCandidateId: "candidate-python-core",
            summary: `Python core 已生成能力计划：${goal}`
          },
          reportPath: `/tmp/mimic/${input?.sessionId ?? "session"}/capability-plan-report.json`,
          report: {
            status: "succeeded",
            agentMode: "deepagent",
            fallbackUsed: false
          }
        });
      }
      return mockNativeVideoInvoke(command, args);
    });

    await renderApp();

    const file = new File(["video"], "broken-demo.mov", {
      type: "video/quicktime"
    });
    fireEvent.change(screen.getByLabelText("上传视频"), {
      target: { files: [file] }
    });
    await confirmStartAnalysis();

    expect(await screen.findByRole("heading", { name: "分析结果" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成技能包" }));

    expect(await screen.findByRole("tree", { name: "技能包文件树" })).toBeInTheDocument();
    expect(screen.getByText("生成失败")).toBeInTheDocument();
    expect(screen.getByText("基础验证失败")).toBeInTheDocument();
    expect(screen.getAllByText(/缺少 SKILL.md/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/缺少 references\/capability-plan.json/).length).toBeGreaterThan(0);
    expect(screen.getByText("结构检查未通过，因此没有进入外部命令执行阶段。")).toBeInTheDocument();
  });

  it("高影响技能操作需要确认，确认后才调用安装或打开目录命令", async () => {
    mockGeneratedSkill();
    await renderApp();
    await generateSkillFromUpload();

    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    expect(screen.getByRole("heading", { name: "确认打开技能目录" })).toBeInTheDocument();
    expect(screen.getByText(/本地目录/)).toBeInTheDocument();
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).not.toContain("open_skill_directory");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("status")).toHaveTextContent("已取消：打开技能目录。");

    expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("启用真实沙箱验证"));
    fireEvent.click(screen.getByRole("button", { name: "技能库" }));
    fireEvent.click(screen.getByRole("button", { name: "验证" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "安装到 Codex" }));
    expect(screen.getByRole("heading", { name: "确认安装到 Codex" })).toBeInTheDocument();
    expect(screen.getByText(/写入 Codex 的技能目录/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /确认执行/ }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("install_skill", {
        input: {
          sessionId: "local-recording-session",
          packageName: "demo-generated-skill",
          target: "codex"
        }
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("安装完成：/Users/demo/.codex/skills/demo-generated-skill");

    fireEvent.click(screen.getByRole("button", { name: "安装到 Claude Code" }));
    expect(screen.getByRole("heading", { name: "确认安装到 Claude Code" })).toBeInTheDocument();
    expect(screen.getByText(/写入 Claude Code 的技能目录/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("status")).toHaveTextContent("已取消：安装到 Claude Code。");

    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    expect(screen.getByRole("heading", { name: "确认导出技能包" })).toBeInTheDocument();
    expect(screen.getByText(/导出 demo-generated-skill 的技能包归档/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("export_skill_package", {
        sessionId: "local-recording-session",
        packageName: "demo-generated-skill"
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "导出完成：/tmp/mimic/exports/local-recording-session-demo-generated-skill.tar.gz"
    );
    fireEvent.click(screen.getByRole("button", { name: "打开导出目录" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("open_export_archive_directory", {
        sessionId: "local-recording-session",
        packageName: "demo-generated-skill"
      });
    });
    const openExportCall = vi
      .mocked(invoke)
      .mock.calls.find(([command]) => command === "open_export_archive_directory");
    expect(openExportCall?.[1]).not.toHaveProperty("path");
    expect(openExportCall?.[1]).not.toHaveProperty("directory");

    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("open_skill_directory", {
        sessionId: "local-recording-session",
        packageName: "demo-generated-skill"
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "已打开技能目录：/tmp/mimic/local-recording-session/skill-package/demo-generated-skill"
    );
    expect(screen.queryByRole("button", { name: "打开导出目录" })).not.toBeInTheDocument();
  });

  it("验证失败的半成品安装确认会显示明确风险，生成失败不开放普通安装", async () => {
    mockGeneratedSkill({ missingVerificationEntry: true });
    await renderApp();
    await generateSkillFromUpload();

    expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "验证" }));
    await waitFor(() => {
      expect(screen.getAllByText(/缺少 scripts\/ 或 tests\/ 中的最小验证入口/).length).toBeGreaterThan(0);
    });
    expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeDisabled();
    expect(screen.queryByRole("heading", { name: "确认安装到 Codex" })).not.toBeInTheDocument();
  });

  it("生成失败的半成品不开放普通安装入口", async () => {
    mockGeneratedSkill({ failed: true, missingVerificationEntry: true });
    await renderApp();
    await generateSkillFromUpload();

    expect(screen.getAllByText("生成失败").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "安装到 Codex" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "安装到 Claude Code" })).not.toBeInTheDocument();
  });

  it("确认打开目录后调用 open_skill_directory", async () => {
    mockGeneratedSkill();
    await renderApp();
    await generateSkillFromUpload();

    fireEvent.click(screen.getByRole("button", { name: "打开目录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("open_skill_directory", {
        sessionId: "local-recording-session",
        packageName: "demo-generated-skill"
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("已打开技能目录");
  });

  it("运行历史点击删除会话会出现确认，取消不会调用 delete_session", async () => {
    mockGeneratedSkill();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    fireEvent.click(screen.getByRole("button", { name: "删除会话" }));

    expect(screen.getByRole("heading", { name: "确认删除会话" })).toBeInTheDocument();
    expect(screen.getByText(/删除范围包括录屏、时间线、任务模型、能力计划、技能包、验证报告和模型输入缓存/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.getByRole("status")).toHaveTextContent("已取消：删除会话。");
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).not.toContain("delete_session");
  });

  it("确认删除会话后调用 delete_session 并显示结果", async () => {
    mockGeneratedSkill();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    fireEvent.click(screen.getByRole("button", { name: "删除会话" }));
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("delete_session", {
        sessionId: "local-recording-session"
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("会话已删除：local-recording-session");
    expect(screen.queryByText("local-recording-session")).not.toBeInTheDocument();
  });

  it("运行历史启动后展示多条受管 session 及主要产物摘要", async () => {
    mockHistoryInvoke();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));

    expect(await screen.findByText("history-session-a")).toBeInTheDocument();
    expect(screen.getByText("history-session-b")).toBeInTheDocument();
    expect(screen.getByText("整理浏览器研究资料")).toBeInTheDocument();
    expect(screen.getByText("生成会议纪要")).toBeInTheDocument();
    expect(screen.getByText("技能包：browser-research-skill")).toBeInTheDocument();
    expect(screen.getByText("技能包：meeting-notes-skill")).toBeInTheDocument();
    expect(screen.getAllByText(/时间线、任务模型、能力计划、技能包/)).toHaveLength(2);
  });

  it("运行历史使用分页命令加载更多并追加去重排序", async () => {
    const sessionNewer = historySession({
      id: "history-session-newer",
      goalDescription: "较新的分页会话",
      skillName: "newer-skill"
    });
    const sessionOlder = historySession({
      id: "history-session-older",
      goalDescription: "较旧的分页会话",
      skillName: "older-skill"
    });
    const sessionDuplicate = {
      ...sessionNewer,
      goalDescription: "重复项应被去重",
      updatedAt: "2026-06-01T00:10:00.000Z"
    };
    const sessionMiddle = historySession({
      id: "history-session-middle",
      goalDescription: "中间的分页会话",
      skillName: "middle-skill"
    });
    const initialFillers = Array.from({ length: 48 }, (_, index) => {
      const session = historySession({
        id: `history-session-filler-${index}`,
        goalDescription: `分页填充会话 ${index}`,
        skillName: `filler-skill-${index}`
      });
      session.updatedAt = "2026-05-31T00:00:00.000Z";
      return session;
    });
    sessionNewer.updatedAt = "2026-06-01T00:30:00.000Z";
    sessionOlder.updatedAt = "2026-06-01T00:00:00.000Z";
    sessionMiddle.updatedAt = "2026-06-01T00:20:00.000Z";

    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.reject(new Error("permissions unavailable"));
      }
      if (command === "list_sessions_page") {
        const { offset, limit } = args as { offset: number; limit: number };
        if (offset === 0) {
          expect(limit).toBe(50);
          return Promise.resolve([
            historyListEntry(sessionNewer, "newer-skill"),
            historyListEntry(sessionOlder, "older-skill"),
            ...initialFillers.map((session, index) =>
              historyListEntry(session, `filler-skill-${index}`)
            )
          ]);
        }
        if (offset === 50) {
          expect(limit).toBe(50);
          return Promise.resolve([
            historyListEntry(sessionDuplicate, "newer-skill"),
            historyListEntry(sessionMiddle, "middle-skill")
          ]);
        }
      }
      if (command === "list_sessions") {
        return Promise.resolve([]);
      }
      return Promise.reject(new Error("Tauri invoke is unavailable in tests"));
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-newer")).toBeInTheDocument();
    expect(screen.getByText("history-session-older")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));

    expect(await screen.findByText("history-session-middle")).toBeInTheDocument();
    const sessionHeadings = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(sessionHeadings.indexOf("history-session-newer")).toBeLessThan(
      sessionHeadings.indexOf("history-session-middle")
    );
    expect(sessionHeadings.indexOf("history-session-middle")).toBeLessThan(
      sessionHeadings.indexOf("history-session-older")
    );
    expect(screen.getAllByText("history-session-newer")).toHaveLength(1);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("list_sessions_page", {
      offset: 0,
      limit: 50
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("list_sessions_page", {
      offset: 50,
      limit: 50
    });
  });

  it("运行历史加载失败时显示错误而不是伪装为空历史", async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "check_permissions") {
        return Promise.reject(new Error("permissions unavailable"));
      }
      if (command === "list_sessions") {
        return Promise.reject(new Error("sessions root unavailable"));
      }
      return Promise.reject(new Error("Tauri invoke is unavailable in tests"));
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "历史加载失败：sessions root unavailable"
    );
  });

  it("连续打开历史 session 时较慢的旧请求不能覆盖较新的 session", async () => {
    const sessionA = historySession({
      id: "history-session-a",
      goalDescription: "整理浏览器研究资料",
      skillName: "browser-research-skill"
    });
    const sessionB = historySession({
      id: "history-session-b",
      goalDescription: "生成会议纪要",
      skillName: "meeting-notes-skill"
    });
    let resolveA: (value: unknown) => void = () => {};
    const slowA = new Promise((resolve) => {
      resolveA = resolve;
    });
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.reject(new Error("permissions unavailable"));
      }
      if (command === "list_sessions") {
        return Promise.resolve([
          historyListEntry(sessionA, "browser-research-skill"),
          historyListEntry(sessionB, "meeting-notes-skill")
        ]);
      }
      if (command === "load_session_artifacts") {
        const sessionId = (args as { sessionId: string }).sessionId;
        if (sessionId === "history-session-a") {
          return slowA;
        }
        return Promise.resolve(historyLoadedPayload(sessionB, "meeting-notes-skill"));
      }
      return Promise.reject(new Error("Tauri invoke is unavailable in tests"));
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-a")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开 history-session-a" }));
    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    fireEvent.click(screen.getByRole("button", { name: "打开 history-session-b" }));

    expect(await screen.findByText("name: meeting-notes-skill")).toBeInTheDocument();
    resolveA(historyLoadedPayload(sessionA, "browser-research-skill"));

    await waitFor(() => {
      expect(screen.getByText("name: meeting-notes-skill")).toBeInTheDocument();
    });
    expect(screen.queryByText("name: browser-research-skill")).not.toBeInTheDocument();
  });

  it("删除期间较慢的历史 load 返回后不能恢复已删除 session", async () => {
    const sessionA = historySession({
      id: "history-session-a",
      goalDescription: "整理浏览器研究资料",
      skillName: "browser-research-skill"
    });
    let resolveA: (value: unknown) => void = () => {};
    const slowA = new Promise((resolve) => {
      resolveA = resolve;
    });
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "check_permissions") {
        return Promise.reject(new Error("permissions unavailable"));
      }
      if (command === "list_sessions") {
        return Promise.resolve([historyListEntry(sessionA, "browser-research-skill")]);
      }
      if (command === "load_session_artifacts") {
        return slowA;
      }
      if (command === "delete_session") {
        return Promise.resolve(undefined);
      }
      return Promise.reject(new Error("Tauri invoke is unavailable in tests"));
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-a")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开 history-session-a" }));
    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    fireEvent.click(screen.getByRole("button", { name: "删除会话" }));
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));
    await waitFor(() => {
      expect(screen.queryByText("history-session-a")).not.toBeInTheDocument();
    });

    resolveA(historyLoadedPayload(sessionA, "browser-research-skill"));
    fireEvent.click(screen.getByRole("button", { name: "技能库" }));

    await waitFor(() => {
      expect(screen.queryByText("browser-research-skill")).not.toBeInTheDocument();
    });
    expect(screen.getByText("暂无已生成技能包。")).toBeInTheDocument();
  });

  it("可以打开历史 session 并查看其技能包、验证和重新生成", async () => {
    mockHistoryInvoke();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-b")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开 history-session-b" }));

    expect(await screen.findByRole("heading", { name: "技能库" })).toBeInTheDocument();
    expect(screen.getByText("已打开历史会话：history-session-b")).toBeInTheDocument();
    expect(screen.getByText("已选择审查后的任务模型：生成会议纪要")).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "SKILL.md" })).toBeInTheDocument();
    expect(screen.getByText("name: meeting-notes-skill")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "验证" }));
    await waitFor(() => {
      expect(
        screen.getAllByText("基础验证通过：结构和验证入口存在，未执行沙箱脚本。").length
      ).toBeGreaterThan(0);
    });
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("verify_skill", {
      input: {
        sessionId: "history-session-b",
        packageName: "meeting-notes-skill",
        mode: "basic",
        verificationModelConfig: expect.objectContaining({
          provider: "anthropic",
          model: "claude-skill-writer"
        })
      }
    });

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("generate_skill", {
        input: expect.objectContaining({
          sessionId: "history-session-b",
          taskModel: expect.objectContaining({
            goal: "生成会议纪要"
          })
        })
      });
    });
    expect(await screen.findByText("name: regenerated-skill")).toBeInTheDocument();
  });

  it("历史 session 缺少技能包时仍可基于任务模型和能力计划重新生成", async () => {
    mockHistoryInvoke();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-c")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开 history-session-c" }));

    expect(await screen.findByRole("heading", { name: "技能库" })).toBeInTheDocument();
    expect(screen.getByText(/历史会话缺少技能包或生成报告/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新生成技能包" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "重新生成技能包" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("generate_skill", {
        input: expect.objectContaining({
          sessionId: "history-session-c",
          taskModel: expect.objectContaining({
            goal: "缺失技能包但可重新生成"
          })
        })
      });
    });
    expect(await screen.findByText("name: regenerated-skill")).toBeInTheDocument();
  });

  it("删除历史 session 后从列表隐藏且不能再从应用入口打开", async () => {
    mockHistoryInvoke();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-a")).toBeInTheDocument();
    const sessionARow = screen.getByText("history-session-a").closest("article");
    expect(sessionARow).not.toBeNull();
    fireEvent.click(within(sessionARow as HTMLElement).getByRole("button", { name: "删除会话" }));
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("delete_session", {
        sessionId: "history-session-a"
      });
    });
    expect(screen.queryByText("history-session-a")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开 history-session-a" })).not.toBeInTheDocument();
    expect(screen.getByText("history-session-b")).toBeInTheDocument();
  });

  it("删除已打开的历史 session 后清理技能页入口和导出状态", async () => {
    mockHistoryInvoke();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    expect(await screen.findByText("history-session-b")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开 history-session-b" }));
    expect(await screen.findByText("name: meeting-notes-skill")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "运行历史" }));
    const sessionBRow = screen.getByText("history-session-b").closest("article");
    expect(sessionBRow).not.toBeNull();
    fireEvent.click(within(sessionBRow as HTMLElement).getByRole("button", { name: "删除会话" }));
    fireEvent.click(screen.getByRole("button", { name: "我接受风险，确认执行" }));

    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("delete_session", {
        sessionId: "history-session-b"
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "技能库" }));

    expect(screen.queryByText("meeting-notes-skill")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导出" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "安装到 Codex" })).not.toBeInTheDocument();
    expect(screen.getByText("暂无已生成技能包。")).toBeInTheDocument();
  });

  it("开启模型视频上传会直接保存配置", async () => {
    window.localStorage.setItem(
      "mimic.modelConfig",
      JSON.stringify({
        provider: "gemini",
        model: "gemini-2.5-flash",
        apiKey: "gemini-test-key",
        allowVideoUpload: false,
        allowContextUpload: false
      })
    );
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByLabelText("允许上传视频"));

    expect(screen.queryByRole("heading", { name: "确认上传视频到模型" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("允许上传视频")).toBeChecked();
    expect(window.localStorage.getItem("mimic.modelConfig")).toContain(
      '"allowVideoUpload":true'
    );
  });

  it("开启敏感上下文上传会直接保存配置", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText("模型供应商"), {
      target: { value: "anthropic" }
    });
    fireEvent.change(screen.getByLabelText("Endpoint"), {
      target: { value: "https://api.anthropic.com" }
    });
    fireEvent.click(screen.getByLabelText("允许上传上下文"));

    expect(
      screen.queryByRole("heading", { name: "确认上传敏感上下文到模型" })
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("允许上传上下文")).toBeChecked();
    expect(window.localStorage.getItem("mimic.modelConfig")).toContain("allowContextUpload");
  });

  it("模型上传和敏感上下文动作有可复用确认文案", async () => {
    const videoAction: PendingAction = {
      kind: "model-upload-video",
      createdAt: "2026-06-01T00:00:00.000Z"
    };
    const contextAction: PendingAction = {
      kind: "model-upload-context",
      createdAt: "2026-06-01T00:00:00.000Z"
    };

    expect(
      describePendingAction(videoAction, {
        modelProvider: "openai",
        modelEndpoint: "https://api.openai.com"
      })
    ).toMatchObject({
      title: "确认上传视频到模型",
      confirmLabel: "确认执行"
    });
    expect(
      describePendingAction(videoAction, {
        modelProvider: "openai",
        modelEndpoint: "https://api.openai.com"
      }).riskWarnings.join(" ")
    ).toContain("视频或关键帧可能包含屏幕内容");
    expect(
      describePendingAction(contextAction, {
        modelProvider: "anthropic",
        modelEndpoint: "https://api.anthropic.com"
      }).impact.join(" ")
    ).toContain("浏览器 URL、剪贴板、文件路径或辅助功能摘要");
  });

  it("分析中修改模型配置不会让会话卡在分析中", async () => {
    await renderApp();

    fireEvent.change(screen.getByLabelText("任务目标描述"), {
      target: { value: "整理浏览器资料" }
    });
    fireEvent.click(screen.getByRole("button", { name: "开始录屏" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "结束录制" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "结束录制" }));
    await confirmStartAnalysis();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText("Endpoint"), {
      target: { value: "https://models.example.test" }
    });
    fireEvent.click(screen.getByRole("button", { name: "录制会话" }));

    expect(await screen.findByText("任务目标：整理浏览器资料")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("分析中")).not.toBeInTheDocument();
    });
  });

  it("技能结果面板在传入回调时启用动作按钮", async () => {
    const onExport = vi.fn();

    render(
      <SkillResultPanel
        skillPackage={{
          id: "skill-1",
          name: "demo-skill",
          createdAt: "2026-06-01T00:00:00.000Z",
          files: [
            {
              path: "SKILL.md",
              content: "---\nname: demo-skill\ndescription: Demo\n---\n"
            }
          ],
          metadata: {}
        }}
        report={{
          id: "report-1",
          skillPackageId: "skill-1",
          status: "succeeded",
          createdAt: "2026-06-01T00:00:00.000Z",
          inputSummary: [],
          failureStage: null,
          files: ["SKILL.md"],
          checks: [],
          errorMessage: null,
          suggestions: [],
          agentRequest: {
            agent: "anthropic",
            requiredSkill: "skill-creator",
            runtimeNote: "runtime",
            summary: []
          }
        }}
        onExport={onExport}
      />
    );

    const exportButton = screen.getByRole("button", { name: "导出" });
    expect(exportButton).toBeEnabled();
    fireEvent.click(exportButton);
    expect(onExport).toHaveBeenCalledOnce();
  });

  it("技能结果面板展示验证失败原因和建议", async () => {
    render(
      <SkillResultPanel
        skillPackage={{
          id: "skill-1",
          name: "demo-skill",
          createdAt: "2026-06-01T00:00:00.000Z",
          files: [
            {
              path: "references/task-model.json",
              content: "{}"
            }
          ],
          metadata: {}
        }}
        report={{
          id: "report-1",
          skillPackageId: "skill-1",
          status: "failed",
          createdAt: "2026-06-01T00:00:00.000Z",
          inputSummary: [],
          failureStage: "generation",
          files: ["references/task-model.json"],
          checks: [],
          errorMessage: "生成失败",
          suggestions: ["重新生成技能包。"],
          runtime: {
            mode: "deterministic-preview",
            label: "本地预览/非真实 Agent runtime"
          },
          agentRequest: {
            agent: "anthropic",
            requiredSkill: "skill-creator",
            runtimeNote: "runtime",
            summary: []
          }
        }}
        verification={{
          id: "verification-1",
          status: "failed",
          mode: "basic",
          command: "结构验证和最小 dry-run 存在性检查（未执行外部命令）",
          testInput: ["SKILL.md frontmatter"],
          executionResult: {
            status: "not_run",
            summary: "结构检查未通过，因此没有进入外部命令执行阶段。",
            logs: ["失败：缺少 SKILL.md"]
          },
          checkedOutputs: ["references/task-model.json"],
          reportArtifacts: {
            jsonPath: "verification.json",
            markdownPath: "verification-report.md"
          },
          message: "结构检查失败：技能包还不能进入安装前验证。",
          errorMessage: "缺少 SKILL.md",
          suggestions: ["生成或恢复 SKILL.md 后重新验证。"],
          createdAt: "2026-06-01T00:00:00.000Z"
        }}
      />
    );

    expect(screen.getByText("基础验证失败")).toBeInTheDocument();
    expect(screen.getByText("本地预览/非真实 Agent runtime")).toBeInTheDocument();
    expect(screen.getByText("结构检查失败：技能包还不能进入安装前验证。")).toBeInTheDocument();
    expect(screen.getByText("缺少 SKILL.md")).toBeInTheDocument();
    expect(screen.getByText("失败：缺少 SKILL.md")).toBeInTheDocument();
    expect(screen.getByText("生成或恢复 SKILL.md 后重新验证。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "安装到 Codex" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "安装到 Claude Code" })).not.toBeInTheDocument();
  });

  it("技能结果面板区分真实沙盒 dry-run 失败", async () => {
    render(
      <SkillResultPanel
        skillPackage={{
          id: "skill-1",
          name: "demo-skill",
          createdAt: "2026-06-01T00:00:00.000Z",
          files: [
            {
              path: "SKILL.md",
              content: "---\nname: demo-skill\ndescription: Demo\n---\n"
            }
          ],
          metadata: {}
        }}
        report={{
          id: "report-1",
          skillPackageId: "skill-1",
          status: "succeeded",
          createdAt: "2026-06-01T00:00:00.000Z",
          inputSummary: [],
          failureStage: null,
          files: ["SKILL.md"],
          checks: [],
          errorMessage: null,
          suggestions: [],
          agentRequest: {
            agent: "anthropic",
            requiredSkill: "skill-creator",
            runtimeNote: "runtime",
            summary: []
          }
        }}
        verification={{
          id: "verification-1",
          status: "failed",
          command: "后端结构验证 + 隔离工作区 dry-run/fixture 验证",
          testInput: ["scripts/run.py --dry-run"],
          executionResult: {
            status: "failed",
            summary: "python3 scripts/run.py --dry-run 执行失败。",
            logs: ["退出码：7"],
            command: "python3 scripts/run.py --dry-run",
            exitCode: 7,
            stdout: "",
            stderr: "bad dry run",
            timedOut: false
          },
          checkedOutputs: ["scripts/run.py"],
          reportArtifacts: {
            jsonPath: "verification.json",
            markdownPath: "verification-report.md"
          },
          message: "沙盒验证失败：允许的 dry-run 命令未成功完成。",
          errorMessage: "验证命令退出码为 7。",
          suggestions: ["查看 stdout/stderr 后修复 dry-run 脚本，再重新验证。"],
          createdAt: "2026-06-01T00:00:00.000Z"
        }}
        onInstallCodex={vi.fn()}
      />
    );

    expect(screen.getByText("真实沙盒验证失败")).toBeInTheDocument();
    expect(screen.getByText("沙盒失败")).toBeInTheDocument();
    expect(screen.getByText("bad dry run")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "安装到 Codex" })).toBeDisabled();
  });
});
