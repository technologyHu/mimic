import {
  COLLECTOR_KEYS,
  SESSION_STATUSES,
  createDefaultCollectors,
  createSessionArtifacts,
  type CapabilityPlan,
  type CollectorStates,
  type RecordingSession,
  type SessionArtifacts,
  type SessionStatus,
  type SkillGenerationReport,
  type SkillPackage,
  type TaskModel,
  type TraceEvent,
  type VerificationResult
} from "./artifacts";

export type HistoryArtifactAvailability = {
  trace: boolean;
  taskModel: boolean;
  capabilityPlan: boolean;
  generationReport: boolean;
  skillPackage: {
    exists: boolean;
    name: string | null;
    path: string | null;
  };
  verification: boolean;
};

export type HistorySessionSummary = {
  session: RecordingSession;
  artifacts: HistoryArtifactAvailability;
  primaryArtifactLabels: string[];
};

export type LoadedHistorySession = {
  session: RecordingSession;
  traceEvents: TraceEvent[];
  taskModel: TaskModel | null;
  capabilityPlan: CapabilityPlan | null;
  skillPackage: SkillPackage | null;
  generationReport: SkillGenerationReport | null;
  verification: VerificationResult | null;
};

type RawHistorySessionSummary = {
  session: unknown;
  artifacts?: Partial<HistoryArtifactAvailability>;
};

type RawLoadedHistorySession = {
  session: unknown;
  traceEvents?: unknown;
  taskModel?: unknown;
  capabilityPlan?: unknown;
  skillPackage?: unknown;
  generationReport?: unknown;
  verification?: unknown;
};

export function createHistorySessionSummary(
  raw: RawHistorySessionSummary
): HistorySessionSummary {
  const session = normalizeRecordingSession(raw.session);
  const artifacts = normalizeArtifactAvailability(raw.artifacts, session);

  return {
    session,
    artifacts,
    primaryArtifactLabels: createPrimaryArtifactLabels(artifacts)
  };
}

export function createHistorySessionSummaries(rawEntries: unknown[]): HistorySessionSummary[] {
  return rawEntries
    .map((entry) => {
      if (!isRecord(entry)) {
        return null;
      }
      try {
        const summary = createHistorySessionSummary(entry as RawHistorySessionSummary);
        return summary.session.id.trim() ? summary : null;
      } catch {
        return null;
      }
    })
    .filter((summary): summary is HistorySessionSummary => Boolean(summary))
    .sort((left, right) =>
      right.session.updatedAt.localeCompare(left.session.updatedAt)
    );
}

export function createLoadedHistorySession(
  raw: RawLoadedHistorySession
): LoadedHistorySession {
  return {
    session: normalizeRecordingSession(raw.session),
    traceEvents: Array.isArray(raw.traceEvents)
      ? (raw.traceEvents as TraceEvent[]).map((event) => ({
          ...event,
          evidence: [...event.evidence]
        }))
      : [],
    taskModel: raw.taskModel ? (raw.taskModel as TaskModel) : null,
    capabilityPlan: raw.capabilityPlan ? (raw.capabilityPlan as CapabilityPlan) : null,
    skillPackage: raw.skillPackage ? normalizeSkillPackage(raw.skillPackage) : null,
    generationReport: raw.generationReport
      ? normalizeGenerationReport(raw.generationReport)
      : null,
    verification: raw.verification ? (raw.verification as VerificationResult) : null
  };
}

function normalizeRecordingSession(raw: unknown): RecordingSession {
  const value = isRecord(raw) ? raw : {};
  const id = nonEmptyStringOr(value.id, "");
  const createdAt = stringOr(value.createdAt, new Date(0).toISOString());
  const artifacts = normalizeSessionArtifacts(value.artifacts, id);

  return {
    id,
    status: normalizeStatus(value.status),
    createdAt,
    updatedAt: stringOr(value.updatedAt, createdAt),
    startedAt: nullableString(value.startedAt),
    endedAt: nullableString(value.endedAt),
    target: isRecord(value.target) ? (value.target as RecordingSession["target"]) : null,
    videoSource: isRecord(value.videoSource)
      ? (value.videoSource as RecordingSession["videoSource"])
      : null,
    goalDescription: stringOr(value.goalDescription, ""),
    modelConfigId: nullableString(value.modelConfigId),
    collectors: normalizeCollectors(value.collectors),
    artifacts,
    errorMessage: nullableString(value.errorMessage)
  };
}

function normalizeStatus(value: unknown): SessionStatus {
  return typeof value === "string" &&
    (SESSION_STATUSES as readonly string[]).includes(value)
    ? (value as SessionStatus)
    : "idle";
}

