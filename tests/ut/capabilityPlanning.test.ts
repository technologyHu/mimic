import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPlanCapabilitiesFallback,
  createCapabilityPlanArtifacts,
  describeCapabilityNetworkSearch,
  planCapabilitiesWithPythonCore
} from "../../apps/desktop-ui/src/core/capabilityPlanning";
import type { CapabilityPlan, TaskModel } from "../../apps/desktop-ui/src/core/artifacts";

const task: TaskModel = {
  id: "task-1",
  goal: "Export a report",
  inputs: ["web app"],
  outputs: ["report"],
  preconditions: [],
  keyActions: ["export"],
  ignoredActions: [],
  risks: [],
  evidence: ["button text"],
  confidence: 0.8
};

const pythonPlan: CapabilityPlan = {
  id: "capability-plan-task-1",
  taskModelId: "task-1",
  taskGoal: "Export a report",
  createdAt: "2026-06-10T00:00:00.000Z",
  selectedCandidateId: "capability-1",
  summary: "Use Python core plan",
  candidates: [
    {
      id: "capability-1",
      kind: "reuse",
      title: "Use git",
      source: "local",
      selected: true,
      trustLevel: "high",
      version: "2.0",
      permissionNeeds: [],
      risks: [],
      authorizationState: "not_required",
      verification: "run git",
      reason: "available locally"
    }
  ]
};

describe("planCapabilitiesWithPythonCore", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("calls the Python core Tauri command and exposes fallback degradations", async () => {
    vi.mocked(invoke).mockResolvedValue({
      capabilityPlan: pythonPlan,
      reportPath: "/tmp/session/capability-plan-report.json",
      report: {
        status: "succeeded",
        agentMode: "deterministic-preview",
        fallbackUsed: true,
        fallbackReason: "capability-planning Agent failed; used deterministic fallback",
        degradations: ["capability-planning Agent failed: missing dependency"]
      }
    });

    const result = await planCapabilitiesWithPythonCore({
      sessionId: "session-1",
      taskModel: task,
      traceEvents: [],
      modelConfig: { provider: "openai", model: "gpt-test" },
      allowedNetworkSearch: true,
      allowedInstall: false
    });

    expect(invoke).toHaveBeenCalledWith("plan_capabilities", {
      input: expect.objectContaining({
        sessionId: "session-1",
        taskModel: task,
        options: expect.objectContaining({
          useAgent: true,
          allowedNetworkSearch: true,
          allowedInstall: false,
          modelConfig: { provider: "openai", model: "gpt-test" }
        })
      })
    });
    expect(result.plan).toEqual(pythonPlan);
    expect(result.usedFallback).toBe(true);
    expect(createCapabilityPlanArtifacts(result.plan, result.report)).toContainEqual({
      label: "能力计划降级",
      value: "capability-planning Agent failed; used deterministic fallback"
    });
  });

  it("strips API keys before invoking the Tauri capability planning command", async () => {
    vi.mocked(invoke).mockResolvedValue({
      capabilityPlan: pythonPlan,
      reportPath: "/tmp/session/capability-plan-report.json",
      report: { status: "succeeded" }
    });

    await planCapabilitiesWithPythonCore({
      sessionId: "session-1",
      taskModel: task,
      traceEvents: [],
      modelConfig: {
        provider: "anthropic",
        model: "claude-test",
        apiKeyRef: "mimic://agent-model-config/api-key",
        apiKey: "agent-direct-test-token"
      },
      allowedNetworkSearch: false,
      allowedInstall: false
    });

    expect(JSON.stringify(vi.mocked(invoke).mock.calls[0]?.[1])).not.toContain(
      "agent-direct-test-token"
    );
    expect(JSON.stringify(vi.mocked(invoke).mock.calls[0]?.[1])).not.toContain(
      "\"apiKey\""
    );
  });

  it("returns an explicitly degraded TS fallback plan when Python core fails", () => {
    const result = buildPlanCapabilitiesFallback({
      taskModel: task,
      traceEvents: [],
      localTools: [],
      existingSkills: [],
      remoteSuggestions: [],
      evidence: ["能力发现失败"],
      error: new Error("Python core unavailable"),
      createdAt: "2026-06-10T00:00:00.000Z"
    });

    expect(result.usedFallback).toBe(true);
    expect(result.report.status).toBe("degraded");
    expect(result.report.fallbackUsed).toBe(true);
    expect(result.report.errorMessage).toContain("Python core unavailable");
    expect(result.plan.summary).toContain("TypeScript fallback");
  });
});

describe("describeCapabilityNetworkSearch", () => {
  it("distinguishes enabled, pending confirmation, and disabled network search states", () => {
    expect(
      describeCapabilityNetworkSearch({
        authorized: true,
        confirmationPending: false
      })
    ).toMatchObject({
      status: "enabled",
      allowedNetworkSearch: true,
      artifactValue: "已授权，Python 网络搜索工具可用。"
    });

    expect(
      describeCapabilityNetworkSearch({
        authorized: false,
        confirmationPending: true
      })
    ).toMatchObject({
      status: "pending_confirmation",
      allowedNetworkSearch: false,
      artifactValue: "等待用户确认，未请求 Python 网络工具。"
    });

    expect(
      describeCapabilityNetworkSearch({
        authorized: false,
        confirmationPending: false
      })
    ).toMatchObject({
      status: "disabled",
      allowedNetworkSearch: false,
      artifactValue: "未授权，未请求 Python 网络工具。"
    });
  });
});
