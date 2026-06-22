export const SESSION_STATUSES = [
  "idle",
  "recording",
  "captured",
  "analyzing",
  "ready",
  "verification_failed",
  "failed"
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const COLLECTOR_KEYS = [
  "screen",
  "accessibility",
  "window-title",
  "browser-url",
  "file-event",
  "clipboard",
  "terminal"
] as const;

export type CollectorKey = (typeof COLLECTOR_KEYS)[number];

export const CAPABILITY_KINDS = [
  "reuse",
  "install",
  "generate",
  "authorize",
  "reject"
] as const;

export type CollectorState = {
  enabled: boolean;
  authorized: boolean;
};

export type CollectorStates = Record<CollectorKey, CollectorState>;

export type CaptureTarget = {
  kind: "display" | "window";
  displayId?: string;
  windowId?: string;
  appBundleId?: string;
  title?: string;
};

export type VideoSource =
  | { kind: "recording"; recordingPath: string }
  | {
      kind: "upload";
      originalPath: string;
      importedPath: string;
      importedAt: string;
    };

export const ARTIFACT_FILENAMES = {
  session: "session.json",
  video: "source-video.mov",
  contextEvents: "context-events.jsonl",
  keyframes: "keyframes/",
  ocr: "ocr.json",
  trace: "trace.json",
  taskModel: "task-model.json",
  videoAnalysisReport: "video-analysis-report.json",
  capabilityPlan: "capability-plan.json",
  generationReport: "generation-report.json",
  skillPackage: "skill-package/",
  verification: "verification.json"
} as const;

export type SessionArtifacts = {
  rootPath: string;
  sessionPath: string;
  videoPath: string | null;
  contextEventsPath: string | null;
  keyframesPath: string | null;
  ocrPath: string | null;
  tracePath: string | null;
  taskModelPath: string | null;
  capabilityPlanPath: string | null;
  generationReportPath: string | null;
  skillPackagePath: string | null;
  verificationPath: string | null;
};

export type RecordingSession = {
  id: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  target: CaptureTarget | null;
  videoSource: VideoSource | null;
  goalDescription: string;
  modelConfigId: string | null;
  collectors: CollectorStates;
  artifacts: SessionArtifacts;
  errorMessage: string | null;
};

export type ContextEventSource =
  | "accessibility"
  | "browser-url"
  | "file-event"
  | "clipboard"
  | "terminal"
  | "screen"
  | "window-title";

export type Sensitivity = "normal" | "sensitive" | "secret";

export type ContextEvent = {
  id: string;
  timestampMs: number;
  source: ContextEventSource;
  summary: string;
  payload: Record<string, unknown>;
  sensitivity: Sensitivity;
};

export type TraceEventKind =
  | "video-frame"
  | "ocr"
  | "command"
  | "url"
  | "file"
  | "clipboard"
  | "input"
  | "window"
  | "window-change"
  | "context"
  | "user-note";

export type TraceEvidence = {
  source: ContextEventSource | "video" | "ocr";
  eventId?: string;
  framePath?: string;
  summary: string;
};

export type TraceEvent = {
  id: string;
  timestampMs: number;
  kind: TraceEventKind;
  summary: string;
  evidence: TraceEvidence[];
  sensitivity: Sensitivity;
};

export type ModelProvider =
  | "openai"
  | "anthropic"
  | "gemini"
  | "glm"
  | "qwen"
  | "local"
  | "custom";

export type ModelConfig = {
  id: string;
  provider: ModelProvider;
  model: string;
  endpoint?: string;
  apiKey?: string;
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  maxVideoSeconds: number;
  frameSampleRate: number;
  allowVideoUpload: boolean;
  allowContextUpload: boolean;
};

export type TaskModel = {
  id: string;
  goal: string;
  inputs: string[];
  outputs: string[];
  preconditions: string[];
  keyActions: string[];
  workflow?: Array<
    | string
    | {
        stepId?: string;
        title: string;
        intent?: string;
        evidenceRefs?: string[];
        candidateAutomationSurface?: string;
        requiresUserConfirmation?: boolean;
      }
  >;
  ignoredActions: string[];
  risks?: string[];
  evidence: string[];
  confidence: number;
};

export type VideoAnalysisReportStatus = "succeeded" | "failed" | "degraded";

export type VideoAnalysisReport = {
  status: VideoAnalysisReportStatus | string;
  failureStage?: string | null;
  errorMessage?: string | null;
  artifacts?: {
    tracePath?: string | null;
    taskModelPath?: string | null;
    videoAnalysisReportPath?: string | null;
    [key: string]: unknown;
  };
  stdoutSummary?: string | null;
  stderrSummary?: string | null;
  suggestions?: string[];
  durationMs?: number;
  commandLabel?: string;
  [key: string]: unknown;
};

export type CapabilityKind = (typeof CAPABILITY_KINDS)[number];

export type TrustLevel = "high" | "medium" | "low";

export type AuthorizationState =
  | "not_required"
  | "required"
  | "granted"
  | "denied";

export type CapabilityCandidate = {
  id: string;
  kind: CapabilityKind;
  title: string;
  source: string;
  selected: boolean;
  trustLevel: TrustLevel;
  version: string;
  permissionNeeds: string[];
  risks: string[];
  authorizationState: AuthorizationState;
  verification: string;
  reason: string;
};

export type CapabilityPlan = {
  id: string;
  taskModelId: string;
  taskGoal: string;
  createdAt: string;
  candidates: CapabilityCandidate[];
  selectedCandidateId: string | null;
  summary: string;
};

export type ToolInstallKind =
  | "brew"
  | "npm"
  | "pip"
  | "uv"
  | "cargo"
  | "customAdapter";

export type ToolCommandPlan = {
  program: string;
  args: string[];
};

export type ToolInstallationPlan = {
  id: string;
  sessionId: string;
  name: string;
  kind: ToolInstallKind;
  source: string;
  version: string;
  checksum?: string | null;
  checksumDescription: string;
  command?: ToolCommandPlan | null;
  writeLocations: string[];
  uninstall: string;
  risks: string[];
  rollback: string[];
  adapter?: {
    relativePath: string;
    content: string;
  } | null;
};

export type ToolInstallationRecord = {
  id: string;
  planId: string;
  status: "preview" | "running" | "succeeded" | "failed" | string;
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  failureReason: string | null;
  installedPath: string;
  rollback: string[];
  reviewRequired: boolean;
  recordPath: string;
  createdAt: string;
};

export type SkillFile = {
  path: string;
  content: string;
};

export type SkillPackage = {
  id: string;
  name: string;
  createdAt: string;
  rootDir?: string;
  files: SkillFile[];
  metadata: Record<string, unknown>;
};

export type SkillGenerationStatus = "pending" | "running" | "succeeded" | "failed";

export type SkillGenerationReport = {
  id: string;
  skillPackageId: string | null;
  status: SkillGenerationStatus;
  createdAt: string;
  inputSummary: string | string[];
  failureStage: string | null;
  files: string[] | SkillFile[];
  checks: string[] | { name: string; status: "passed" | "failed"; message: string }[];
  errorMessage: string | null;
  suggestions: string[];
  runtime?: {
    mode?: string;
    label?: string;
    command?: string[];
    timeoutSeconds?: number;
    requiredSkill?: string;
    configured?: boolean;
  } | null;
  stdoutSummary?: string | null;
  stderrSummary?: string | null;
  agentRequest?: {
    agent: string;
    requiredSkill: string;
    runtimeNote: string;
    summary: string[];
    prompt?: string;
  };
};

export type VerificationMode = "basic" | "sandbox";
export type VerificationStatus = "pending" | "running" | "passed" | "failed";

export type VerificationResult = {
  id: string;
  status: VerificationStatus;
  mode: VerificationMode;
  verificationModelConfig?: ModelConfig | Record<string, unknown> | null;
  command: string;
  testInput: string[];
  executionResult: {
    status: "not_run" | "passed" | "failed";
    summary: string;
    logs: string[];
    command?: string | null;
    exitCode?: number | null;
    stdout?: string;
    stderr?: string;
    timedOut?: boolean;
  };
  checkedOutputs: string[];
  reportArtifacts: {
    jsonPath: string;
    markdownPath: string;
  };
  message: string;
  errorMessage: string | null;
  suggestions: string[];
  createdAt: string;
};

export type PendingActionKind =
  | "codex"
  | "claude"
  | "open-directory"
  | "export"
  | "delete-session"
  | "start-analysis"
  | "model-upload-video"
  | "model-upload-context"
  | "tool-installation"
  | "capability-network-search"
  | "capability-plan-fallback";

export type PendingAction = {
  kind: PendingActionKind;
  createdAt: string;
  skillPackageId?: string;
  sourceDir?: string;
  targetRoot?: string;
  sessionId?: string;
  sessionRootPath?: string;
  toolInstallationPlan?: ToolInstallationPlan;
  fallbackReason?: string;
};

export type ConfirmedAction = {
  kind: PendingActionKind;
  confirmedAt: string;
  skillPackageId?: string;
  sessionId?: string;
  riskAccepted: boolean;
};

export type CreateEmptySessionInput = {
  id: string;
  createdAt: string;
  target?: CaptureTarget | null;
  videoSource?: VideoSource | null;
  goalDescription?: string;
  collectors?: Partial<CollectorStates>;
};

export type CreateSessionArtifactsOptions = {
  basePath?: string;
  includePendingPaths?: boolean;
};

export type CreateSkillPackageInput = {
  id: string;
  name: string;
  createdAt: string;
  rootDir?: string;
  files: SkillFile[];
  metadata?: Record<string, unknown>;
};

export type CreateTaskModelInput = {
  id: string;
  goal: string;
  confidence: number;
  inputs?: string[];
  outputs?: string[];
  preconditions?: string[];
  keyActions?: string[];
  ignoredActions?: string[];
  risks?: string[];
  evidence?: string[];
};

export function createDefaultCollectors(
  overrides: Partial<CollectorStates> = {}
): CollectorStates {
  return COLLECTOR_KEYS.reduce((states, key) => {
    states[key] = {
      enabled: overrides[key]?.enabled ?? key === "screen",
      authorized: overrides[key]?.authorized ?? false
    };
    return states;
  }, {} as CollectorStates);
}

export function createSessionArtifacts(
  sessionId: string,
  options: CreateSessionArtifactsOptions = {}
): SessionArtifacts {
  assertSafeSessionId(sessionId);

  const basePath = options.basePath ?? "sessions";
  assertSafeRelativeBasePath(basePath);
  const rootPath = `${basePath}/${sessionId}`;
  const pendingPath = (filename: string): string | null =>
    options.includePendingPaths ? `${rootPath}/${filename}` : null;

  return {
    rootPath,
    sessionPath: `${rootPath}/${ARTIFACT_FILENAMES.session}`,
    videoPath: pendingPath(ARTIFACT_FILENAMES.video),
    contextEventsPath: pendingPath(ARTIFACT_FILENAMES.contextEvents),
    keyframesPath: pendingPath(ARTIFACT_FILENAMES.keyframes),
    ocrPath: pendingPath(ARTIFACT_FILENAMES.ocr),
    tracePath: pendingPath(ARTIFACT_FILENAMES.trace),
    taskModelPath: pendingPath(ARTIFACT_FILENAMES.taskModel),
    capabilityPlanPath: pendingPath(ARTIFACT_FILENAMES.capabilityPlan),
    generationReportPath: pendingPath(ARTIFACT_FILENAMES.generationReport),
    skillPackagePath: pendingPath(ARTIFACT_FILENAMES.skillPackage),
    verificationPath: pendingPath(ARTIFACT_FILENAMES.verification)
  };
}

export function createEmptySession(input: CreateEmptySessionInput): RecordingSession {
  const collectors = createDefaultCollectors(input.collectors);

  return {
    id: input.id,
    status: "idle",
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    startedAt: null,
    endedAt: null,
    target: input.target ?? null,
    videoSource: input.videoSource ?? null,
    goalDescription: input.goalDescription ?? "",
    modelConfigId: null,
    collectors,
    artifacts: createSessionArtifacts(input.id),
    errorMessage: null
  };
}

export function createDefaultModelConfig(
  overrides: Partial<ModelConfig> = {}
): ModelConfig {
  const provider = overrides.provider ?? "local";
  return {
    id: overrides.id ?? "default-model",
    provider,
    model: overrides.model ?? defaultModelForProvider(provider),
    endpoint: overrides.endpoint,
    apiKey: overrides.apiKey,
    temperature: overrides.temperature,
    topP: overrides.topP,
    maxOutputTokens: overrides.maxOutputTokens,
    maxVideoSeconds: overrides.maxVideoSeconds ?? 600,
    frameSampleRate: overrides.frameSampleRate ?? 1,
    allowVideoUpload: overrides.allowVideoUpload ?? false,
    allowContextUpload: overrides.allowContextUpload ?? false
  };
}

function defaultModelForProvider(provider: ModelProvider): string {
  switch (provider) {
    case "anthropic":
      return "claude-3-5-sonnet-latest";
    case "gemini":
      return "gemini-2.5-flash";
    case "glm":
      return "glm-4.6v";
    case "qwen":
      return "qwen-vl-max-latest";
    default:
      return "gpt-4.1";
  }
}

export function createTraceEvent(input: TraceEvent): TraceEvent {
  return {
    ...input,
    evidence: input.evidence.map((evidence) => ({ ...evidence }))
  };
}

export function createTaskModel(input: CreateTaskModelInput): TaskModel {
  assertConfidence(input.confidence);

  const task: TaskModel = {
    id: input.id,
    goal: input.goal,
    inputs: [...(input.inputs ?? [])],
    outputs: [...(input.outputs ?? [])],
    preconditions: [...(input.preconditions ?? [])],
    keyActions: [...(input.keyActions ?? [])],
    ignoredActions: [...(input.ignoredActions ?? [])],
    evidence: [...(input.evidence ?? [])],
    confidence: input.confidence
  };

  if (input.risks !== undefined) {
    task.risks = [...input.risks];
  }

  return task;
}

export function createSkillPackage(input: CreateSkillPackageInput): SkillPackage {
  for (const file of input.files) {
    assertRelativeSkillFilePath(file.path);
  }

  return {
    id: input.id,
    name: input.name,
    createdAt: input.createdAt,
    rootDir: input.rootDir,
    files: input.files.map((file) => ({ ...file })),
    metadata: { ...(input.metadata ?? {}) }
  };
}

export function assertConfidence(confidence: number): asserts confidence is number {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error("TaskModel confidence must be a number between 0 and 1.");
  }
}

export function assertRelativeSkillFilePath(path: string): asserts path is string {
  if (!isSafeRelativePath(path)) {
    throw new Error("SkillPackage files must use safe relative paths.");
  }
}

export function assertSafeSessionId(sessionId: string): asserts sessionId is string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(sessionId)) {
    throw new Error("Session id must be a safe directory name.");
  }
}

export function assertSafeRelativeBasePath(path: string): asserts path is string {
  if (!isSafeRelativePath(path)) {
    throw new Error("Artifact base path must be a safe relative path.");
  }
}

function isSafeRelativePath(path: string): boolean {
  const normalized = path.trim();
  if (normalized.length === 0 || normalized !== path || isAbsolutePath(normalized)) {
    return false;
  }
  if (normalized.includes("\\")) {
    return false;
  }

  const segments = normalized.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function isAbsolutePath(path: string): boolean {
  return (
    path.startsWith("/") ||
    path.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/.test(path)
  );
}
