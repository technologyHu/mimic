import { invoke } from "@tauri-apps/api/core";
import type {
  CapabilityPlan,
  ModelConfig,
  TaskModel,
  TraceEvent
} from "./artifacts";
import { createCapabilityPlan, type CapabilityResource } from "./capabilityPlan";
import type { PipelineProgressArtifact } from "../components/PipelineProgressPanel";
import { stripModelConfigSecretsForHost } from "../model/hostPayload";

export type CapabilityPlanReport = {
  status?: string;
  reportPath?: string;
  artifacts?: Record<string, unknown>;
  agentMode?: string | null;
  fallbackUsed?: boolean;
  fallbackReason?: string | null;
  degradationDetails?: Array<{ code?: string; message?: string; stage?: string; fallback?: string }>;
  degradations?: string[];
  failureStage?: string | null;
  errorMessage?: string | null;
  suggestions?: string[];
  createdAt?: string | null;
};

type PlanCapabilitiesInvokeResult = {
  capabilityPlan: CapabilityPlan;
  reportPath: string;
  report: CapabilityPlanReport;
};

export type PlanCapabilitiesResult = {
  plan: CapabilityPlan;
  report: CapabilityPlanReport;
  reportPath?: string;
  usedFallback: boolean;
};

export type CapabilityNetworkSearchStatus =
  | "enabled"
  | "pending_confirmation"
  | "disabled";

export type CapabilityNetworkSearchDescription = {
  status: CapabilityNetworkSearchStatus;
  allowedNetworkSearch: boolean;
  progressDetail: string;
  artifactValue: string;
};

export function describeCapabilityNetworkSearch(input: {
  authorized: boolean;
  confirmationPending: boolean;
}): CapabilityNetworkSearchDescription {
  if (input.authorized) {
    return {
      status: "enabled",
      allowedNetworkSearch: true,
      progressDetail: "网络搜索已授权；本轮会检索本机工具、已有技能和已授权网络资源。",
      artifactValue: "已授权，Python 网络搜索工具可用。"
    };
  }

  if (input.confirmationPending) {
    return {
      status: "pending_confirmation",
      allowedNetworkSearch: false,
      progressDetail: "网络搜索等待用户确认；确认前只读取本机工具、已有技能和用户已提供的候选信息。",
      artifactValue: "等待用户确认，未请求 Python 网络工具。"
    };
  }

  return {
    status: "disabled",
    allowedNetworkSearch: false,
    progressDetail: "网络搜索未授权；本轮只读取本机工具、已有技能和用户已提供的候选信息。",
    artifactValue: "未授权，未请求 Python 网络工具。"
  };
}

export async function planCapabilitiesWithPythonCore(input: {
  sessionId: string;
  taskModel: TaskModel;
  traceEvents: TraceEvent[];
  modelConfig: Record<string, unknown> | Omit<ModelConfig, "apiKey">;
  allowedNetworkSearch: boolean;
  allowedInstall: boolean;
}): Promise<PlanCapabilitiesResult> {
  const result = await invoke<PlanCapabilitiesInvokeResult>("plan_capabilities", {
    input: {
      sessionId: input.sessionId,
      taskModel: input.taskModel,
      traceEvents: input.traceEvents,
      options: {
        useAgent: true,
        allowedNetworkSearch: input.allowedNetworkSearch,
        allowedInstall: input.allowedInstall,
        modelConfig: stripModelConfigSecretsForHost(input.modelConfig)
      }
    }
  });

  return {
    plan: result.capabilityPlan,
    report: {
      ...result.report,
      reportPath: result.reportPath
    },
    reportPath: result.reportPath,
    usedFallback: Boolean(result.report.fallbackUsed)
  };
}

export function buildPlanCapabilitiesFallback(input: {
  taskModel: TaskModel;
  traceEvents: TraceEvent[];
  localTools: CapabilityResource[];
  existingSkills: CapabilityResource[];
  remoteSuggestions: CapabilityResource[];
  evidence: string[];
  error: unknown;
  createdAt: string;
}): PlanCapabilitiesResult {
  const errorMessage = toErrorMessage(input.error);
  const plan = createCapabilityPlan({
    taskModel: input.taskModel,
    traceEvents: input.traceEvents,
    localTools: input.localTools,
    existingSkills: input.existingSkills,
    remoteSuggestions: input.remoteSuggestions,
    allowedNetworkSearch: false,
    allowedInstall: false,
    requiresCredential: (input.taskModel.risks ?? []).some((risk) => /凭据|授权|api key/i.test(risk)),
    credentialHints: [],
    unsafeRules: [],
    blockedSources: [],
    modelEvidence: input.evidence,
    createdAt: input.createdAt
  });
  return {
    plan: {
      ...plan,
      summary: `${plan.summary} TypeScript fallback 已接管：Python core plan-capabilities 失败。`
    },
    usedFallback: true,
    report: {
      status: "degraded",
      agentMode: "typescript-fallback",
      fallbackUsed: true,
      fallbackReason: "Python core plan-capabilities failed; used TypeScript fallback",
      degradationDetails: [
        {
          code: "python_core_plan_failed",
          stage: "capability-planning",
          message: errorMessage,
          fallback: "typescript"
        }
      ],
      degradations: [`Python core plan-capabilities 失败，已使用 TypeScript fallback：${errorMessage}`],
      errorMessage,
      suggestions: ["检查 Python core plan-capabilities report 后重试能力计划生成。"]
    }
  };
}

export function createCapabilityPlanArtifacts(
  capabilityPlan: CapabilityPlan,
  report?: CapabilityPlanReport | null
): PipelineProgressArtifact[] {
  const artifacts: PipelineProgressArtifact[] = [
    { label: "能力计划摘要", value: capabilityPlan.summary },
    { label: "候选能力数量", value: String(capabilityPlan.candidates.length) },
    ...capabilityPlan.candidates.slice(0, 8).map((candidate, index) => ({
      label: `候选能力 ${index + 1}`,
      value: `${candidate.kind}: ${candidate.title}`
    }))
  ];
  if (report?.agentMode) {
    artifacts.push({ label: "能力计划 Agent", value: report.agentMode });
  }
  if (report?.fallbackUsed) {
    artifacts.push({
      label: "能力计划降级",
      value: report.fallbackReason ?? report.degradations?.[0] ?? "已使用 fallback 能力计划。"
    });
  }
  for (const detail of report?.degradationDetails ?? []) {
    artifacts.push({
      label: detail.code ? `降级详情 ${detail.code}` : "降级详情",
      value: detail.message ?? "未返回详情"
    });
  }
  return artifacts;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  return "未知错误";
}