function normalizeCollectors(raw: unknown): CollectorStates {
  const collectors = createDefaultCollectors();
  if (!isRecord(raw)) {
    return collectors;
  }

  for (const key of COLLECTOR_KEYS) {
    const value = raw[key];
    if (!isRecord(value)) {
      continue;
    }
    collectors[key] = {
      enabled: typeof value.enabled === "boolean" ? value.enabled : collectors[key].enabled,
      authorized:
        typeof value.authorized === "boolean"
          ? value.authorized
          : collectors[key].authorized
    };
  }

  return collectors;
}

function normalizeSessionArtifacts(raw: unknown, sessionId: string): SessionArtifacts {
  const fallback = createSessionArtifacts(sessionId);
  if (!isRecord(raw)) {
    return fallback;
  }

  return {
    rootPath: stringOr(raw.rootPath, fallback.rootPath),
    sessionPath: stringOr(raw.sessionPath, fallback.sessionPath),
    videoPath: nullableString(raw.videoPath),
    contextEventsPath: nullableString(raw.contextEventsPath),
    keyframesPath: nullableString(raw.keyframesPath),
    ocrPath: nullableString(raw.ocrPath),
    tracePath: nullableString(raw.tracePath),
    taskModelPath: nullableString(raw.taskModelPath),
    capabilityPlanPath: nullableString(raw.capabilityPlanPath),
    generationReportPath: nullableString(raw.generationReportPath),
    skillPackagePath: nullableString(raw.skillPackagePath),
    verificationPath: nullableString(raw.verificationPath)
  };
}

function normalizeArtifactAvailability(
  raw: Partial<HistoryArtifactAvailability> | undefined,
  session: RecordingSession
): HistoryArtifactAvailability {
  return {
    trace: raw?.trace ?? Boolean(session.artifacts.tracePath),
    taskModel: raw?.taskModel ?? Boolean(session.artifacts.taskModelPath),
    capabilityPlan: raw?.capabilityPlan ?? Boolean(session.artifacts.capabilityPlanPath),
    generationReport:
      raw?.generationReport ?? Boolean(session.artifacts.generationReportPath),
    skillPackage: {
      exists:
        raw?.skillPackage?.exists ?? Boolean(session.artifacts.skillPackagePath),
      name: raw?.skillPackage?.name ?? inferNameFromPath(session.artifacts.skillPackagePath),
      path: raw?.skillPackage?.path ?? session.artifacts.skillPackagePath
    },
    verification: raw?.verification ?? Boolean(session.artifacts.verificationPath)
  };
}

function createPrimaryArtifactLabels(artifacts: HistoryArtifactAvailability): string[] {
  return [
    artifacts.trace ? "时间线" : null,
    artifacts.taskModel ? "任务模型" : null,
    artifacts.capabilityPlan ? "能力计划" : null,
    artifacts.skillPackage.exists ? "技能包" : null,
    artifacts.verification ? "验证报告" : null
  ].filter((label): label is string => Boolean(label));
}

function normalizeSkillPackage(raw: unknown): SkillPackage {
  const value = isRecord(raw) ? raw : {};
  return {
    id: stringOr(value.id, "history-skill"),
    name: stringOr(value.name, "history-skill"),
    createdAt: stringOr(value.createdAt, new Date(0).toISOString()),
    rootDir: nullableString(value.rootDir) ?? undefined,
    files: Array.isArray(value.files)
      ? value.files.map((file) => ({
          path: isRecord(file) ? stringOr(file.path, "unknown") : "unknown",
          content: isRecord(file) ? stringOr(file.content, "") : ""
        }))
      : [],
    metadata: isRecord(value.metadata) ? value.metadata : {}
  };
}

function normalizeGenerationReport(raw: unknown): SkillGenerationReport {
  const value = isRecord(raw) ? raw : {};
  return {
    id: stringOr(value.id, "history-generation-report"),
    skillPackageId: nullableString(value.skillPackageId),
    status: value.status === "failed" ? "failed" : "succeeded",
    createdAt: stringOr(value.createdAt, new Date(0).toISOString()),
    inputSummary: Array.isArray(value.inputSummary)
      ? (value.inputSummary as string[])
      : stringOr(value.inputSummary, ""),
    failureStage: nullableString(value.failureStage),
    files: Array.isArray(value.files) ? (value.files as string[]) : [],
    checks: Array.isArray(value.checks) ? (value.checks as string[]) : [],
    errorMessage: nullableString(value.errorMessage),
    suggestions: Array.isArray(value.suggestions) ? (value.suggestions as string[]) : [],
    runtime: isRecord(value.runtime)
      ? (value.runtime as SkillGenerationReport["runtime"])
      : undefined,
    stdoutSummary: nullableString(value.stdoutSummary),
    stderrSummary: nullableString(value.stderrSummary),
    agentRequest: isRecord(value.agentRequest)
      ? (value.agentRequest as SkillGenerationReport["agentRequest"])
      : undefined
  };
}

function inferNameFromPath(path: string | null): string | null {
  if (!path) {
    return null;
  }
  const segments = path.split(/[\\/]/).filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : null;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function nonEmptyStringOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
