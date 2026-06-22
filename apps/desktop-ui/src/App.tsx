import { useEffect, useReducer, useRef, useState, type Dispatch } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./styles.css";
import { ActionConfirmationPanel } from "./components/ActionConfirmationPanel";
import { AnalysisReview } from "./components/AnalysisReview";
import { ModelSettingsPanel } from "./components/ModelSettingsPanel";
import { PermissionCenter } from "./components/PermissionCenter";
import {
  PipelineProgressPanel,
  type PipelineProgressArtifact,
  type PipelineProgressStep,
  type PipelineProgressStatus
} from "./components/PipelineProgressPanel";
import { RecordingWorkspace } from "./components/RecordingWorkspace";
import { RunHistory } from "./components/RunHistory";
import { SaveVideoDialog } from "./components/SaveVideoDialog";
import { SkillResultPanel } from "./components/SkillResultPanel";
import { VideoAnalysisPickerDialog } from "./components/VideoAnalysisPickerDialog";
import { VideoLibraryPanel } from "./components/VideoLibraryPanel";
import {
  createSkillPackage,
  createDefaultModelConfig,
  type CaptureTarget,
  type CapabilityPlan,
  type ConfirmedAction,
  type ContextEvent,
  type CollectorKey,
  type ModelConfig,
  type PendingAction,
  type PendingActionKind,
  type RecordingSession,
  type SkillGenerationReport,
  type SkillPackage,
  type TaskModel,
  type ToolInstallationPlan,
  type ToolInstallationRecord,
  type TraceEvent,
  type VideoAnalysisReport,
  type VerificationMode,
  type VerificationResult
} from "./core/artifacts";
import {
  createManagedVideoAsset,
  getPathFileName,
  normalizeVideoDisplayName,
  type ManagedVideoAsset
} from "./core/videoAssets";
import {
  createHistorySessionSummaries,
  createLoadedHistorySession,
  type HistorySessionSummary
} from "./core/historyStore";
import { describePendingAction } from "./core/actionConfirmations";
import type { CapabilityResource } from "./core/capabilityPlan";
import {
  buildPlanCapabilitiesFallback,
  createCapabilityPlanArtifacts,
  describeCapabilityNetworkSearch,
  planCapabilitiesWithPythonCore
} from "./core/capabilityPlanning";
import { buildTrace, PipelineError, type Observation } from "./core/pipeline";
import { testModelConnection } from "./model/providers";
import { mergeModelConfig, normalizeModelConfig, parseModelConfigFile } from "./model/config";
import { modelConfigForPythonHost } from "./model/hostPayload";
import {
  COLLECTOR_PERMISSION_KEYS,
  createInitialSessionState,
  sessionReducer,
  type PermissionKey,
  type PermissionStates
} from "./core/sessionStore";
import { verifySkillPackage } from "./core/verification";
import {
  checkNativePermissions
} from "./native/permissions";

type View = "recording" | "permissions" | "skills" | "history";

type ProgressStepPatch = {
  status?: PipelineProgressStatus;
  detail?: string;
  artifacts?: PipelineProgressArtifact[];
};

type ModelConnectionStatus = {
  state: "idle" | "testing" | "success" | "failed";
  message: string;
};

type PendingRecordingSave = {
  session: RecordingSession;
  recordingPath: string;
  defaultName: string;
  createdAt: string;
  contextEvents: ContextEvent[];
};

type PendingFallbackGeneration = {
  task: TaskModel;
  capabilityPlan: CapabilityPlan;
  sessionId: string;
  authorizationSummary: Record<string, unknown>;
  agentModelConfig: ModelConfig;
  requestId: number;
  reason: string;
};

const NAV_ITEMS: { label: string; view: View }[] = [
  { label: "录制会话", view: "recording" },
  { label: "设置", view: "permissions" },
  { label: "技能库", view: "skills" },
  { label: "运行历史", view: "history" }
];

const DEFAULT_CAPTURE_TARGET = {
  kind: "display" as const,
  displayId: "main-display",
  title: "整个屏幕"
};
const DEFAULT_MODEL_CONFIG = createDefaultModelConfig({
  provider: "gemini",
  model: "gemini-2.5-flash",
  allowVideoUpload: true,
  allowContextUpload: false
});
const DEFAULT_AGENT_MODEL_CONFIG = createDefaultModelConfig({
  id: "default-agent-model",
  provider: "anthropic",
  model: "claude-skill-writer",
  allowVideoUpload: false,
  allowContextUpload: false
});
const DEFAULT_SKILL_VERIFICATION_MODEL_CONFIG = createDefaultModelConfig({
  id: "default-skill-verification-model",
  provider: "anthropic",
  model: "claude-skill-verifier",
  allowVideoUpload: false,
  allowContextUpload: false
});
const MODEL_CONFIG_STORAGE_KEY = "mimic.modelConfig";
const AGENT_MODEL_CONFIG_STORAGE_KEY = "mimic.agentModelConfig";
const SKILL_VERIFICATION_MODEL_CONFIG_STORAGE_KEY = "mimic.skillVerificationModelConfig";
const USE_AGENT_MODEL_FOR_VERIFICATION_STORAGE_KEY = "mimic.useAgentModelForVerification";
const VERIFICATION_MODE_STORAGE_KEY = "mimic.verificationMode";
const MODEL_SECRET_REFS = {
  model: "mimic://model-config/api-key",
  agent: "mimic://agent-model-config/api-key",
  verification: "mimic://skill-verification-model-config/api-key"
} as const;
const DEFAULT_TASK_GOAL = "未命名任务";
const CODEX_INSTALL_TARGET_LABEL = "~/.codex/skills";
const CLAUDE_INSTALL_TARGET_LABEL = "~/.claude/skills";
const START_RECORDING_TIMEOUT_MS = 12_000;
const ANALYSIS_AUTO_CONFIRM_SECONDS = 60;
const HISTORY_PAGE_SIZE = 50;
const SCREEN_RECORDING_MANUAL_NOTICE =
  "无法开始录屏。请确认系统设置 > 隐私与安全性 > 屏幕录制中已经手动允许 Mimic，然后重启 Mimic 再点击开始录屏；如果暂时不想处理授权，也可以先上传已有视频继续分析。";

function rootSessionId(sessionId: string): string {
  return sessionId.replace(/(?:-(?:retry|next)-\d+)+$/, "");
}

function createNow() {
  return new Date().toISOString();
}

function loadStoredModelConfig(): { modelConfig: ModelConfig; error: string | null } {
  try {
    const rawModelConfig = window.localStorage.getItem(MODEL_CONFIG_STORAGE_KEY);
    if (!rawModelConfig) {
      return { modelConfig: DEFAULT_MODEL_CONFIG, error: null };
    }
    const modelConfig = normalizeModelConfig(JSON.parse(rawModelConfig));
    migrateStoredModelSecret(MODEL_CONFIG_STORAGE_KEY, modelConfig, MODEL_SECRET_REFS.model);
    return { modelConfig, error: null };
  } catch (error) {
    return {
      modelConfig: DEFAULT_MODEL_CONFIG,
      error: `配置不可用：${error instanceof Error ? error.message : String(error)}`
    };
  }
}

function saveStoredModelConfig(modelConfig: ModelConfig) {
  const normalized = normalizeModelConfig(modelConfig);
  void registerModelSecret(MODEL_SECRET_REFS.model, normalized.apiKey).catch(() => undefined);
  window.localStorage.setItem(
    MODEL_CONFIG_STORAGE_KEY,
    JSON.stringify(modelConfigForPersistentStorage(normalized, MODEL_SECRET_REFS.model))
  );
}

function loadStoredAgentModelConfig(): { modelConfig: ModelConfig; error: string | null } {
  try {
    const rawModelConfig = window.localStorage.getItem(AGENT_MODEL_CONFIG_STORAGE_KEY);
    if (!rawModelConfig) {
      return { modelConfig: DEFAULT_AGENT_MODEL_CONFIG, error: null };
    }
    const modelConfig = normalizeModelConfig(JSON.parse(rawModelConfig));
    migrateStoredModelSecret(
      AGENT_MODEL_CONFIG_STORAGE_KEY,
      modelConfig,
      MODEL_SECRET_REFS.agent
    );
    return { modelConfig, error: null };
  } catch (error) {
    return {
      modelConfig: DEFAULT_AGENT_MODEL_CONFIG,
      error: `Skill 生成模型配置不可用：${
        error instanceof Error ? error.message : String(error)
      }`
    };
  }
}

function saveStoredAgentModelConfig(modelConfig: ModelConfig) {
  const normalized = normalizeModelConfig(modelConfig);
  void registerModelSecret(MODEL_SECRET_REFS.agent, normalized.apiKey).catch(() => undefined);
  window.localStorage.setItem(
    AGENT_MODEL_CONFIG_STORAGE_KEY,
    JSON.stringify(modelConfigForPersistentStorage(normalized, MODEL_SECRET_REFS.agent))
  );
}

function loadStoredSkillVerificationModelConfig(): { modelConfig: ModelConfig; error: string | null } {
  try {
    const rawModelConfig = window.localStorage.getItem(
      SKILL_VERIFICATION_MODEL_CONFIG_STORAGE_KEY
    );
    if (!rawModelConfig) {
      return { modelConfig: DEFAULT_SKILL_VERIFICATION_MODEL_CONFIG, error: null };
    }
    const modelConfig = normalizeModelConfig(JSON.parse(rawModelConfig));
    migrateStoredModelSecret(
      SKILL_VERIFICATION_MODEL_CONFIG_STORAGE_KEY,
      modelConfig,
      MODEL_SECRET_REFS.verification
    );
    return { modelConfig, error: null };
  } catch (error) {
    return {
      modelConfig: DEFAULT_SKILL_VERIFICATION_MODEL_CONFIG,
      error: `Skill 验证模型配置不可用：${
        error instanceof Error ? error.message : String(error)
      }`
    };
  }
}

function saveStoredSkillVerificationModelConfig(modelConfig: ModelConfig) {
  const normalized = normalizeModelConfig(modelConfig);
  void registerModelSecret(MODEL_SECRET_REFS.verification, normalized.apiKey).catch(
    () => undefined
  );
  window.localStorage.setItem(
    SKILL_VERIFICATION_MODEL_CONFIG_STORAGE_KEY,
    JSON.stringify(modelConfigForPersistentStorage(normalized, MODEL_SECRET_REFS.verification))
  );
}

async function registerModelSecret(apiKeyRef: string, apiKey: string | undefined) {
  const trimmed = apiKey?.trim();
  await invoke("register_model_secret", { apiKeyRef, apiKey: trimmed ?? "" });
}

function modelConfigForPersistentStorage(modelConfig: ModelConfig, apiKeyRef: string) {
  const { apiKey: _apiKey, ...safeConfig } = modelConfig;
  return {
    ...safeConfig,
    ...(modelConfig.apiKey?.trim() ? { apiKeyRef } : {})
  };
}

function migrateStoredModelSecret(
  storageKey: string,
  modelConfig: ModelConfig,
  apiKeyRef: string
) {
  if (!modelConfig.apiKey?.trim()) {
    return;
  }
  void registerModelSecret(apiKeyRef, modelConfig.apiKey).catch(() => undefined);
  window.localStorage.setItem(
    storageKey,
    JSON.stringify(modelConfigForPersistentStorage(modelConfig, apiKeyRef))
  );
}

function loadStoredUseAgentModelForVerification(): boolean {
  return window.localStorage.getItem(USE_AGENT_MODEL_FOR_VERIFICATION_STORAGE_KEY) !== "false";
}

function loadStoredVerificationMode(): VerificationMode {
  const rawMode = window.localStorage.getItem(VERIFICATION_MODE_STORAGE_KEY);
  return rawMode === "sandbox" ? "sandbox" : "basic";
}

type RecordingCommandResult = {
  sessionId: string;
  status: string;
  videoPath?: string | null;
  message?: string | null;
};

type ContextCollectorSnapshotResult = {
  sessionId: string;
  contextEventsPath: string;
  events: ContextEvent[];
  startedCollectors: string[];
  skippedCollectors: { collector: string; reason: string }[];
};

type VideoAnalysisCommandResult = {
  sessionId: string;
  reportPath: string;
  report: VideoAnalysisReport;
  traceEvents: TraceEvent[];
  task: TaskModel;
};

type VideoAnalysisAgentEvent = {
  type: string;
  label: string;
  message: string;
  sessionId?: string;
  detail?: Record<string, unknown>;
};

type SavedRecordingVideoCommandResult = {
  sessionId: string;
  displayName: string;
  videoPath: string;
};

type CapabilityDiscoveryReport = {
  resources: CapabilityResource[];
  warnings?: string[];
};

async function startNativeRecording(input: {
  sessionId: string;
  target: RecordingSession["target"];
  onStarted: () => void | Promise<void>;
  onFailed: (message: string) => void;
}) {
  try {
    const result = await withTimeout(
      invoke<RecordingCommandResult>("start_recording_session", {
        input: {
          sessionId: input.sessionId,
          target: input.target
        }
      }),
      START_RECORDING_TIMEOUT_MS,
      "启动录屏超时：macOS 录屏服务无响应，请重启 Mimic 后再试；也可以先上传已有视频。"
    );
    if (result.status !== "recording" && result.status !== "running") {
      input.onFailed(
        result.message ?? "无法启动录屏：当前系统录屏能力不可用，请改用上传视频。"
      );
      return;
    }
    await input.onStarted();
  } catch (error) {
    input.onFailed(toUserError(error, "无法启动录屏：原生录屏命令不可用，请改用上传视频。"));
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  });
}

async function stopNativeRecording(input: {
  sessionId: string;
  onStopped: (recordingPath: string) => void;
  onFailed: (message: string) => void;
}) {
  try {
    const result = await invoke<RecordingCommandResult>("stop_recording_session", {
      sessionId: input.sessionId
    });
    if (!result.videoPath || result.status === "native-unavailable" || result.status === "failed") {
      input.onFailed(
        result.message ??
          "录屏停止失败：系统录屏能力不可用，未生成可分析的视频文件。"
      );
      return;
    }
    input.onStopped(result.videoPath);
  } catch (error) {
    input.onFailed(toUserError(error, "录屏停止失败：未生成可分析的视频文件。"));
  }
}

async function importNativeVideo(input: {
  sessionId: string;
  browserFile?: File;
  onImported: (paths: { originalPath: string; importedPath: string }) => void;
  onFailed: (message: string) => void;
}) {
  const selectedPath = await resolveUploadSourcePath(input.browserFile);
  if (!selectedPath) {
    input.onFailed(
      "无法获取视频的真实文件路径：请在 Mimic 桌面应用中使用原生文件选择器，或选择带 path 属性的 Tauri 文件。"
    );
    return;
  }

  try {
    const importedPath = await invoke<string>("import_video", {
      sessionId: input.sessionId,
      sourcePath: selectedPath
    });
    input.onImported({
      originalPath: selectedPath,
      importedPath
    });
  } catch (error) {
    input.onFailed(toUserError(error, "视频导入失败：请确认文件存在且格式为 mov、mp4、m4v 或 webm。"));
  }
}

async function snapshotNativeContextCollectors(input: {
  sessionId: string;
  phase: "start" | "stop" | "snapshot";
  collectors: RecordingSession["collectors"];
  fileEventDirectories: string[];
  terminalImportSummary: string | null;
  onEvent: (event: ContextEvent, contextEventsPath: string) => void;
  onDegraded: (message: string) => void;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const collectors = createCollectorCommandStates(
      input.collectors,
      input.fileEventDirectories[0] ?? "",
      input.terminalImportSummary ?? ""
    );
    const result = await invoke<ContextCollectorSnapshotResult>(
      "snapshot_context_collectors",
      {
        input: {
          sessionId: input.sessionId,
          phase: input.phase,
          collectors,
          fileEventDirectories: input.fileEventDirectories,
          ...(input.terminalImportSummary
            ? { terminalImportSummary: input.terminalImportSummary }
            : {})
        }
      }
    );
    for (const event of result.events) {
      input.onEvent(event, result.contextEventsPath);
    }
    const importantSkips = result.skippedCollectors.filter((skip) =>
      ["needs-directory", "needs-explicit-import", "not-authorized"].includes(skip.reason)
    );
    if (importantSkips.length > 0) {
      input.onDegraded(
        `部分上下文采集器未启动：${importantSkips
          .map((skip) => `${skip.collector}:${skip.reason}`)
          .join("，")}`
      );
    }
    return { ok: true };
  } catch (error) {
    const message = toUserError(error, "上下文采集器快照失败，录制流程已降级继续。");
    input.onDegraded(message);
    return { ok: false, message };
  }
}

async function analyzeNativeVideo(input: {
  session: RecordingSession;
  modelConfig: ModelConfig;
  contextEvents: ContextEvent[];
}): Promise<VideoAnalysisCommandResult> {
  const videoPath = getSessionVideoPath(input.session);
  if (!videoPath) {
    throw new Error("会话缺少可分析的视频路径。");
  }

  try {
    await registerModelSecret("mimic://model-config/api-key", input.modelConfig.apiKey);
    return await invoke<VideoAnalysisCommandResult>("analyze_video", {
      input: {
        sessionId: input.session.id,
        videoPath,
        videoSourceKind:
          input.session.videoSource?.kind === "upload" ? "upload" : "recording",
        goalDescription: input.session.goalDescription,
        modelConfig: modelConfigForPythonHost(
          input.modelConfig,
          "mimic://model-config/api-key"
        ),
        contextEvents: input.contextEvents
      }
    });
  } catch (error) {
    throw new Error(toUserError(error, "视频分析失败，无法生成任务模型。"));
  }
}

function extractTaskRelatedCommands(task: TaskModel) {
  const text = [
    task.goal,
    ...task.keyActions,
    ...task.inputs,
    ...task.outputs,
    ...task.evidence
  ].join(" ");
  const matches =
    text.match(/\b(node|npm|npx|pnpm|yarn|python3?|pip3?|uv|cargo|rustc|git|gh|curl|ffmpeg|magick|convert)\b/gi) ??
    [];
  return Array.from(new Set(matches.map((match) => match.toLowerCase())));
}

function splitDiscoveredResources(report: CapabilityDiscoveryReport | null) {
  const resources = report?.resources ?? [];
  return {
    localTools: resources.filter((resource) =>
      ["cli", "sdk", "mcp"].includes(resource.kind ?? "")
    ),
    existingSkills: resources.filter((resource) => resource.kind === "skill"),
    remoteSuggestions: resources.filter((resource) => resource.kind === "remote_suggestion")
  };
}

function validateVideoAnalysisModelConfig(config: ModelConfig) {
  if (config.provider === "local") {
    throw new PipelineError(
      "missing-model-config",
      "录制/上传视频理解必须使用真实视频理解模型，请选择 Gemini、GLM、Qwen 或其它真实 provider。"
    );
  }

  if (!config.apiKey?.trim()) {
    throw new PipelineError(
      "missing-model-config",
      "真实模型 provider 需要配置 API Key。"
    );
  }
}

async function discoverCapabilitiesForPlan(task: TaskModel): Promise<{
  resources: ReturnType<typeof splitDiscoveredResources>;
  evidence: string[];
}> {
  try {
    const report = await invoke<CapabilityDiscoveryReport>("discover_capabilities", {
      taskRelatedCommands: extractTaskRelatedCommands(task)
    });
    return {
      resources: splitDiscoveredResources(report),
      evidence: [
        ...(report.warnings ?? []).map((warning) => `能力发现降级：${warning}`),
        ...task.evidence
      ]
    };
  } catch (error) {
    return {
      resources: splitDiscoveredResources(null),
      evidence: [
        "能力发现失败，已降级为空本机资源。详情已隐藏以保护本机路径。",
        ...task.evidence
      ]
    };
  }
}

async function loadCaptureTargets(input: {
  onLoaded: (targets: CaptureTarget[], message: string | null) => void;
  onFailed: (message: string) => void;
}) {
  try {
    const targets = await invoke<CaptureTarget[]>("list_capture_targets");
    if (targets.length === 0) {
      input.onFailed("未获取到录制目标，已降级为整个屏幕。");
      return;
    }
    const hasWindowTargets = targets.some((target) => target.kind === "window");
    const degradation = hasWindowTargets
      ? null
      : "当前系统窗口枚举不可用，已降级为 display 录制目标。";
    input.onLoaded(targets, degradation);
  } catch (error) {
    input.onFailed(toUserError(error, "无法读取录制目标，已降级为整个屏幕。"));
  }
}

async function resolveUploadSourcePath(browserFile?: File): Promise<string | null> {
  if (!browserFile) {
    try {
      return await invoke<string | null>("select_video_file");
    } catch {
      return null;
    }
  }

  return readTauriFilePath(browserFile);
}

function readTauriFilePath(file: File): string | null {
  const path = (file as File & { path?: unknown }).path;
  return typeof path === "string" && path.trim().length > 0 ? path : null;
}

function toUserError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return fallback;
}

function isScreenRecordingFailure(message: string): boolean {
  return /screen recording 未授权|screen capture 未授权|屏幕录制未授权|未授权|not authorized|not authorised/i.test(
    message
  );
}

function shouldSyncPermissionToCollectorAuthorization(collector: CollectorKey): boolean {
  return collector !== "clipboard";
}

function createCollectorCommandStates(
  collectors: RecordingSession["collectors"],
  fileEventDirectory: string,
  terminalSummary: string
): RecordingSession["collectors"] {
  const nextCollectors = Object.fromEntries(
    Object.entries(collectors).map(([collector, state]) => [
      collector,
      { ...state }
    ])
  ) as RecordingSession["collectors"];
  if (
    nextCollectors["file-event"].enabled &&
    normalizeDirectoryInput(fileEventDirectory).length > 0
  ) {
    nextCollectors["file-event"] = {
      ...nextCollectors["file-event"],
      authorized: true
    };
  }
  if (nextCollectors.terminal.enabled && normalizeOptionalText(terminalSummary)) {
    nextCollectors.terminal = {
      ...nextCollectors.terminal,
      authorized: true
    };
  }
  return nextCollectors;
}

function normalizeDirectoryInput(value: string): string[] {
  const directory = value.trim();
  return directory.length > 0 ? [directory] : [];
}

function normalizeOptionalText(value: string): string | null {
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function activeFileEventDirectories(
  collectors: RecordingSession["collectors"],
  fileEventDirectory: string
): string[] {
  return collectors["file-event"].enabled
    ? normalizeDirectoryInput(fileEventDirectory)
    : [];
}

function activeTerminalSummary(
  collectors: RecordingSession["collectors"],
  terminalSummary: string
): string | null {
  return collectors.terminal.enabled ? normalizeOptionalText(terminalSummary) : null;
}

function mergeContextEvents(
  currentEvents: ContextEvent[],
  nextEvents: ContextEvent[]
): ContextEvent[] {
  const eventIds = new Set(currentEvents.map((event) => event.id));
  return [
    ...currentEvents,
    ...nextEvents.filter((event) => {
      if (eventIds.has(event.id)) {
        return false;
      }
      eventIds.add(event.id);
      return true;
    })
  ];
}

export default function App() {
  const [state, dispatch] = useReducer(
    sessionReducer,
    undefined,
    () => {
      const initialModelConfig = loadStoredModelConfig();
      return createInitialSessionState({
        sessionId: "local-recording-session",
        createdAt: createNow(),
        captureTarget: DEFAULT_CAPTURE_TARGET,
        modelConfig: initialModelConfig.modelConfig
      });
    }
  );
  const [goalDescription, setGoalDescription] = useState("");
  const [fileEventDirectory, setFileEventDirectory] = useState("");
  const [terminalSummary, setTerminalSummary] = useState("");
  const [view, setView] = useState<View>("recording");
  const [traceEvents, setTraceEvents] = useState<TraceEvent[]>([]);
  const [task, setTask] = useState<TaskModel | null>(null);
  const [analysisConfirmationStatus, setAnalysisConfirmationStatus] = useState<
    "pending" | "confirmed"
  >("confirmed");
  const [analysisConfirmationCountdown, setAnalysisConfirmationCountdown] = useState(0);
  const [analysisProgressSteps, setAnalysisProgressSteps] = useState<
    PipelineProgressStep[]
  >([]);
  const [skillProgressSteps, setSkillProgressSteps] = useState<PipelineProgressStep[]>(
    []
  );
  const [skillGenerationIntent, setSkillGenerationIntent] = useState<TaskModel | null>(
    null
  );
  const [skillPackagePreview, setSkillPackagePreview] = useState<SkillPackage | null>(null);
  const [skillGenerationReport, setSkillGenerationReport] =
    useState<SkillGenerationReport | null>(null);
  const [verificationResult, setVerificationResult] =
    useState<VerificationResult | null>(null);
  const [capabilityPlanPreview, setCapabilityPlanPreview] =
    useState<CapabilityPlan | null>(null);
  const [skillGenerationError, setSkillGenerationError] = useState<string | null>(null);
  const [historySessions, setHistorySessions] = useState<HistorySessionSummary[]>([]);
  const [historyLoadError, setHistoryLoadError] = useState<string | null>(null);
  const [historyPageOffset, setHistoryPageOffset] = useState(0);
  const [historyCanLoadMore, setHistoryCanLoadMore] = useState(false);
  const [historyIsLoadingMore, setHistoryIsLoadingMore] = useState(false);
  const [captureTargets, setCaptureTargets] = useState<CaptureTarget[]>([]);
  const [captureTargetMessage, setCaptureTargetMessage] = useState<string | null>(null);
  const [recordingCommandPending, setRecordingCommandPending] = useState<
    "starting" | "stopping" | null
  >(null);
  const [videoAssets, setVideoAssets] = useState<ManagedVideoAsset[]>([]);
  const [pendingRecordingSave, setPendingRecordingSave] =
    useState<PendingRecordingSave | null>(null);
  const [saveVideoName, setSaveVideoName] = useState("");
  const [analysisPickerOpen, setAnalysisPickerOpen] = useState(false);
  const [selectedVideoAssetId, setSelectedVideoAssetId] = useState<string | null>(
    null
  );
  const [permissionRefreshPending, setPermissionRefreshPending] = useState(false);
  const [activeSkillSessionId, setActiveSkillSessionId] = useState(state.currentSession.id);
  const [openedHistorySessionId, setOpenedHistorySessionId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [pendingFallbackGeneration, setPendingFallbackGeneration] =
    useState<PendingFallbackGeneration | null>(null);
  const [confirmedAction, setConfirmedAction] = useState<ConfirmedAction | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [retryFailureMessage, setRetryFailureMessage] = useState<string | null>(null);
  const [screenRecordingPermissionNotice, setScreenRecordingPermissionNotice] =
    useState<string | null>(null);
  const [permissionRefreshError, setPermissionRefreshError] = useState<string | null>(
    null
  );
  const [exportArchive, setExportArchive] = useState<{
    path: string;
    sessionId: string;
    packageName: string;
  } | null>(null);
  const [agentModelConfig, setAgentModelConfig] = useState(
    () => loadStoredAgentModelConfig().modelConfig
  );
  const [skillVerificationModelConfig, setSkillVerificationModelConfig] = useState(
    () => loadStoredSkillVerificationModelConfig().modelConfig
  );
  const [useAgentModelForVerification, setUseAgentModelForVerification] = useState(
    loadStoredUseAgentModelForVerification
  );
  const [modelConfigError, setModelConfigError] = useState(
    () => loadStoredModelConfig().error
  );
  const [agentModelConfigError, setAgentModelConfigError] = useState(
    () => loadStoredAgentModelConfig().error
  );
  const [skillVerificationModelConfigError, setSkillVerificationModelConfigError] = useState(
    () => loadStoredSkillVerificationModelConfig().error
  );
  const [verificationMode, setVerificationMode] = useState<VerificationMode>(
    loadStoredVerificationMode
  );
  const [modelConnectionStatuses, setModelConnectionStatuses] = useState<
    Record<ModelConfigPurpose, ModelConnectionStatus>
  >({
    "video-understanding": { state: "idle", message: "" },
    "skill-generation": { state: "idle", message: "" },
    "skill-verification": { state: "idle", message: "" }
  });
  const [capabilityNetworkSearchAuthorized, setCapabilityNetworkSearchAuthorized] = useState(false);
  const [deletedSessionIds, setDeletedSessionIds] = useState<string[]>([]);
  const analyzedSessionKeyRef = useRef<string | null>(null);
  const analysisRequestIdRef = useRef(0);
  const recordingRequestIdRef = useRef(0);
  const retrySessionCounterRef = useRef(0);
  const recordingCommandPendingRef = useRef<"starting" | "stopping" | null>(null);
  const skillGenerationRequestIdRef = useRef(0);
  const historyLoadRequestIdRef = useRef(0);
  const deletedSessionIdsRef = useRef<string[]>([]);
  const activeSkillSessionIdRef = useRef(activeSkillSessionId);
  const currentSessionIdRef = useRef(state.currentSession.id);
  const fileEventDirectoryRef = useRef(fileEventDirectory);
  const terminalSummaryRef = useRef(terminalSummary);
  const collectorsRef = useRef(state.currentSession.collectors);
  const pendingAnalysisModelConfigRef = useRef<ModelConfig | null>(null);
  const modelConfig = state.modelConfig ?? DEFAULT_MODEL_CONFIG;
  const effectiveSkillVerificationModelConfig = useAgentModelForVerification
    ? agentModelConfig
    : skillVerificationModelConfig;

  const resetFailedSessionForRetry = (
    message: string,
    options: { preserveAnalysisProgress?: boolean } = {}
  ) => {
    const failedSessionId = state.currentSession.id;
    retrySessionCounterRef.current += 1;
    const nextSessionId = `${rootSessionId(failedSessionId)}-retry-${retrySessionCounterRef.current}`;
    setRetryFailureMessage(message);
    setTraceEvents([]);
    setTask(null);
    clearAnalysisConfirmation();
    if (!options.preserveAnalysisProgress) {
      setAnalysisProgressSteps([]);
    }
    setSkillProgressSteps([]);
    setSkillGenerationIntent(null);
    setSkillPackagePreview(null);
    setSkillGenerationReport(null);
    setVerificationResult(null);
    setCapabilityPlanPreview(null);
    setSkillGenerationError(null);
    setOpenedHistorySessionId(null);
    setActiveSkillSessionId(nextSessionId);
    setPendingAction(null);
    setPendingFallbackGeneration(null);
    setConfirmedAction(null);
    setActionFeedback(null);
    setExportArchive(null);
    analyzedSessionKeyRef.current = null;
    skillGenerationRequestIdRef.current += 1;
    dispatch({
      type: "resetSessionForRetry",
      sessionId: nextSessionId,
      goalDescription,
      now: createNow()
    });
  };

  useEffect(() => {
    let cancelled = false;

    invoke<string | null>("load_model_config_file")
      .then((contents) => {
        if (cancelled || !contents) {
          return;
        }
        const fileConfig = parseModelConfigFile(contents);
        const mergedConfig = mergeModelConfig(modelConfig, fileConfig);
        saveStoredModelConfig(mergedConfig);
        dispatch({
          type: "setModelConfig",
          modelConfig: mergedConfig
        });
        setModelConfigError(null);
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setModelConfigError(
          `配置不可用：${error instanceof Error ? error.message : String(error)}`
        );
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    deletedSessionIdsRef.current = deletedSessionIds;
  }, [deletedSessionIds]);

  useEffect(() => {
    activeSkillSessionIdRef.current = activeSkillSessionId;
  }, [activeSkillSessionId]);

  useEffect(() => {
    currentSessionIdRef.current = state.currentSession.id;
  }, [state.currentSession.id]);

  useEffect(() => {
    let disposed = false;
    let disposeListener: (() => void) | null = null;

    listen<VideoAnalysisAgentEvent>("video-analysis-event", (event) => {
      const payload = event.payload;
      if (payload.sessionId && payload.sessionId !== currentSessionIdRef.current) {
        return;
      }
      setAnalysisProgressSteps((steps) =>
        appendAnalysisAgentEvent(steps, payload)
      );
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        disposeListener = unlisten;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      disposeListener?.();
    };
  }, []);

  useEffect(() => {
    recordingCommandPendingRef.current = recordingCommandPending;
  }, [recordingCommandPending]);

  useEffect(() => {
    if (analysisConfirmationStatus !== "pending") {
      return;
    }

    const interval = window.setInterval(() => {
      setAnalysisConfirmationCountdown((seconds) => {
        if (seconds <= 1) {
          setAnalysisConfirmationStatus("confirmed");
          return 0;
        }
        return seconds - 1;
      });
    }, 1000);

    return () => window.clearInterval(interval);
  }, [analysisConfirmationStatus]);

  function setRecordingPending(value: "starting" | "stopping" | null) {
    recordingCommandPendingRef.current = value;
    setRecordingCommandPending(value);
  }

  function updateAnalysisProgress(
    id: string,
    label: string,
    patch: ProgressStepPatch
  ) {
    setAnalysisProgressSteps((steps) => upsertProgressStep(steps, id, label, patch));
  }

  function updateSkillProgress(id: string, label: string, patch: ProgressStepPatch) {
    setSkillProgressSteps((steps) => upsertProgressStep(steps, id, label, patch));
  }

  function clearAnalysisConfirmation() {
    setAnalysisConfirmationStatus("confirmed");
    setAnalysisConfirmationCountdown(0);
  }

  function confirmAnalysisResult() {
    clearAnalysisConfirmation();
  }

  function continueSkillGenerationAfterCapabilityPlan(pending: PendingFallbackGeneration) {
    updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
      status: "running",
      detail: "正在请求 Python Agent 编排层使用 Anthropic skill-creator 生成技能。"
    });
    void generateSkillPreview(
      pending.task,
      pending.capabilityPlan,
      pending.sessionId,
      pending.authorizationSummary,
      pending.agentModelConfig
    )
      .then((preview) => {
        if (skillGenerationRequestIdRef.current !== pending.requestId) {
          return;
        }
        setSkillPackagePreview(preview.skillPackage);
        setSkillGenerationReport(preview.report);
        updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
          status: preview.report.status === "failed" ? "failed" : "done",
          detail: preview.report.errorMessage ?? `已生成 ${preview.skillPackage.name}。`,
          artifacts: createSkillGenerationArtifacts(preview.skillPackage, preview.report)
        });
        const verification = verifySkillPackage(preview.skillPackage, {
          createdAt: createNow()
        });
        setVerificationResult(verification);
        updateSkillProgress("skill-verification", "技能验证", {
          status: verification.status === "failed" ? "failed" : "done",
          detail: verification.message,
          artifacts: createVerificationArtifacts(verification)
        });
      })
      .catch((error) => {
        if (skillGenerationRequestIdRef.current !== pending.requestId) {
          return;
        }
        const errorMessage = describePipelineErrorForModel(
          error,
          "skill-generation",
          pending.agentModelConfig
        );
        setSkillGenerationError(errorMessage);
        updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
          status: "failed",
          detail: errorMessage
        });
      });
  }

  function confirmPendingAction(action: PendingAction) {
    const copy = describePendingAction(action, {
      skillPackage: skillPackagePreview,
      report: skillGenerationReport,
      verification: verificationResult,
      modelProvider: modelConfig.provider,
      modelEndpoint: modelConfig.endpoint
    });
    setConfirmedAction({
      kind: action.kind,
      skillPackageId: action.skillPackageId,
      confirmedAt: createNow(),
      riskAccepted: copy.riskWarnings.length > 0
    });
    if (action.kind === "capability-network-search") {
      setCapabilityNetworkSearchAuthorized(true);
      setPendingAction(null);
      setActionFeedback(copy.confirmedMessage);
      return;
    }
    if (action.kind === "capability-plan-fallback") {
      const pending = pendingFallbackGeneration;
      setPendingAction(null);
      setPendingFallbackGeneration(null);
      if (!pending) {
        setActionFeedback("继续生成失败：降级能力计划确认已过期，请重新生成能力计划。");
        return;
      }
      setActionFeedback(copy.confirmedMessage);
      continueSkillGenerationAfterCapabilityPlan(pending);
      return;
    }
    setPendingAction(null);
    if (!skillPackagePreview) {
      setActionFeedback("操作失败：当前技能包尚未生成。");
      return;
    }
    void performConfirmedSkillAction({
      action,
      skillPackage: skillPackagePreview,
      setActionFeedback,
      setExportArchive
    });
  }

  function cancelPendingAction(action: PendingAction) {
    const copy = describePendingAction(action, {
      skillPackage: skillPackagePreview,
      report: skillGenerationReport,
      verification: verificationResult,
      modelProvider: modelConfig.provider,
      modelEndpoint: modelConfig.endpoint
    });
    setActionFeedback(copy.cancelledMessage);
    setConfirmedAction(null);
    setPendingAction(null);
    if (action.kind === "capability-plan-fallback") {
      setPendingFallbackGeneration(null);
    }
    if (action.kind === "capability-network-search") {
      setCapabilityNetworkSearchAuthorized(false);
    }
  }

  function showModelConfigIssue(message: string) {
    setActionFeedback(`${message}请到设置页完成模型配置后再继续。`);
  }

  function requireConfiguredModel(
    purpose: ModelConfigPurpose,
    config: ModelConfig
  ): boolean {
    const issue = getModelConfigIssue(purpose, config);
    if (!issue) {
      return true;
    }
    showModelConfigIssue(issue);
    return false;
  }

  async function runModelConnectionCheck(
    purpose: ModelConfigPurpose,
    config: ModelConfig
  ) {
    setModelConnectionStatuses((statuses) => ({
      ...statuses,
      [purpose]: { state: "testing", message: "正在测试连接。" }
    }));
    try {
      const result = await testModelConnection(normalizeModelConfig(config));
      setModelConnectionStatuses((statuses) => ({
        ...statuses,
        [purpose]: {
          state: result.ok ? "success" : "failed",
          message: result.message
        }
      }));
    } catch (error) {
      setModelConnectionStatuses((statuses) => ({
        ...statuses,
        [purpose]: {
          state: "failed",
          message: describePipelineErrorForModel(error, purpose, config)
        }
      }));
    }
  }

  function beginCapturedAnalysis() {
    if (
      recordingCommandPendingRef.current !== null ||
      state.currentSession.status !== "captured"
    ) {
      return;
    }

    pendingAnalysisModelConfigRef.current = modelConfig;
    analyzedSessionKeyRef.current = null;
    setActionFeedback(null);
    setConfirmedAction(null);
    setPendingAction(null);
    setTraceEvents([]);
    setTask(null);
    clearAnalysisConfirmation();
    setSkillGenerationIntent(null);
    setSkillPackagePreview(null);
    setSkillGenerationReport(null);
    setVerificationResult(null);
    setCapabilityPlanPreview(null);
    setSkillGenerationError(null);
    setOpenedHistorySessionId(null);
    setExportArchive(null);
    setAnalysisProgressSteps([
      {
        id: "analysis-ready",
        label: "已接收视频",
        status: "done",
        detail: "视频已保存，等待视频分析 Agent 接管。",
        artifacts: createSessionArtifactList(state.currentSession)
      },
      {
        id: "video-analysis",
        label: "视频分析 Agent",
        status: "pending",
        detail: `等待调用 Python core analyze-video。${modelConfig.provider} / ${modelConfig.model}`
      },
      {
        id: "task-model",
        label: "任务模型生成",
        status: "pending",
        detail: "等待输出任务目的、关键动作和工作流。"
      }
    ]);
    skillGenerationRequestIdRef.current += 1;
    dispatch({ type: "startAnalysis", now: createNow() });
  }

  function resetCurrentSessionAfterVideoAsset(baseSessionId: string) {
    retrySessionCounterRef.current += 1;
    const nextSessionId = `${baseSessionId}-next-${retrySessionCounterRef.current}`;
    setActiveSkillSessionId(nextSessionId);
    dispatch({
      type: "resetSessionForRetry",
      sessionId: nextSessionId,
      goalDescription,
      now: createNow()
    });
  }

  function upsertVideoAsset(asset: ManagedVideoAsset) {
    setVideoAssets((videos) => {
      const existingIndex = videos.findIndex((video) => video.id === asset.id);
      if (existingIndex === -1) {
        return [asset, ...videos];
      }
      return videos.map((video, index) => (index === existingIndex ? asset : video));
    });
    setSelectedVideoAssetId(asset.id);
  }

  async function savePendingRecordingVideo() {
    if (!pendingRecordingSave) {
      return;
    }

    const fallbackDisplayName = normalizeVideoDisplayName(
      saveVideoName,
      pendingRecordingSave.recordingPath
    );
    let savedVideo: SavedRecordingVideoCommandResult;
    try {
      savedVideo = await invoke<SavedRecordingVideoCommandResult>("save_recording_video", {
        input: {
          sessionId: pendingRecordingSave.session.id,
          recordingPath: pendingRecordingSave.recordingPath,
          fileName: fallbackDisplayName
        }
      });
    } catch (error) {
      setActionFeedback(toUserError(error, "保存录制视频失败，请换一个文件名后重试。"));
      return;
    }
    const displayName = normalizeVideoDisplayName(
      savedVideo.displayName,
      savedVideo.videoPath
    );
    const savedSession: RecordingSession = {
      ...pendingRecordingSave.session,
      videoSource: {
        kind: "recording",
        recordingPath: savedVideo.videoPath
      },
      artifacts: {
        ...pendingRecordingSave.session.artifacts,
        videoPath: savedVideo.videoPath
      }
    };
    const asset = createManagedVideoAsset({
      session: savedSession,
      displayName,
      videoSource: {
        kind: "recording",
        recordingPath: savedVideo.videoPath
      },
      videoPath: savedVideo.videoPath,
      createdAt: pendingRecordingSave.createdAt,
      contextEvents: pendingRecordingSave.contextEvents
    });

    upsertVideoAsset(asset);
    setPendingRecordingSave(null);
    setSaveVideoName("");
    setActionFeedback(`视频已保存：${displayName}`);
    setAnalysisProgressSteps([
      {
        id: "analysis-ready",
        label: "已保存视频",
        status: "done",
        detail: "视频已进入视频库，可点击开始分析并选择该视频。",
        artifacts: [
          { label: "视频名称", value: displayName },
          { label: "录屏文件", value: savedVideo.videoPath },
          ...createSessionArtifactList(asset.sessionSnapshot)
        ]
      }
    ]);
    resetCurrentSessionAfterVideoAsset(savedSession.id);
  }

  function discardPendingRecordingVideo() {
    if (!pendingRecordingSave) {
      return;
    }
    const sessionId = pendingRecordingSave.session.id;
    setPendingRecordingSave(null);
    setSaveVideoName("");
    setVideoAssets((videos) => videos.filter((video) => video.sessionId !== sessionId));
    setSelectedVideoAssetId((selectedId) => {
      const selectedVideo = videoAssets.find((video) => video.id === selectedId);
      return selectedVideo?.sessionId === sessionId ? null : selectedId;
    });
    setAnalysisProgressSteps([]);
    setActionFeedback("录制视频已从当前视频库移除；磁盘文件仍保留，可在运行历史中手动删除会话。");
    resetCurrentSessionAfterVideoAsset(sessionId);
  }

  function openAnalysisPicker() {
    if (videoAssets.length === 0) {
      setActionFeedback("暂无可分析视频，请先保存录制视频或上传视频。");
      return;
    }
    setSelectedVideoAssetId((selectedId) =>
      selectedId && videoAssets.some((video) => video.id === selectedId)
        ? selectedId
        : videoAssets[0]?.id ?? null
    );
    setAnalysisPickerOpen(true);
    setActionFeedback(null);
  }

  function beginVideoAssetAnalysis(asset: ManagedVideoAsset) {
    if (recordingCommandPendingRef.current !== null) {
      return;
    }

    pendingAnalysisModelConfigRef.current = modelConfig;
    analyzedSessionKeyRef.current = null;
    setActionFeedback(null);
    setConfirmedAction(null);
    setPendingAction(null);
    setTraceEvents([]);
    setTask(null);
    clearAnalysisConfirmation();
    setSkillGenerationIntent(null);
    setSkillPackagePreview(null);
    setSkillGenerationReport(null);
    setVerificationResult(null);
    setCapabilityPlanPreview(null);
    setSkillGenerationError(null);
    setOpenedHistorySessionId(null);
    setExportArchive(null);
    setActiveSkillSessionId(asset.sessionId);
    setAnalysisProgressSteps([
      {
        id: "analysis-ready",
        label: "已选择视频",
        status: "done",
        detail: `已选择 ${asset.displayName}，等待视频分析 Agent 接管。`,
        artifacts: [
          { label: "视频名称", value: asset.displayName },
          { label: "选中视频文件", value: asset.videoPath },
          ...createSessionArtifactList(asset.sessionSnapshot)
        ]
      },
      {
        id: "video-analysis",
        label: "视频分析 Agent",
        status: "pending",
        detail: `等待调用 Python core analyze-video。${modelConfig.provider} / ${modelConfig.model}`
      },
      {
        id: "task-model",
        label: "任务模型生成",
        status: "pending",
        detail: "等待输出任务目的、关键动作和工作流。"
      }
    ]);
    skillGenerationRequestIdRef.current += 1;
    setVideoAssets((videos) =>
      videos.map((video) =>
        video.id === asset.id ? { ...video, status: "analyzed" } : video
      )
    );
    dispatch({
      type: "startAnalysisForSession",
      session: asset.sessionSnapshot,
      contextEvents: asset.contextEvents,
      now: createNow()
    });
  }

  function readCurrentFileEventDirectory() {
    const input = document.getElementById("file-event-directory");
    const domValue =
      input instanceof HTMLInputElement ? input.value : fileEventDirectoryRef.current;
    fileEventDirectoryRef.current = domValue;
    return domValue;
  }

  function readCurrentTerminalSummary() {
    const input = document.getElementById("terminal-summary");
    const domValue =
      input instanceof HTMLTextAreaElement ? input.value : terminalSummaryRef.current;
    terminalSummaryRef.current = domValue;
    return domValue;
  }

  async function refreshNativePermissionState() {
    try {
      const permissions = await checkNativePermissions();
      setPermissionRefreshError(null);
      for (const [permission, permissionState] of Object.entries(permissions)) {
        if (!permissionState) {
          continue;
        }
        syncPermissionState(permission as PermissionKey, permissionState);
      }
      return permissions;
    } catch (error) {
      // 非 Tauri 预览环境或权限 API 暂不可用时保留现有 unknown/restricted 边界。
      setPermissionRefreshError(
        `权限状态暂不可用：${toUserError(error, "原生权限命令不可用")}`
      );
      return {};
    }
  }

  async function handlePermissionRefresh() {
    setPermissionRefreshPending(true);
    try {
      await refreshNativePermissionState();
    } finally {
      setPermissionRefreshPending(false);
    }
  }

  function syncPermissionState(
    permission: PermissionKey,
    permissionState: PermissionStates[PermissionKey]
  ) {
    dispatch({
      type: "setPermissionState",
      permission,
      state: permissionState
    });

    for (const [collector, mappedPermission] of Object.entries(COLLECTOR_PERMISSION_KEYS)) {
      if (
        mappedPermission === permission &&
        shouldSyncPermissionToCollectorAuthorization(collector as CollectorKey)
      ) {
        collectorsRef.current = {
          ...collectorsRef.current,
          [collector]: {
            ...collectorsRef.current[collector as CollectorKey],
            authorized: permissionState.status === "granted"
          }
        };
        dispatch({
          type: "setCollectorAuthorized",
          collector: collector as CollectorKey,
          authorized: permissionState.status === "granted",
          now: permissionState.checkedAt ?? createNow()
        });
      }
    }
  }

  useEffect(() => {
    let cancelled = false;

    refreshNativePermissionState()
      .then(() => {
        if (cancelled) {
          return;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    loadInitialHistorySessions()
      .then(({ summaries, nextOffset, canLoadMore }) => {
        if (cancelled) {
          return;
        }
        setHistorySessions(summaries);
        setHistoryPageOffset(nextOffset);
        setHistoryCanLoadMore(canLoadMore);
        setHistoryLoadError(null);
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setHistoryLoadError(error instanceof Error ? error.message : String(error));
        setHistoryCanLoadMore(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const session = state.currentSession;
    if (session.status !== "analyzing") {
      return;
    }

    const analysisModelConfig = pendingAnalysisModelConfigRef.current ?? modelConfig;
    const analysisContextEvents = state.contextEvents;
    const analysisKey = createAnalysisKey(session, analysisModelConfig, analysisContextEvents);
    if (analyzedSessionKeyRef.current === analysisKey) {
      return;
    }

    let cancelled = false;
    const requestId = analysisRequestIdRef.current + 1;
    analysisRequestIdRef.current = requestId;
    analyzedSessionKeyRef.current = analysisKey;

    async function analyzeSession() {
      let activeStepId = "video-analysis";
      let activeStepLabel = "视频分析 Agent";
      try {
        activeStepId = "video-analysis";
        activeStepLabel = "视频分析 Agent";
        updateAnalysisProgress("video-analysis", "视频分析 Agent", {
          status: "running",
          detail: "正在调用 Python core analyze-video，生成 trace、任务模型和工作流。",
          artifacts: createSessionArtifactList(session)
        });
        validateVideoAnalysisModelConfig(analysisModelConfig);
        const analysis = await analyzeNativeVideo({
          session,
          modelConfig: analysisModelConfig,
          contextEvents: analysisContextEvents
        });
        if (cancelled || analysisRequestIdRef.current !== requestId) {
          return;
        }
        const nextTraceEvents = analysis.traceEvents;
        const nextTask = analysis.task;

        if (cancelled || analysisRequestIdRef.current !== requestId) {
          return;
        }

        setTraceEvents(nextTraceEvents);
        setTask(nextTask);
        setAnalysisConfirmationStatus("pending");
        setAnalysisConfirmationCountdown(ANALYSIS_AUTO_CONFIRM_SECONDS);
        updateAnalysisProgress("video-analysis", "视频分析 Agent", {
          status: "done",
          detail: "Python core 已返回结构化任务模型和工作流。",
          artifacts: [
            ...createVideoUnderstandingArtifacts({
              session,
              modelConfig: analysisModelConfig,
              keyframePaths: []
            }),
            { label: "Report", value: analysis.reportPath },
            { label: "状态", value: analysis.report.status },
            { label: "任务目标", value: nextTask.goal },
            { label: "置信度", value: String(nextTask.confidence) },
            { label: "时间线事件", value: String(nextTraceEvents.length) },
            { label: "证据数量", value: String(nextTask.evidence?.length ?? 0) },
            ...nextTraceEvents.slice(0, 6).map((event, index) => ({
              label: `时间线预览 ${index + 1}`,
              value: event.summary
            })),
            { label: "任务模型预览", value: summarizeTaskModel(nextTask) }
          ]
        });
        activeStepId = "task-model";
        activeStepLabel = "任务模型生成";
        updateAnalysisProgress("task-model", "任务模型生成", {
          status: "done",
          detail: "已生成任务目的、关键动作、风险和自动化工作流。",
          artifacts: [
            ...createSessionArtifactList(session),
            { label: "关键动作数量", value: String(nextTask.keyActions?.length ?? 0) },
            { label: "工作流步骤数量", value: String(countTaskWorkflowSteps(nextTask)) },
            { label: "任务模型预览", value: summarizeTaskModel(nextTask) }
          ]
        });
        dispatch({
          type: "setStatus",
          status: "ready",
          now: createNow()
        });
      } catch (error) {
        if (cancelled || analysisRequestIdRef.current !== requestId) {
          return;
        }

        const errorMessage = describePipelineErrorForModel(
          error,
          "video-understanding",
          analysisModelConfig
        );
        updateAnalysisProgress(activeStepId, activeStepLabel, {
          status: "failed",
          detail: errorMessage
        });
        resetFailedSessionForRetry(errorMessage, { preserveAnalysisProgress: true });
      }
    }

    void analyzeSession();

    return () => {
      cancelled = true;
    };
  }, [state.currentSession.id, state.currentSession.status]);

  const callbacks = {
    onStartRecording: () => {
      if (
        recordingCommandPendingRef.current !== null ||
        state.currentSession.status !== "idle" ||
        state.currentSession.startedAt !== null
      ) {
        return;
      }
      const requestId = recordingRequestIdRef.current + 1;
      recordingRequestIdRef.current = requestId;
      const startFileEventDirectory = readCurrentFileEventDirectory();
      const startTerminalSummary = readCurrentTerminalSummary();
      setRecordingPending("starting");
      setSkillGenerationIntent(null);
      setSkillPackagePreview(null);
      setSkillGenerationReport(null);
      setVerificationResult(null);
      setCapabilityPlanPreview(null);
      setSkillGenerationError(null);
      setOpenedHistorySessionId(null);
      setActiveSkillSessionId(state.currentSession.id);
      setPendingAction(null);
      setConfirmedAction(null);
      setActionFeedback(null);
      setRetryFailureMessage(null);
      setScreenRecordingPermissionNotice(null);
      setExportArchive(null);
      skillGenerationRequestIdRef.current += 1;
      void (async () => {
        await startNativeRecording({
        sessionId: state.currentSession.id,
        target: state.captureTarget,
        onStarted: () => {
          if (recordingRequestIdRef.current !== requestId) {
            return;
          }
          return snapshotNativeContextCollectors({
            sessionId: state.currentSession.id,
            phase: "start",
            collectors: createCollectorCommandStates(
              collectorsRef.current,
              startFileEventDirectory,
              startTerminalSummary
            ),
            fileEventDirectories: activeFileEventDirectories(
              collectorsRef.current,
              startFileEventDirectory
            ),
            terminalImportSummary: activeTerminalSummary(
              collectorsRef.current,
              startTerminalSummary
            ),
            onEvent: (event, contextEventsPath) => {
              dispatch({
                type: "appendContextEvent",
                event,
                contextEventsPath
              });
            },
            onDegraded: (message) => {
              dispatch({
                type: "setCapturePipelineState",
                pipeline: {
                  status: "degraded",
                  errorMessage: message
                }
              });
            }
          }).then(async (collectorStartResult) => {
            if (recordingRequestIdRef.current !== requestId) {
              return;
            }
            if (!collectorStartResult.ok) {
              await stopNativeRecording({
                sessionId: state.currentSession.id,
                onStopped: () => {},
                onFailed: () => {}
              });
              if (recordingRequestIdRef.current !== requestId) {
                return;
              }
              setRecordingPending(null);
              resetFailedSessionForRetry(`${collectorStartResult.message}；已停止录屏，视频文件已保留。`);
              return;
            }
            dispatch({
              type: "startRecording",
              now: createNow(),
              captureTarget: state.captureTarget
            });
            setRecordingPending(null);
          });
        },
        onFailed: (message) => {
          if (recordingRequestIdRef.current !== requestId) {
            return;
          }
          setRecordingPending(null);
          if (isScreenRecordingFailure(message)) {
            setScreenRecordingPermissionNotice(SCREEN_RECORDING_MANUAL_NOTICE);
          }
          resetFailedSessionForRetry(message);
        }
      });
      })();
    },
    onPauseRecording: () => {
      dispatch({ type: "pauseRecording", now: createNow() });
    },
    onResumeRecording: () => {
      dispatch({ type: "resumeRecording", now: createNow() });
    },
    onStopRecording: () => {
      if (
        recordingCommandPendingRef.current !== null ||
        state.currentSession.status !== "recording"
      ) {
        return;
      }

      const requestId = recordingRequestIdRef.current + 1;
      recordingRequestIdRef.current = requestId;
      setRecordingPending("stopping");
      setTraceEvents([]);
      setTask(null);
      clearAnalysisConfirmation();
      setAnalysisProgressSteps([]);
      setSkillProgressSteps([]);
      analyzedSessionKeyRef.current = null;
      void stopNativeRecording({
        sessionId: state.currentSession.id,
        onStopped: (recordingPath) => {
          if (recordingRequestIdRef.current !== requestId) {
            return;
          }
          const createdAt = createNow();
          const sessionSnapshot = {
            ...state.currentSession,
            status: "captured" as const,
            endedAt: createdAt,
            updatedAt: createdAt,
            goalDescription,
            videoSource: {
              kind: "recording" as const,
              recordingPath
            },
            artifacts: {
              ...state.currentSession.artifacts,
              videoPath: recordingPath
            },
            errorMessage: null
          };
          dispatch({
            type: "stopRecording",
            now: createdAt,
            recordingPath,
            goalDescription
          });
          setAnalysisProgressSteps([
            {
              id: "analysis-ready",
              label: "已接收视频",
              status: "done",
              detail: "录屏已结束，请确认是否保存到视频库。",
              artifacts: [
                { label: "录屏文件", value: recordingPath },
                ...createSessionArtifactList(state.currentSession)
              ]
            }
          ]);
          setPendingRecordingSave({
            session: sessionSnapshot,
            recordingPath,
            defaultName: getPathFileName(recordingPath),
            createdAt,
            contextEvents: state.contextEvents
          });
          setSaveVideoName(getPathFileName(recordingPath));
          setActionFeedback(null);
          setConfirmedAction(null);
          setRecordingPending(null);

          const currentFileEventDirectory = readCurrentFileEventDirectory();
          const currentTerminalSummary = readCurrentTerminalSummary();
          const stoppedContextEvents: ContextEvent[] = [];
          void snapshotNativeContextCollectors({
            sessionId: state.currentSession.id,
            phase: "stop",
            collectors: createCollectorCommandStates(
              collectorsRef.current,
              currentFileEventDirectory,
              currentTerminalSummary
            ),
            fileEventDirectories: activeFileEventDirectories(
              collectorsRef.current,
              currentFileEventDirectory
            ),
            terminalImportSummary: activeTerminalSummary(
              collectorsRef.current,
              currentTerminalSummary
            ),
            onEvent: (event, contextEventsPath) => {
              stoppedContextEvents.push(event);
              dispatch({
                type: "appendContextEvent",
                event,
                contextEventsPath
              });
            },
            onDegraded: (message) => {
              dispatch({
                type: "setCapturePipelineState",
                pipeline: {
                  status: "degraded",
                  errorMessage: message
                }
              });
            }
          }).then(() => {
            if (stoppedContextEvents.length === 0) {
              return;
            }
            setPendingRecordingSave((pendingSave) =>
              pendingSave?.session.id === state.currentSession.id
                ? {
                    ...pendingSave,
                    contextEvents: mergeContextEvents(
                      pendingSave.contextEvents,
                      stoppedContextEvents
                    )
                  }
                : pendingSave
            );
            setVideoAssets((videos) =>
              videos.map((video) =>
                video.sessionId === state.currentSession.id
                  ? {
                      ...video,
                      contextEvents: mergeContextEvents(
                        video.contextEvents,
                        stoppedContextEvents
                      )
                    }
                  : video
              )
            );
          });
        },
        onFailed: (message) => {
          if (recordingRequestIdRef.current !== requestId) {
            return;
          }
          setRecordingPending(null);
          resetFailedSessionForRetry(message);
        }
      });
    },
    onUploadVideo: (file?: File) => {
      if (
        recordingCommandPendingRef.current !== null ||
        state.currentSession.status !== "idle" ||
        state.currentSession.startedAt !== null
      ) {
        return;
      }
      setTraceEvents([]);
      setTask(null);
      clearAnalysisConfirmation();
      setAnalysisProgressSteps([]);
      setSkillProgressSteps([]);
      setSkillGenerationIntent(null);
      setSkillPackagePreview(null);
      setSkillGenerationReport(null);
      setVerificationResult(null);
      setCapabilityPlanPreview(null);
      setSkillGenerationError(null);
      setOpenedHistorySessionId(null);
      setActiveSkillSessionId(state.currentSession.id);
      setPendingAction(null);
      setConfirmedAction(null);
      setActionFeedback(null);
      setRetryFailureMessage(null);
      setExportArchive(null);
      skillGenerationRequestIdRef.current += 1;
      analyzedSessionKeyRef.current = null;
      void importNativeVideo({
        sessionId: state.currentSession.id,
        browserFile: file,
        onImported: ({ originalPath, importedPath }) => {
          const createdAt = createNow();
          const displayName = file?.name ?? getPathFileName(originalPath);
          const sessionSnapshot = {
            ...state.currentSession,
            status: "captured" as const,
            startedAt: state.currentSession.startedAt ?? createdAt,
            endedAt: createdAt,
            updatedAt: createdAt,
            goalDescription,
            videoSource: {
              kind: "upload" as const,
              originalPath,
              importedPath,
              importedAt: createdAt
            },
            artifacts: {
              ...state.currentSession.artifacts,
              videoPath: importedPath
            },
            errorMessage: null
          };
          const asset = createManagedVideoAsset({
            session: sessionSnapshot,
            displayName,
            videoSource: {
              kind: "upload",
              originalPath,
              importedPath,
              importedAt: createdAt
            },
            videoPath: importedPath,
            createdAt,
            contextEvents: state.contextEvents
          });
          dispatch({
            type: "importVideo",
            now: createdAt,
            originalPath,
            importedPath,
            goalDescription
          });
          upsertVideoAsset(asset);
          setAnalysisProgressSteps([
            {
              id: "analysis-ready",
              label: "已接收视频",
              status: "done",
              detail: "视频已导入视频库，可点击开始分析并选择该视频。",
              artifacts: [
                { label: "视频名称", value: displayName },
                { label: "原始视频", value: originalPath },
                { label: "受管视频", value: importedPath },
                ...createSessionArtifactList(asset.sessionSnapshot)
              ]
            }
          ]);
          setActionFeedback(null);
          setConfirmedAction(null);
          resetCurrentSessionAfterVideoAsset(state.currentSession.id);
        },
        onFailed: (message) => {
          resetFailedSessionForRetry(message);
        }
      });
    },
    onStartAnalysis: openAnalysisPicker,
    onGoalDescriptionChange: setGoalDescription,
    onFileEventDirectoryChange: (value: string) => {
      fileEventDirectoryRef.current = value;
      setFileEventDirectory(value);
    },
    onTerminalSummaryChange: (value: string) => {
      terminalSummaryRef.current = value;
      setTerminalSummary(value);
    },
    onSelectCaptureTarget: () => {
      void loadCaptureTargets({
        onLoaded: (targets, message) => {
          setCaptureTargets(targets);
          setCaptureTargetMessage(message);
          if (targets.length > 0 && !state.captureTarget) {
            dispatch({
              type: "setCaptureTarget",
              captureTarget: targets[0],
              now: createNow()
            });
          }
        },
        onFailed: (message) => {
          setCaptureTargets([DEFAULT_CAPTURE_TARGET]);
          setCaptureTargetMessage(message);
          dispatch({
            type: "setCaptureTarget",
            captureTarget: DEFAULT_CAPTURE_TARGET,
            now: createNow()
          });
        }
      });
    },
    onChooseCaptureTarget: (captureTarget: CaptureTarget) => {
      dispatch({
        type: "setCaptureTarget",
        captureTarget,
        now: createNow()
      });
    }
  };

  const regenerateSkillPackage = () => {
    if (!skillGenerationIntent || !capabilityPlanPreview) {
      setActionFeedback(
        "重新生成失败：历史会话缺少任务模型或能力计划。请重新分析该会话后再试。"
      );
      return;
    }
    if (!requireConfiguredModel("skill-generation", agentModelConfig)) {
      setView("skills");
      return;
    }
    setActionFeedback(null);
    setExportArchive(null);
    setSkillGenerationError(null);
    setSkillProgressSteps([
      {
        id: "capability-discovery",
        label: "能力发现和工具检索",
        status: "pending",
        detail: "准备复用本机工具、搜索可安装资源或生成 adapter。"
      },
      {
        id: "skill-generation",
        label: "调用 skill-creator 生成技能",
        status: "pending",
        detail: `${agentModelConfig.provider} / ${agentModelConfig.model}`
      },
      {
        id: "skill-verification",
        label: "技能验证",
        status: "pending",
        detail: verificationMode === "sandbox" ? "计划执行沙箱验证。" : "计划执行基础验证。"
      }
    ]);
    const sessionId = activeSkillSessionId;
    const requestId = skillGenerationRequestIdRef.current + 1;
    skillGenerationRequestIdRef.current = requestId;
    void generateSkillPreview(
      skillGenerationIntent,
      capabilityPlanPreview,
      sessionId,
      buildAuthorizationSummary(state.currentSession, state.permissions),
      agentModelConfig
    )
      .then((preview) => {
        if (
          skillGenerationRequestIdRef.current !== requestId ||
          deletedSessionIdsRef.current.includes(sessionId) ||
          activeSkillSessionIdRef.current !== sessionId
        ) {
          return;
        }
        setSkillPackagePreview(preview.skillPackage);
        setSkillGenerationReport(preview.report);
        updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
          status: preview.report.status === "failed" ? "failed" : "done",
          detail: preview.report.errorMessage ?? `已生成 ${preview.skillPackage.name}。`,
          artifacts: createSkillGenerationArtifacts(preview.skillPackage, preview.report)
        });
        const verification = verifySkillPackage(preview.skillPackage, {
          createdAt: createNow()
        });
        setVerificationResult(verification);
        updateSkillProgress("skill-verification", "技能验证", {
          status: verification.status === "failed" ? "failed" : "done",
          detail: verification.message,
          artifacts: createVerificationArtifacts(verification)
        });
      })
      .catch((error) => {
        if (
          skillGenerationRequestIdRef.current !== requestId ||
          deletedSessionIdsRef.current.includes(sessionId)
        ) {
          return;
        }
        const errorMessage = describePipelineErrorForModel(
          error,
          "skill-generation",
          agentModelConfig
        );
        setSkillGenerationError(errorMessage);
        updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
          status: "failed",
          detail: errorMessage
        });
      });
  };

  const verifyCurrentSkillPackage = () => {
    if (!skillPackagePreview) {
      return;
    }
    if (!requireConfiguredModel(
      "skill-verification",
      effectiveSkillVerificationModelConfig
    )) {
      setView("skills");
      return;
    }
    setActionFeedback(null);
    setExportArchive(null);
    updateSkillProgress("skill-verification", "技能验证", {
      status: "running",
      detail: verificationMode === "sandbox" ? "正在执行沙箱验证。" : "正在执行基础验证。"
    });
    void runSkillVerification({
      sessionId: activeSkillSessionId,
      skillPackage: skillPackagePreview,
      setVerificationResult: (verification) => {
        setVerificationResult(verification);
        if (verification) {
          updateSkillProgress("skill-verification", "技能验证", {
            status: verification.status === "failed" ? "failed" : "done",
            detail: verification.message,
            artifacts: createVerificationArtifacts(verification)
          });
        }
      },
      setActionFeedback: (message) => {
        setActionFeedback(message);
      },
      createdAt: createNow(),
      mode: verificationMode,
      verificationModelConfig: effectiveSkillVerificationModelConfig
    });
  };

  return (
    <main className="app-shell" aria-label="Mimic 桌面应用">
      <aside className="app-sidebar" aria-label="主导航">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            M
          </span>
          <strong>Mimic</strong>
        </div>
        <nav className="sidebar-nav" aria-label="Mimic 导航">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.view}
              className={view === item.view ? "nav-item active" : "nav-item"}
              type="button"
              aria-current={view === item.view ? "page" : undefined}
              onClick={() => setView(item.view)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      {view === "recording" ? (
        <div className="recording-view-stack">
          <RecordingWorkspace
            session={state.currentSession}
            goalDescription={goalDescription}
            fileEventDirectory={fileEventDirectory}
            terminalSummary={terminalSummary}
            captureTarget={state.captureTarget}
            captureTargets={captureTargets}
            captureTargetMessage={captureTargetMessage}
            recordingCommandPending={recordingCommandPending}
            videoSource={state.currentSession.videoSource}
            canStartAnalysis={videoAssets.length > 0}
            callbacks={callbacks}
          />
          <VideoLibraryPanel
            videos={videoAssets}
            onDeleteVideo={(videoId) => {
              const video = videoAssets.find((item) => item.id === videoId);
              setVideoAssets((videos) => videos.filter((item) => item.id !== videoId));
              setSelectedVideoAssetId((selectedId) =>
                selectedId === videoId ? null : selectedId
              );
              setActionFeedback(
                video ? `已从视频库删除：${video.displayName}` : "视频已从视频库删除。"
              );
            }}
          />
          {pendingRecordingSave ? (
            <div className="modal-overlay" role="presentation">
              <SaveVideoDialog
                fileName={saveVideoName || pendingRecordingSave.defaultName}
                recordingPath={pendingRecordingSave.recordingPath}
                onFileNameChange={setSaveVideoName}
                onSave={savePendingRecordingVideo}
                onDiscard={discardPendingRecordingVideo}
              />
            </div>
          ) : null}
          {analysisPickerOpen ? (
            <div className="modal-overlay" role="presentation">
              <VideoAnalysisPickerDialog
                videos={videoAssets}
                selectedVideoId={selectedVideoAssetId}
                onSelectVideo={setSelectedVideoAssetId}
                onConfirm={() => {
                  const selectedVideo = videoAssets.find(
                    (video) => video.id === selectedVideoAssetId
                  );
                  if (!selectedVideo) {
                    setActionFeedback("请选择要分析的视频。");
                    return;
                  }
                  setAnalysisPickerOpen(false);
                  beginVideoAssetAnalysis(selectedVideo);
                }}
                onCancel={() => setAnalysisPickerOpen(false)}
              />
            </div>
          ) : null}
          {screenRecordingPermissionNotice ? (
            <div className="modal-overlay" role="presentation">
              <section
                className="action-confirmation-panel permission-notice-dialog"
                role="dialog"
                aria-label="屏幕录制授权提醒"
              >
                <header>
                  <p className="eyebrow">需要手动授权</p>
                  <h2>允许 Mimic 录制屏幕</h2>
                </header>
                <p>{screenRecordingPermissionNotice}</p>
                <div className="confirmation-actions">
                  <button
                    className="primary-action"
                    type="button"
                    onClick={() => setScreenRecordingPermissionNotice(null)}
                  >
                    知道了
                  </button>
                </div>
              </section>
            </div>
          ) : null}
          {actionFeedback && view === "recording" ? (
            <div className="tool-panel action-feedback" role="status">
              <p>{actionFeedback}</p>
              {confirmedAction ? (
                <p>已确认动作：{confirmedAction.kind}</p>
              ) : null}
            </div>
          ) : null}
          {analysisProgressSteps.length > 0 ? (
            <PipelineProgressPanel
              title="视频分析进展"
              steps={analysisProgressSteps}
            />
          ) : null}
          {state.currentSession.errorMessage ? (
            <div className="tool-panel error-panel" role="alert">
              <p>{state.currentSession.errorMessage}</p>
            </div>
          ) : null}
          {retryFailureMessage ? (
            <div className="tool-panel error-panel" role="alert">
              <p>{retryFailureMessage}</p>
            </div>
          ) : null}
          {state.capturePipeline.errorMessage ? (
            <div className="tool-panel error-panel" role="status">
              <p>{state.capturePipeline.errorMessage}</p>
            </div>
          ) : null}
          <AnalysisReview
            traceEvents={traceEvents}
            task={task}
            onTaskChange={setTask}
            confirmationStatus={analysisConfirmationStatus}
            confirmationCountdownSeconds={analysisConfirmationCountdown}
            onConfirmAnalysis={confirmAnalysisResult}
            onGenerateSkill={() => {
              if (!task) {
                return;
              }
              confirmAnalysisResult();
              if (!requireConfiguredModel("skill-generation", agentModelConfig)) {
                return;
              }
              setSkillGenerationIntent(task);
              setSkillPackagePreview(null);
              setSkillGenerationReport(null);
              setVerificationResult(null);
              setCapabilityPlanPreview(null);
              setSkillGenerationError(null);
              setOpenedHistorySessionId(null);
              setActiveSkillSessionId(state.currentSession.id);
              setPendingAction(null);
              setPendingFallbackGeneration(null);
              setConfirmedAction(null);
              setActionFeedback(null);
              setExportArchive(null);
              const capabilityNetworkSearch = describeCapabilityNetworkSearch({
                authorized: capabilityNetworkSearchAuthorized,
                confirmationPending: false
              });
              setCapabilityNetworkSearchAuthorized(false);
              setSkillProgressSteps([
                {
                  id: "capability-discovery",
                  label: "能力发现和工具检索",
                  status: "running",
                  detail: capabilityNetworkSearch.progressDetail
                },
                {
                  id: "capability-plan",
                  label: "能力计划生成",
                  status: "pending",
                  detail: "等待将识别结果转成可执行的工具/API/CLI/代码计划。"
                },
                {
                  id: "skill-generation",
                  label: "调用 skill-creator 生成技能",
                  status: "pending",
                  detail: `${agentModelConfig.provider} / ${agentModelConfig.model}`
                },
                {
                  id: "skill-verification",
                  label: "技能验证",
                  status: "pending",
                  detail: verificationMode === "sandbox" ? "计划执行沙箱验证。" : "计划执行基础验证。"
                }
              ]);
              const requestId = skillGenerationRequestIdRef.current + 1;
              skillGenerationRequestIdRef.current = requestId;
              setView("skills");
              void (async () => {
                updateSkillProgress("capability-discovery", "能力发现和工具检索", {
                  status: "running",
                  detail: `正在调用 Python core plan-capabilities 执行能力发现。${capabilityNetworkSearch.progressDetail}`
                });
                updateSkillProgress("capability-plan", "能力计划生成", {
                  status: "running",
                  detail: "正在调用 Python core 生成 capability-plan.json。"
                });

                let capabilityPlan: CapabilityPlan;
                let fallbackReason: string | null = null;
                try {
                  const normalizedAgentModelConfig = normalizeModelConfig(agentModelConfig);
                  await registerModelSecret(
                    MODEL_SECRET_REFS.agent,
                    normalizedAgentModelConfig.apiKey
                  );
                  const planResult = await planCapabilitiesWithPythonCore({
                    sessionId: state.currentSession.id,
                    taskModel: task,
                    traceEvents,
                    modelConfig: modelConfigForPythonHost(
                      normalizedAgentModelConfig,
                      "mimic://agent-model-config/api-key"
                    ),
                    allowedNetworkSearch: capabilityNetworkSearch.allowedNetworkSearch,
                    allowedInstall: false
                  });
                  if (skillGenerationRequestIdRef.current !== requestId) {
                    return null;
                  }
                  capabilityPlan = planResult.plan;
                  if (planResult.report.fallbackUsed) {
                    fallbackReason =
                      planResult.report.fallbackReason ??
                      planResult.report.degradations?.[0] ??
                      "Python core 已使用 fallback 能力计划。";
                  }
                  updateSkillProgress("capability-discovery", "能力发现和工具检索", {
                    status: "done",
                    detail: `Python core 已完成能力发现并写入 capability-discovery.json。${capabilityNetworkSearch.progressDetail}`,
                    artifacts: [
                      { label: "能力计划报告", value: planResult.reportPath ?? "未返回" },
                      { label: "Agent 模式", value: planResult.report.agentMode ?? "未返回" },
                      { label: "网络搜索状态", value: capabilityNetworkSearch.artifactValue },
                      ...(planResult.report.fallbackUsed
                        ? [{ label: "能力发现降级", value: planResult.report.fallbackReason ?? "已使用 fallback。" }]
                        : [])
                    ]
                  });
                  updateSkillProgress("capability-plan", "能力计划生成", {
                    status: "done",
                    detail: planResult.report.fallbackUsed
                      ? `降级：${planResult.report.fallbackReason ?? capabilityPlan.summary}`
                      : capabilityPlan.summary,
                    artifacts: createCapabilityPlanArtifacts(capabilityPlan, planResult.report)
                  });
                } catch (planError) {
                  const { resources, evidence } = await discoverCapabilitiesForPlan(task);
                  if (skillGenerationRequestIdRef.current !== requestId) {
                    return null;
                  }
                  const fallback = buildPlanCapabilitiesFallback({
                    taskModel: task,
                    traceEvents,
                    localTools: resources.localTools,
                    existingSkills: resources.existingSkills,
                    remoteSuggestions: resources.remoteSuggestions,
                    evidence,
                    error: planError,
                    createdAt: createNow()
                  });
                  capabilityPlan = fallback.plan;
                  fallbackReason =
                    fallback.report.fallbackReason ??
                    fallback.report.degradations?.[0] ??
                    "Python core plan-capabilities 失败，已使用 TypeScript fallback。";
                  updateSkillProgress("capability-discovery", "能力发现和工具检索", {
                    status: "done",
                    detail: `Python core plan-capabilities 失败；已为 TypeScript fallback 重新读取能力发现结果。${capabilityNetworkSearch.progressDetail}`,
                    artifacts: [
                      { label: "本机工具数量", value: String(resources.localTools.length) },
                      { label: "已有技能数量", value: String(resources.existingSkills.length) },
                      {
                        label: "远程建议数量",
                        value: capabilityNetworkSearch.allowedNetworkSearch
                          ? String(resources.remoteSuggestions.length)
                          : "0（网络搜索未授权）"
                      },
                      { label: "fallback 原因", value: fallback.report.errorMessage ?? "未返回" }
                    ]
                  });
                  updateSkillProgress("capability-plan", "能力计划生成", {
                    status: "done",
                    detail: `降级：${fallback.report.degradations?.[0] ?? fallback.plan.summary}`,
                    artifacts: createCapabilityPlanArtifacts(fallback.plan, fallback.report)
                  });
                }

                setCapabilityPlanPreview(capabilityPlan);
                if (fallbackReason) {
                  const authorizationSummary = buildAuthorizationSummary(
                    state.currentSession,
                    state.permissions
                  );
                  setPendingFallbackGeneration({
                    task,
                    capabilityPlan,
                    sessionId: state.currentSession.id,
                    authorizationSummary,
                    agentModelConfig,
                    requestId,
                    reason: fallbackReason
                  });
                  setPendingAction({
                    kind: "capability-plan-fallback",
                    sessionId: state.currentSession.id,
                    fallbackReason,
                    createdAt: createNow()
                  });
                  updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
                    status: "pending",
                    detail: "能力计划已降级；请确认后再继续生成技能。"
                  });
                  return null;
                }
                updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
                  status: "running",
                  detail: "正在请求 Python Agent 编排层使用 Anthropic skill-creator 生成技能。"
                });
                return generateSkillPreview(
                  task,
                  capabilityPlan,
                  state.currentSession.id,
                  buildAuthorizationSummary(state.currentSession, state.permissions),
                  agentModelConfig
                );
              })()
                .then((preview) => {
                  if (!preview || skillGenerationRequestIdRef.current !== requestId) {
                    return;
                  }
                  setSkillPackagePreview(preview.skillPackage);
                  setSkillGenerationReport(preview.report);
                  updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
                    status: preview.report.status === "failed" ? "failed" : "done",
                    detail: preview.report.errorMessage ?? `已生成 ${preview.skillPackage.name}。`,
                    artifacts: createSkillGenerationArtifacts(
                      preview.skillPackage,
                      preview.report
                    )
                  });
                  const verification = verifySkillPackage(preview.skillPackage, {
                    createdAt: createNow()
                  });
                  setVerificationResult(verification);
                  updateSkillProgress("skill-verification", "技能验证", {
                    status: verification.status === "failed" ? "failed" : "done",
                    detail: verification.message,
                    artifacts: createVerificationArtifacts(verification)
                  });
                })
                .catch((error) => {
                  if (skillGenerationRequestIdRef.current !== requestId) {
                    return;
                  }
                  const errorMessage = describePipelineErrorForModel(
                    error,
                    "skill-generation",
                    agentModelConfig
                  );
                  setSkillGenerationError(errorMessage);
                  updateSkillProgress("skill-generation", "调用 skill-creator 生成技能", {
                    status: "failed",
                    detail: errorMessage
                  });
                });
            }}
          />
          {task ? (
            <div className="tool-panel">
              <p>
                {
                  describeCapabilityNetworkSearch({
                    authorized: capabilityNetworkSearchAuthorized,
                    confirmationPending: false
                  }).progressDetail
                }
              </p>
              <button
                type="button"
                onClick={() => {
                  setPendingAction({
                    kind: "capability-network-search",
                    createdAt: createNow()
                  });
                }}
              >
                允许本次网络搜索
              </button>
            </div>
          ) : null}
          {pendingAction?.kind === "capability-network-search" ? (
            <ActionConfirmationPanel
              action={pendingAction}
              skillPackage={skillPackagePreview}
              report={skillGenerationReport}
              verification={verificationResult}
              modelProvider={modelConfig.provider}
              modelEndpoint={modelConfig.endpoint}
              onConfirm={() => confirmPendingAction(pendingAction)}
              onCancel={() => cancelPendingAction(pendingAction)}
            />
          ) : null}
        </div>
      ) : null}

      {view === "permissions" ? (
        <div className="workspace-stack">
          <PermissionCenter
            session={state.currentSession}
            permissions={state.permissions}
            permissionRefreshError={permissionRefreshError}
            permissionRefreshPending={permissionRefreshPending}
            onPermissionRefresh={handlePermissionRefresh}
            onCollectorEnabledChange={(collector, enabled) => {
              collectorsRef.current = {
                ...collectorsRef.current,
                [collector]: {
                  ...collectorsRef.current[collector],
                  enabled
                }
              };
              dispatch({
                type: "setCollectorEnabled",
                collector,
                enabled,
                now: createNow()
              });
            }}
          />
          <ModelSettingsPanel
            modelConfig={modelConfig}
            onModelConfigChange={(nextModelConfig) => {
              let normalizedModelConfig: ModelConfig;
              try {
                normalizedModelConfig = normalizeModelConfig(nextModelConfig);
                setModelConfigError(null);
              } catch (error) {
                setModelConfigError(
                  `配置不可用：${error instanceof Error ? error.message : String(error)}`
                );
                return;
              }
              applyModelConfig(normalizedModelConfig, dispatch);
            }}
            agentModelConfig={agentModelConfig}
            onAgentModelConfigChange={(nextModelConfig) => {
              try {
                const normalizedModelConfig = normalizeModelConfig(nextModelConfig);
                setAgentModelConfig(normalizedModelConfig);
                saveStoredAgentModelConfig(normalizedModelConfig);
                setAgentModelConfigError(null);
              } catch (error) {
                setAgentModelConfigError(
                  `Skill 生成模型配置不可用：${
                    error instanceof Error ? error.message : String(error)
                  }`
                );
              }
            }}
            skillVerificationModelConfig={skillVerificationModelConfig}
            onSkillVerificationModelConfigChange={(nextModelConfig) => {
              try {
                const normalizedModelConfig = normalizeModelConfig(nextModelConfig);
                setSkillVerificationModelConfig(normalizedModelConfig);
                saveStoredSkillVerificationModelConfig(normalizedModelConfig);
                setSkillVerificationModelConfigError(null);
              } catch (error) {
                setSkillVerificationModelConfigError(
                  `Skill 验证模型配置不可用：${
                    error instanceof Error ? error.message : String(error)
                  }`
                );
              }
            }}
            useAgentModelForVerification={useAgentModelForVerification}
            onUseAgentModelForVerificationChange={(useSameModel) => {
              setUseAgentModelForVerification(useSameModel);
              window.localStorage.setItem(
                USE_AGENT_MODEL_FOR_VERIFICATION_STORAGE_KEY,
                String(useSameModel)
              );
            }}
            verificationMode={verificationMode}
            onVerificationModeChange={(nextMode) => {
              setVerificationMode(nextMode);
              window.localStorage.setItem(VERIFICATION_MODE_STORAGE_KEY, nextMode);
              setVerificationResult(null);
            }}
            connectionStatuses={modelConnectionStatuses}
            onTestConnection={(purpose, config) => {
              void runModelConnectionCheck(purpose, config);
            }}
          />
          {modelConfigError ? (
            <div className="tool-panel error-panel" role="alert">
              <p>{modelConfigError}</p>
            </div>
          ) : null}
          {agentModelConfigError ? (
            <div className="tool-panel error-panel" role="alert">
              <p>{agentModelConfigError}</p>
            </div>
          ) : null}
          {skillVerificationModelConfigError ? (
            <div className="tool-panel error-panel" role="alert">
              <p>{skillVerificationModelConfigError}</p>
            </div>
          ) : null}
          {actionFeedback ? (
            <div className="tool-panel action-feedback" role="status">
              <p>{actionFeedback}</p>
              {confirmedAction ? (
                <p>已确认动作：{confirmedAction.kind}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {view === "skills" ? (
        <section className="workspace-view" aria-labelledby="skills-title">
          <div className="workspace-header">
            <div>
              <h1 id="skills-title">技能库</h1>
              <p>生成后的技能包会在这里集中展示，安装前必须由用户确认。</p>
            </div>
          </div>
          {skillGenerationIntent ? (
            <div className="tool-panel">
              <p>已选择审查后的任务模型：{skillGenerationIntent.goal}</p>
              {openedHistorySessionId ? (
                <p>已打开历史会话：{openedHistorySessionId}</p>
              ) : null}
            </div>
          ) : null}
          {skillGenerationError ? (
            <div className="tool-panel error-panel" role="alert">
              <p>技能包生成失败：{skillGenerationError}</p>
            </div>
          ) : null}
          {skillProgressSteps.length > 0 ? (
            <PipelineProgressPanel
              title="技能生成进展"
              steps={skillProgressSteps}
            />
          ) : null}
          {pendingAction?.kind === "capability-plan-fallback" ? (
            <ActionConfirmationPanel
              action={pendingAction}
              skillPackage={skillPackagePreview}
              report={skillGenerationReport}
              verification={verificationResult}
              modelProvider={modelConfig.provider}
              modelEndpoint={modelConfig.endpoint}
              onConfirm={() => confirmPendingAction(pendingAction)}
              onCancel={() => cancelPendingAction(pendingAction)}
            />
          ) : null}
          {skillPackagePreview && skillGenerationReport ? (
            <>
              {actionFeedback ? (
                <div className="tool-panel action-feedback" role="status">
                  <p>{actionFeedback}</p>
                  {confirmedAction ? (
                    <p>已确认动作：{confirmedAction.kind}</p>
                  ) : null}
                  {exportArchive ? (
                    <button
                      type="button"
                      onClick={() => {
                        void openExportArchiveDirectory({
                          exportArchive,
                          setActionFeedback
                        });
                      }}
                    >
                      打开导出目录
                    </button>
                  ) : null}
                </div>
              ) : null}
              {pendingAction && pendingAction.kind !== "capability-plan-fallback" ? (
                <ActionConfirmationPanel
                  action={pendingAction}
                  skillPackage={skillPackagePreview}
                  report={skillGenerationReport}
                  verification={verificationResult}
                  modelProvider={modelConfig.provider}
                  modelEndpoint={modelConfig.endpoint}
                  onConfirm={() => confirmPendingAction(pendingAction)}
                  onCancel={() => cancelPendingAction(pendingAction)}
                />
              ) : null}
              {capabilityPlanPreview ? (
                <div className="tool-panel" aria-label="能力计划摘要">
                  <p>{capabilityPlanPreview.summary}</p>
                  <div className="skill-action-bar" aria-label="能力获取动作">
                    {capabilityPlanPreview.candidates
                      .filter((candidate) => candidate.kind === "install" || candidate.kind === "generate")
                      .map((candidate) => {
                        const plan = createToolInstallationPlanFromCandidate(
                          candidate,
                          activeSkillSessionId
                        );
                        return (
                          <button
                            type="button"
                            key={candidate.id}
                            onClick={() => {
                              setActionFeedback(null);
                              setExportArchive(null);
                              setPendingAction({
                                kind: "tool-installation",
                                createdAt: createNow(),
                                sessionId: activeSkillSessionId,
                                toolInstallationPlan: plan
                              });
                            }}
                          >
                            {candidate.kind === "install"
                              ? `准备安装 ${plan.name}`
                              : "生成 adapter"}
                          </button>
                        );
                      })}
                  </div>
                </div>
              ) : null}
              <SkillResultPanel
                skillPackage={skillPackagePreview}
                report={skillGenerationReport}
                verification={verificationResult ?? undefined}
                onVerify={verifyCurrentSkillPackage}
                onRegenerate={regenerateSkillPackage}
                onOpenDirectory={() =>
                  requestPendingAction(
                    "open-directory",
                    skillPackagePreview,
                    activeSkillSessionId,
                    setPendingAction,
                    setActionFeedback,
                    setExportArchive
                  )
                }
                onInstallCodex={
                  skillGenerationReport.status === "failed"
                    ? undefined
                    : () =>
                        requestPendingAction(
                          "codex",
                          skillPackagePreview,
                          activeSkillSessionId,
                          setPendingAction,
                          setActionFeedback,
                          setExportArchive
                        )
                }
                onInstallClaude={
                  skillGenerationReport.status === "failed"
                    ? undefined
                    : () =>
                        requestPendingAction(
                          "claude",
                          skillPackagePreview,
                          activeSkillSessionId,
                          setPendingAction,
                          setActionFeedback,
                          setExportArchive
                        )
                }
                onExport={() =>
                  requestPendingAction(
                    "export",
                    skillPackagePreview,
                    activeSkillSessionId,
                    setPendingAction,
                    setActionFeedback,
                    setExportArchive
                  )
                }
              />
            </>
          ) : skillGenerationIntent && skillGenerationError && capabilityPlanPreview ? (
            <div className="tool-panel">
              <p>可基于已加载的任务模型和能力计划重新生成技能包。</p>
              <button type="button" onClick={regenerateSkillPackage}>
                重新生成技能包
              </button>
            </div>
          ) : skillGenerationIntent && !skillGenerationError ? (
            <div className="tool-panel" aria-live="polite">
              <p>正在通过 Python Agent 编排层生成技能包...</p>
            </div>
          ) : (
            <div className="tool-panel">
              <p>暂无已生成技能包。</p>
            </div>
          )}
        </section>
      ) : null}

      {view === "history" ? (
        <div className="workspace-stack">
          {actionFeedback ? (
            <div className="tool-panel action-feedback" role="status">
              <p>{actionFeedback}</p>
              {confirmedAction ? (
                <p>已确认动作：{confirmedAction.kind}</p>
              ) : null}
            </div>
          ) : null}
          {historyLoadError ? (
            <div className="tool-panel error-panel" role="alert">
              <p>历史加载失败：{historyLoadError}</p>
            </div>
          ) : null}
          {pendingAction?.kind === "delete-session" ? (
            <ActionConfirmationPanel
              action={pendingAction}
              onConfirm={() => {
                const copy = describePendingAction(pendingAction);
                setConfirmedAction({
                  kind: pendingAction.kind,
                  sessionId: pendingAction.sessionId,
                  confirmedAt: createNow(),
                  riskAccepted: copy.riskWarnings.length > 0
                });
                const action = pendingAction;
                setPendingAction(null);
                historyLoadRequestIdRef.current += 1;
                skillGenerationRequestIdRef.current += 1;
                void performConfirmedDeleteAction({
                  action,
                  onDeleted: (sessionId) => {
                    deletedSessionIdsRef.current = deletedSessionIdsRef.current.includes(sessionId)
                      ? deletedSessionIdsRef.current
                      : [...deletedSessionIdsRef.current, sessionId];
                    setDeletedSessionIds((sessionIds) =>
                      sessionIds.includes(sessionId) ? sessionIds : [...sessionIds, sessionId]
                    );
                    if (
                      sessionId === activeSkillSessionId ||
                      sessionId === openedHistorySessionId
                    ) {
                      setSkillGenerationIntent(null);
                      setCapabilityPlanPreview(null);
                      setSkillPackagePreview(null);
                      setSkillGenerationReport(null);
                      setVerificationResult(null);
                      setSkillGenerationError(null);
                      setActiveSkillSessionId(state.currentSession.id);
                      setOpenedHistorySessionId(null);
                      setExportArchive(null);
                      setPendingAction(null);
                      setConfirmedAction(null);
                    }
                  },
                  setActionFeedback
                });
              }}
              onCancel={() => {
                const copy = describePendingAction(pendingAction);
                setActionFeedback(copy.cancelledMessage);
                setConfirmedAction(null);
                setPendingAction(null);
              }}
            />
          ) : null}
          <RunHistory
            sessions={getVisibleHistorySessions({
              historySessions,
              currentSession: state.currentSession,
              deletedSessionIds
            })}
            onOpenSession={(session) => {
              setActionFeedback(null);
              setConfirmedAction(null);
              setPendingAction(null);
              const requestId = historyLoadRequestIdRef.current + 1;
              historyLoadRequestIdRef.current = requestId;
              void openHistorySession({
                sessionId: session.id,
                requestId,
                shouldApply: (loadedSessionId) =>
                  historyLoadRequestIdRef.current === requestId &&
                  !deletedSessionIdsRef.current.includes(session.id) &&
                  !deletedSessionIdsRef.current.includes(loadedSessionId),
                setTraceEvents,
                setTask,
                setSkillGenerationIntent,
                setCapabilityPlanPreview,
                setSkillPackagePreview,
                setSkillGenerationReport,
                setVerificationResult,
                setSkillGenerationError,
                setActiveSkillSessionId,
                setOpenedHistorySessionId,
                setView
              });
            }}
            onDeleteSession={(session) => {
              setActionFeedback(null);
              setConfirmedAction(null);
              setPendingAction({
                kind: "delete-session",
                sessionId: session.id,
                sessionRootPath: session.artifacts.rootPath,
                createdAt: createNow()
              });
            }}
            onLoadMore={() => {
              if (historyIsLoadingMore || !historyCanLoadMore) {
                return;
              }
              setHistoryIsLoadingMore(true);
              setHistoryLoadError(null);
              invoke<unknown[]>("list_sessions_page", {
                offset: historyPageOffset,
                limit: HISTORY_PAGE_SIZE
              })
                .then((entries) => {
                  const summaries = createHistorySessionSummaries(entries);
                  setHistorySessions((current) =>
                    mergeHistorySessionSummaries(current, summaries)
                  );
                  setHistoryPageOffset((offset) => offset + entries.length);
                  setHistoryCanLoadMore(entries.length >= HISTORY_PAGE_SIZE);
                })
                .catch((error) => {
                  setHistoryLoadError(error instanceof Error ? error.message : String(error));
                })
                .finally(() => {
                  setHistoryIsLoadingMore(false);
                });
            }}
            hasMore={historyCanLoadMore}
            isLoadingMore={historyIsLoadingMore}
          />
        </div>
      ) : null}
    </main>
  );
}

async function loadInitialHistorySessions(): Promise<{
  summaries: HistorySessionSummary[];
  nextOffset: number;
  canLoadMore: boolean;
}> {
  try {
    const entries = await invoke<unknown[]>("list_sessions_page", {
      offset: 0,
      limit: HISTORY_PAGE_SIZE
    });
    return {
      summaries: createHistorySessionSummaries(entries),
      nextOffset: entries.length,
      canLoadMore: entries.length >= HISTORY_PAGE_SIZE
    };
  } catch {
    const entries = await invoke<unknown[]>("list_sessions");
    return {
      summaries: createHistorySessionSummaries(entries),
      nextOffset: entries.length,
      canLoadMore: false
    };
  }
}

function mergeHistorySessionSummaries(
  current: HistorySessionSummary[],
  incoming: HistorySessionSummary[]
): HistorySessionSummary[] {
  const byId = new Map<string, HistorySessionSummary>();

  for (const entry of [...current, ...incoming]) {
    const existing = byId.get(entry.session.id);
    if (!existing || entry.session.updatedAt > existing.session.updatedAt) {
      byId.set(entry.session.id, entry);
    }
  }

  return [...byId.values()].sort((left, right) =>
    right.session.updatedAt.localeCompare(left.session.updatedAt)
  );
}

function requestPendingAction(
  kind: PendingActionKind,
  skillPackage: SkillPackage,
  sessionId: string,
  setPendingAction: (action: PendingAction) => void,
  setActionFeedback: (message: string | null) => void,
  setExportArchive: (
    archive: { path: string; sessionId: string; packageName: string } | null
  ) => void
) {
  setActionFeedback(null);
  if (kind !== "export") {
    setExportArchive(null);
  }
  setPendingAction({
    kind,
    skillPackageId: skillPackage.id,
    sessionId,
    sourceDir: skillPackage.rootDir,
    targetRoot: getInstallTargetLabel(kind),
    createdAt: createNow()
  });
}

function getVisibleHistorySessions({
  historySessions,
  currentSession,
  deletedSessionIds
}: {
  historySessions: HistorySessionSummary[];
  currentSession: RecordingSession;
  deletedSessionIds: string[];
}): (HistorySessionSummary | RecordingSession)[] {
  if (historySessions.length > 0) {
    return historySessions.filter(
      (entry) => !deletedSessionIds.includes(entry.session.id)
    );
  }

  return deletedSessionIds.includes(currentSession.id) ? [] : [currentSession];
}

async function openHistorySession({
  sessionId,
  requestId,
  shouldApply,
  setTraceEvents,
  setTask,
  setSkillGenerationIntent,
  setCapabilityPlanPreview,
  setSkillPackagePreview,
  setSkillGenerationReport,
  setVerificationResult,
  setSkillGenerationError,
  setActiveSkillSessionId,
  setOpenedHistorySessionId,
  setView
}: {
  sessionId: string;
  requestId: number;
  shouldApply: (loadedSessionId: string, requestId: number) => boolean;
  setTraceEvents: (events: TraceEvent[]) => void;
  setTask: (task: TaskModel | null) => void;
  setSkillGenerationIntent: (task: TaskModel | null) => void;
  setCapabilityPlanPreview: (
    plan: CapabilityPlan | null
  ) => void;
  setSkillPackagePreview: (skillPackage: SkillPackage | null) => void;
  setSkillGenerationReport: (report: SkillGenerationReport | null) => void;
  setVerificationResult: (verification: VerificationResult | null) => void;
  setSkillGenerationError: (message: string | null) => void;
  setActiveSkillSessionId: (sessionId: string) => void;
  setOpenedHistorySessionId: (sessionId: string | null) => void;
  setView: (view: View) => void;
}) {
  try {
    const loaded = createLoadedHistorySession(
      await invoke("load_session_artifacts", { sessionId })
    );
    if (!shouldApply(loaded.session.id, requestId)) {
      return;
    }
    setTraceEvents(loaded.traceEvents);
    setTask(loaded.taskModel);
    setSkillGenerationIntent(loaded.taskModel);
    setCapabilityPlanPreview(loaded.capabilityPlan);
    setSkillPackagePreview(loaded.skillPackage);
    setSkillGenerationReport(loaded.generationReport);
    setVerificationResult(loaded.verification);
    setSkillGenerationError(
      loaded.skillPackage && loaded.generationReport
        ? null
        : "历史会话缺少技能包或生成报告，无法预览；可以在任务模型和能力计划存在时重新生成。"
    );
    setActiveSkillSessionId(loaded.session.id);
    setOpenedHistorySessionId(loaded.session.id);
    setView("skills");
  } catch (error) {
    if (!shouldApply(sessionId, requestId)) {
      return;
    }
    setSkillGenerationError(
      `打开历史会话失败：${error instanceof Error ? error.message : String(error)}`
    );
    setView("skills");
  }
}

async function performConfirmedSkillAction({
  action,
  skillPackage,
  setActionFeedback,
  setExportArchive
}: {
  action: PendingAction;
  skillPackage: SkillPackage;
  setActionFeedback: (message: string | null) => void;
  setExportArchive: (
    archive: { path: string; sessionId: string; packageName: string } | null
  ) => void;
}) {
  try {
    if (action.kind === "export") {
      if (!action.sessionId) {
        setActionFeedback("导出失败：当前动作缺少会话 ID。请重新生成技能包后再试。");
        return;
      }
      const archivePath = await invoke<string>("export_skill_package", {
        sessionId: action.sessionId,
        packageName: skillPackage.name
      });
      setExportArchive({
        path: archivePath,
        sessionId: action.sessionId,
        packageName: skillPackage.name
      });
      setActionFeedback(`导出完成：${archivePath}`);
      return;
    }

    if (action.kind === "tool-installation") {
      if (!action.toolInstallationPlan) {
        setActionFeedback("外部工具执行失败：缺少结构化安装计划。");
        return;
      }
      const record = await invoke<ToolInstallationRecord>("execute_tool_installation", {
        input: {
          plan: action.toolInstallationPlan,
          userConfirmed: true,
          dryRun: false
        }
      });
      if (record.status === "succeeded") {
        if (record.reviewRequired) {
          setActionFeedback(`adapter 已写入，等待审查或验证：${record.installedPath}`);
        } else {
          setActionFeedback(`外部工具安装完成：${record.installedPath}`);
        }
      } else {
        const failureReason = (record.failureReason ?? record.stderr) || "未知错误";
        setActionFeedback(
          `外部工具安装失败：${failureReason}。回滚建议：${record.rollback.join("；")}`
        );
      }
      return;
    }

    setExportArchive(null);
    const sourceDir = action.sourceDir ?? skillPackage.rootDir;
    if (!sourceDir) {
      setActionFeedback("操作失败：当前技能包缺少本地目录路径。请重新生成技能包后再试。");
      return;
    }

    if (action.kind === "open-directory") {
      if (!action.sessionId) {
        setActionFeedback("操作失败：当前动作缺少会话 ID。请重新生成技能包后再试。");
        return;
      }
      await invoke("open_skill_directory", {
        sessionId: action.sessionId,
        packageName: skillPackage.name
      });
      setActionFeedback(`已打开技能目录：${sourceDir}`);
      return;
    }

    if (action.kind === "codex" || action.kind === "claude") {
      if (!action.sessionId) {
        setActionFeedback("操作失败：当前动作缺少会话 ID。请重新生成技能包后再试。");
        return;
      }
      const installedPath = await invoke<string>("install_skill", {
        input: {
          sessionId: action.sessionId,
          packageName: skillPackage.name,
          target: action.kind === "codex" ? "codex" : "claudeCode"
        }
      });
      setActionFeedback(`安装完成：${installedPath}`);
      return;
    }

    setActionFeedback("操作失败：当前动作暂不支持在技能页执行。");
  } catch (error) {
    if (action.kind === "tool-installation") {
      setActionFeedback(
        `外部工具执行失败：${error instanceof Error ? error.message : String(error)}。执行记录未生成；请检查安装计划、会话目录和权限后重试。`
      );
      return;
    }
    setActionFeedback(`操作失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function openExportArchiveDirectory({
  exportArchive,
  setActionFeedback
}: {
  exportArchive: { path: string; sessionId: string; packageName: string };
  setActionFeedback: (message: string | null) => void;
}) {
  try {
    await invoke("open_export_archive_directory", {
      sessionId: exportArchive.sessionId,
      packageName: exportArchive.packageName
    });
    setActionFeedback(`已打开导出目录：${exportArchive.path}`);
  } catch (error) {
    setActionFeedback(`打开导出目录失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function persistVerificationResult({
  sessionId,
  verification,
  setActionFeedback
}: {
  sessionId: string;
  verification: VerificationResult;
  setActionFeedback: (message: string | null) => void;
}) {
  try {
    await invoke("save_verification_result", {
      sessionId,
      verification
    });
  } catch (error) {
    setActionFeedback(
      `验证结果保存失败：${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function runSkillVerification({
  sessionId,
  skillPackage,
  setVerificationResult,
  setActionFeedback,
  createdAt,
  mode,
  verificationModelConfig
}: {
  sessionId: string;
  skillPackage: SkillPackage;
  setVerificationResult: (verification: VerificationResult | null) => void;
  setActionFeedback: (message: string | null) => void;
  createdAt: string;
  mode: VerificationMode;
  verificationModelConfig: ModelConfig;
}) {
  try {
    const normalizedVerificationModelConfig = normalizeModelConfig(verificationModelConfig);
    await registerModelSecret(
      MODEL_SECRET_REFS.verification,
      normalizedVerificationModelConfig.apiKey
    );
    const verification = await invoke<VerificationResult>("verify_skill", {
      input: {
        sessionId,
        packageName: skillPackage.name,
        mode,
        verificationModelConfig: modelConfigForPythonHost(
          normalizedVerificationModelConfig,
          MODEL_SECRET_REFS.verification
        )
      }
    });
    setVerificationResult(verification);
    setActionFeedback(
      verification.status === "passed" && verification.mode === "basic"
        ? "基础验证通过；如需普通安装请启用真实沙箱验证后重新验证。"
        : verification.status === "passed"
          ? "沙盒验证通过。"
        : `沙盒验证失败：${verification.errorMessage ?? verification.message}`
    );
  } catch (error) {
    const fallback = verifySkillPackage(skillPackage, { createdAt });
    setVerificationResult(fallback);
    await persistVerificationResult({
      sessionId,
      verification: fallback,
      setActionFeedback
    });
    setActionFeedback(
      `${mode === "sandbox" ? "沙盒验证" : "基础验证"}无法启动，已保存结构预检结果：${
        describePipelineErrorForModel(error, "skill-verification", verificationModelConfig)
      }`
    );
  }
}

async function performConfirmedDeleteAction({
  action,
  onDeleted,
  setActionFeedback
}: {
  action: PendingAction;
  onDeleted: (sessionId: string) => void;
  setActionFeedback: (message: string | null) => void;
}) {
  if (!action.sessionId) {
    setActionFeedback("删除失败：缺少会话 ID。");
    return;
  }

  try {
    await invoke("delete_session", {
      sessionId: action.sessionId
    });
    onDeleted(action.sessionId);
    setActionFeedback(`会话已删除：${action.sessionId}`);
  } catch (error) {
    setActionFeedback(`删除失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function getInstallTargetLabel(kind: PendingActionKind): string | undefined {
  if (kind === "codex") {
    return CODEX_INSTALL_TARGET_LABEL;
  }
  if (kind === "claude") {
    return CLAUDE_INSTALL_TARGET_LABEL;
  }
  return undefined;
}

function createToolInstallationPlanFromCandidate(
  candidate: CapabilityPlan["candidates"][number],
  sessionId: string
): ToolInstallationPlan {
  if (candidate.kind === "generate") {
    return {
      id: `generate-adapter-${sanitizePlanId(sessionId)}`,
      sessionId,
      name: "generated-adapter",
      kind: "customAdapter",
      source: candidate.source,
      version: candidate.version,
      checksum: null,
      checksumDescription: "本地生成代码，需人工审查和后续验证。",
      command: null,
      writeLocations: ["adapters/generated-adapter.ts"],
      uninstall: "删除 adapters/generated-adapter.ts 后重新生成。",
      risks: candidate.risks,
      rollback: ["删除 adapters/generated-adapter.ts 后重新生成。"],
      adapter: {
        relativePath: "adapters/generated-adapter.ts",
        content: [
          "// Generated by Mimic. Review and verify before execution.",
          "export const adapterName = 'generated-adapter';",
          "export async function run() {",
          "  throw new Error('Adapter requires review and implementation before execution.');",
          "}",
          ""
        ].join("\n")
      }
    };
  }

  const { kind, packageName } = inferInstallTarget(candidate.source, candidate.title);
  const version = candidate.version || "latest";
  const packageSpec = version === "latest" || version === "suggestion"
    ? packageName
    : `${packageName}@${version}`;
  const command = commandForInstall(kind, packageSpec);
  return {
    id: `install-${sanitizePlanId(packageName)}`,
    sessionId,
    name: packageName,
    kind,
    source: candidate.source,
    version,
    checksum: null,
    checksumDescription: candidate.verification || "安装前使用包管理器元数据和版本锁定信息校验。",
    command,
    writeLocations: [writeLocationForKind(kind)],
    uninstall: uninstallForKind(kind, packageName),
    risks: candidate.risks,
    rollback: [uninstallForKind(kind, packageName), "安装失败时保留执行记录中的 stdout/stderr 和 exit code 以便排查。"],
    adapter: null
  };
}

function inferInstallTarget(
  source: string,
  title: string
): { kind: Exclude<ToolInstallationPlan["kind"], "customAdapter">; packageName: string } {
  const match = source.match(/^(brew|npm|pip|uv|cargo):([a-zA-Z0-9._@/-]+)$/);
  if (match) {
    return {
      kind: match[1] as Exclude<ToolInstallationPlan["kind"], "customAdapter">,
      packageName: sanitizePackageName(match[2])
    };
  }
  const titleName = title.split("：").pop() ?? "suggested-tool";
  return {
    kind: "npm",
    packageName: sanitizePackageName(titleName)
  };
}

function commandForInstall(
  kind: Exclude<ToolInstallationPlan["kind"], "customAdapter">,
  packageSpec: string
) {
  if (kind === "brew") {
    return { program: "brew", args: ["install", packageSpec] };
  }
  if (kind === "pip") {
    return { program: "pip", args: ["install", "--user", packageSpec] };
  }
  if (kind === "uv") {
    return { program: "uv", args: ["tool", "install", packageSpec] };
  }
  if (kind === "cargo") {
    return { program: "cargo", args: ["install", packageSpec] };
  }
  return { program: "npm", args: ["install", "--global", packageSpec] };
}

function writeLocationForKind(kind: ToolInstallationPlan["kind"]): string {
  if (kind === "customAdapter") {
    return "adapters/generated-adapter.ts";
  }
  if (kind === "brew") {
    return "Homebrew prefix";
  }
  if (kind === "pip") {
    return "user Python site-packages/bin";
  }
  if (kind === "uv") {
    return "uv tool directory";
  }
  if (kind === "cargo") {
    return "Cargo bin directory";
  }
  return "global npm prefix";
}

function uninstallForKind(kind: ToolInstallationPlan["kind"], packageName: string): string {
  if (kind === "brew") {
    return `brew uninstall ${packageName}`;
  }
  if (kind === "pip") {
    return `pip uninstall ${packageName}`;
  }
  if (kind === "uv") {
    return `uv tool uninstall ${packageName}`;
  }
  if (kind === "cargo") {
    return `cargo uninstall ${packageName}`;
  }
  if (kind === "customAdapter") {
    return "删除生成的 adapter 文件。";
  }
  return `npm uninstall --global ${packageName}`;
}

function sanitizePackageName(value: string): string {
  const normalized = value.trim().replace(/[^a-zA-Z0-9._@/-]/g, "-");
  return normalized.length > 0 ? normalized : "suggested-tool";
}

function sanitizePlanId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/-+/g, "-");
}

function applyModelConfig(
  modelConfig: ModelConfig,
  dispatch: Dispatch<Parameters<typeof sessionReducer>[1]>
) {
  saveStoredModelConfig(modelConfig);
  dispatch({
    type: "setModelConfig",
    modelConfig
  });
}

type ModelConfigPurpose =
  | "video-understanding"
  | "skill-generation"
  | "skill-verification";

const MODEL_CONFIG_PURPOSE_LABELS: Record<ModelConfigPurpose, string> = {
  "video-understanding": "视频理解模型",
  "skill-generation": "Skill 生成模型",
  "skill-verification": "Skill 验证模型"
};

function getModelConfigIssue(
  purpose: ModelConfigPurpose,
  modelConfig: ModelConfig
): string | null {
  const label = MODEL_CONFIG_PURPOSE_LABELS[purpose];
  const model = modelConfig.model.trim();

  if (!model) {
    return `${label}未配置：缺少模型名。`;
  }

  if (modelConfig.provider === "local") {
    return `${label}未配置：请选择真实模型 provider。`;
  }

  if (modelConfig.provider === "custom" && !modelConfig.endpoint?.trim()) {
    return `${label}未配置：Custom provider 缺少 Endpoint。`;
  }

  if (!modelConfig.apiKey?.trim()) {
    return `${label}未配置：缺少 API Key。`;
  }

  if (purpose === "video-understanding" && !modelConfig.allowVideoUpload) {
    return `${label}未配置：未允许上传视频。`;
  }

  return null;
}

function describePipelineErrorForModel(
  error: unknown,
  purpose: ModelConfigPurpose,
  modelConfig: ModelConfig
): string {
  const label = MODEL_CONFIG_PURPOSE_LABELS[purpose];
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof PipelineError && error.code === "api-key-unavailable") {
    return `${label}未配置：${message}`;
  }

  if (error instanceof PipelineError && error.code === "missing-model-config") {
    return `${label}未配置：${message}`;
  }

  if (error instanceof PipelineError && error.code === "video-upload-disabled") {
    return `${label}未配置：未允许上传视频。`;
  }

  return message;
}

function createAnalysisKey(
  session: RecordingSession,
  modelConfig: ModelConfig,
  contextEvents: ContextEvent[]
): string {
  return [
    session.id,
    session.updatedAt,
    modelConfig.id,
    modelConfig.provider,
    modelConfig.model,
    modelConfig.endpoint ?? "",
    modelConfig.apiKey ? "configured" : "",
    modelConfig.temperature ?? "",
    modelConfig.topP ?? "",
    modelConfig.maxOutputTokens ?? "",
    modelConfig.maxVideoSeconds,
    modelConfig.frameSampleRate,
    modelConfig.allowVideoUpload,
    modelConfig.allowContextUpload,
    ...contextEvents.map((event) =>
      [
        event.id,
        event.timestampMs,
        event.source,
        event.summary,
        event.sensitivity
      ].join("|")
    )
  ].join(":");
}

function createAnalysisObservations(
  session: RecordingSession,
  contextEvents: ContextEvent[]
): Observation[] {
  const videoPath = getSessionVideoPath(session);
  const goal = session.goalDescription.trim() || DEFAULT_TASK_GOAL;
  const sourceKind = session.videoSource?.kind === "upload" ? "upload" : "recording";
  const videoSummary =
    sourceKind === "upload"
      ? "上传视频已导入，准备构建任务时间线。"
      : "录制视频已保存，准备构建任务时间线。";

  return [
    {
      timestampMs: 0,
      source: "video",
      summary: videoSummary,
      evidence: [
        {
          source: "video",
          summary: `${sourceKind === "upload" ? "上传视频路径" : "录制视频路径"} ${videoPath ?? "未知视频路径"}`,
          framePath: videoPath ?? undefined
        }
      ]
    },
    {
      timestampMs: 1000,
      source: "user",
      summary: `用户目标描述：${goal}`,
      evidence: [
        {
          source: "accessibility",
          summary: "目标描述文本"
        }
      ]
    },
    ...contextEvents.map(contextEventToObservation)
  ];
}

function contextEventToObservation(event: ContextEvent): Observation {
  return {
    timestampMs: event.timestampMs,
    source: event.source,
    summary: event.summary,
    payload: event.payload,
    sensitivity: event.sensitivity,
    evidence: [
      {
        source: event.source,
        eventId: event.id,
        summary: event.summary
      }
    ]
  };
}

function getSessionVideoPath(session: RecordingSession): string | null {
  if (session.videoSource?.kind === "recording") {
    return session.videoSource.recordingPath;
  }

  if (session.videoSource?.kind === "upload") {
    return session.videoSource.importedPath;
  }

  return session.artifacts.videoPath;
}

type GenerateSkillInvokeResult = {
  skillPackageDir: string;
  reportPath: string;
  files: {
    path: string;
    bytes?: number | null;
    contentPreview?: string | null;
  }[];
  report: {
    status?: "succeeded" | "failed";
    files?: (
      | string
      | {
          path: string;
          bytes?: number | null;
          contentPreview?: string | null;
        }
    )[];
    checks?: { name: string; status: "passed" | "failed"; message: string }[];
    inputSummary?: string[];
    suggestions?: string[];
    agentRequest?: {
      agent?: string;
      requiredSkill?: string;
      runtimeNote?: string;
      summary?: string[];
      prompt?: string;
    };
    failureStage?: string | null;
    errorMessage?: string | null;
    createdAt?: string | null;
    runtime?: SkillGenerationReport["runtime"];
    stdoutSummary?: string | null;
    stderrSummary?: string | null;
  };
};

async function generateSkillPreview(
  task: TaskModel,
  capabilityPlan: CapabilityPlan,
  sessionId: string,
  authorizationSummary: Record<string, unknown>,
  agentModelConfig: ModelConfig
): Promise<{ skillPackage: SkillPackage; report: SkillGenerationReport }> {
  const normalizedAgentModelConfig = normalizeModelConfig(agentModelConfig);
  await registerModelSecret(MODEL_SECRET_REFS.agent, normalizedAgentModelConfig.apiKey);
  const result = await invoke<GenerateSkillInvokeResult>("generate_skill", {
    input: {
      sessionId,
      taskModel: task,
      capabilityPlan,
      agentModelConfig: modelConfigForPythonHost(
        normalizedAgentModelConfig,
        "mimic://agent-model-config/api-key"
      ),
      authorizationSummary,
      verificationStrategy: {
        status: "planned",
        checks: capabilityPlan.candidates.map((candidate) => candidate.verification)
      },
      traceSummary: {
        keyActions: task.keyActions,
        contextEventSummaries: task.evidence
      }
    }
  });
  const name = normalizeSkillNameFromPath(result.skillPackageDir) || normalizeSkillName(task.goal);
  const createdAt = createNow();
  const reportFiles = result.report.files ?? result.files;
  const files = reportFiles.map((file) =>
    typeof file === "string"
      ? { path: file, content: "" }
      : {
          path: file.path,
          content: file.contentPreview ?? ""
        }
  );
  const skillPackage = createSkillPackage({
    id: `skill-${sessionId}`,
    name,
    createdAt,
    rootDir: result.skillPackageDir,
    files: files.length > 0 ? files : [{ path: "generation-report.json", content: result.report.errorMessage ?? "" }],
    metadata: {
      generatedBy: {
        agent: result.report.agentRequest?.agent ?? "anthropic",
        orchestrator: "python",
        usedSkill: result.report.agentRequest?.requiredSkill ?? "skill-creator"
      }
    }
  });
  const report: SkillGenerationReport = {
    id: `generation-${sessionId}`,
    skillPackageId: skillPackage.id,
    status: result.report.status ?? "succeeded",
    createdAt: result.report.createdAt ?? createdAt,
    inputSummary: result.report.inputSummary ?? [`Task model: ${task.goal}`],
    failureStage: result.report.failureStage ?? null,
    files: files.map((file) => file.path),
    checks: result.report.checks ?? [],
    errorMessage: result.report.errorMessage ?? null,
    suggestions: result.report.suggestions ?? ["验证通过后再选择安装目标。"],
    runtime: result.report.runtime,
    stdoutSummary: result.report.stdoutSummary ?? null,
    stderrSummary: result.report.stderrSummary ?? null,
    agentRequest: {
      agent: result.report.agentRequest?.agent ?? "anthropic",
      requiredSkill: result.report.agentRequest?.requiredSkill ?? "skill-creator",
      runtimeNote: result.report.agentRequest?.runtimeNote ?? "Python Agent 编排层请求 Anthropic skill-creator。",
      summary: result.report.agentRequest?.summary ?? ["使用 Anthropic skill-creator 技能创建/更新技能。"],
      prompt: result.report.agentRequest?.prompt
    }
  };

  return { skillPackage, report };
}

function buildAuthorizationSummary(
  session: RecordingSession,
  permissions: PermissionStates
): Record<string, unknown> {
  return {
    status: Object.values(session.collectors).some(
      (collector) => collector.enabled && !collector.authorized
    )
      ? "degraded"
      : "ready",
    notes: "由 Mimic 前端根据设置、采集器开关和能力计划生成。",
    collectors: Object.fromEntries(
      Object.entries(session.collectors).map(([collector, state]) => [
        collector,
        {
          enabled: state.enabled,
          authorized: state.authorized,
          permission: COLLECTOR_PERMISSION_KEYS[collector as CollectorKey] ?? null
        }
      ])
    ),
    permissions: Object.fromEntries(
      Object.entries(permissions).map(([permission, state]) => [
        permission,
        {
          status: state.status,
          checkedAt: state.checkedAt,
          reason: state.reason,
          degradation: state.degradation ?? null
        }
      ])
    )
  };
}

function upsertProgressStep(
  steps: PipelineProgressStep[],
  id: string,
  label: string,
  patch: ProgressStepPatch
): PipelineProgressStep[] {
  const nextStep: PipelineProgressStep = {
    id,
    label,
    status: patch.status ?? "pending",
    detail: patch.detail,
    artifacts: patch.artifacts
  };
  const existingIndex = steps.findIndex((step) => step.id === id);

  if (existingIndex === -1) {
    return [...steps, nextStep];
  }

  return steps.map((step, index) =>
    index === existingIndex
      ? {
          ...step,
          label,
          status: patch.status ?? step.status,
          detail: patch.detail ?? step.detail,
          artifacts:
            id === "video-analysis" && patch.artifacts
              ? mergeVideoAnalysisArtifacts(step.artifacts, patch.artifacts)
              : patch.artifacts ?? step.artifacts
        }
      : step
  );
}

function mergeVideoAnalysisArtifacts(
  currentArtifacts: PipelineProgressArtifact[] | undefined,
  nextArtifacts: PipelineProgressArtifact[]
): PipelineProgressArtifact[] {
  const streamedArtifacts = (currentArtifacts ?? []).filter((artifact) =>
    artifact.label.startsWith("执行过程 ")
  );
  return [...streamedArtifacts, ...nextArtifacts];
}

function appendAnalysisAgentEvent(
  steps: PipelineProgressStep[],
  event: VideoAnalysisAgentEvent
): PipelineProgressStep[] {
  const existingStep = steps.find((step) => step.id === "video-analysis");
  const existingArtifacts = existingStep?.artifacts ?? [];
  const existingEventCount = existingArtifacts.filter((artifact) =>
    artifact.label.startsWith("执行过程 ")
  ).length;
  const nextArtifacts = [
    ...existingArtifacts,
    {
      label: `执行过程 ${existingEventCount + 1}: ${event.label}`,
      value: event.message
    }
  ].slice(-12);
  const status =
    event.type === "agent.failed"
      ? "failed"
      : event.type === "agent.finished"
        ? "done"
        : existingStep?.status === "done"
          ? "done"
          : "running";

  return upsertProgressStep(steps, "video-analysis", "视频分析 Agent", {
    status,
    detail: event.message,
    artifacts: nextArtifacts
  });
}

function createSessionArtifactList(session: RecordingSession): PipelineProgressArtifact[] {
  return [
    ["会话目录", session.artifacts.rootPath],
    ["视频文件", session.artifacts.videoPath],
    ["上下文事件", session.artifacts.contextEventsPath],
    ["关键帧目录", session.artifacts.keyframesPath],
    ["OCR 文件", session.artifacts.ocrPath],
    ["时间线文件", session.artifacts.tracePath],
    ["任务模型文件", session.artifacts.taskModelPath],
    ["能力计划文件", session.artifacts.capabilityPlanPath],
    ["技能包目录", session.artifacts.skillPackagePath],
    ["验证报告", session.artifacts.verificationPath]
  ]
    .filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[1].length > 0
    )
    .map(([label, value]) => ({ label, value }));
}

function createVideoUnderstandingArtifacts({
  session,
  modelConfig,
  keyframePaths
}: {
  session: RecordingSession;
  modelConfig: ModelConfig;
  keyframePaths: string[];
}): PipelineProgressArtifact[] {
  return [
    { label: "模型供应商", value: modelConfig.provider },
    { label: "模型", value: modelConfig.model },
    { label: "完整视频上传", value: modelConfig.allowVideoUpload ? "启用" : "关闭" },
    { label: "上下文上传", value: modelConfig.allowContextUpload ? "启用" : "关闭" },
    ...createSessionArtifactList(session),
    ...keyframePaths.slice(0, 8).map((path, index) => ({
      label: `关键帧 ${index + 1}`,
      value: path
    }))
  ];
}

function readTaskWorkflow(task: TaskModel): unknown[] {
  const maybeWorkflow = (task as TaskModel & { workflow?: unknown }).workflow;
  return Array.isArray(maybeWorkflow) ? maybeWorkflow : [];
}

function countTaskWorkflowSteps(task: TaskModel): number {
  return readTaskWorkflow(task).length;
}

function summarizeTaskModel(task: TaskModel): string {
  return JSON.stringify(
    {
      goal: task.goal,
      keyActions: task.keyActions,
      workflow: readTaskWorkflow(task),
      confidence: task.confidence
    },
    null,
    2
  );
}

function createSkillGenerationArtifacts(
  skillPackage: SkillPackage,
  report: SkillGenerationReport
): PipelineProgressArtifact[] {
  const reportFiles = report.files.map((file) =>
    typeof file === "string" ? file : file.path
  );
  return [
    { label: "技能名称", value: skillPackage.name },
    { label: "技能目录", value: skillPackage.rootDir ?? "未返回" },
    { label: "生成状态", value: report.status },
    { label: "生成 Agent", value: report.agentRequest?.agent ?? "未返回" },
    { label: "使用技能", value: report.agentRequest?.requiredSkill ?? "skill-creator" },
    ...reportFiles.slice(0, 10).map((path, index) => ({
      label: `生成文件 ${index + 1}`,
      value: path
    }))
  ];
}

function createVerificationArtifacts(
  verification: VerificationResult
): PipelineProgressArtifact[] {
  return [
    { label: "验证模式", value: verification.mode },
    { label: "验证状态", value: verification.status },
    { label: "验证命令", value: verification.command },
    { label: "JSON 报告", value: verification.reportArtifacts.jsonPath },
    { label: "Markdown 报告", value: verification.reportArtifacts.markdownPath },
    ...verification.checkedOutputs.slice(0, 8).map((output, index) => ({
      label: `检查产物 ${index + 1}`,
      value: output
    }))
  ];
}

function normalizeSkillNameFromPath(path: string): string | null {
  const segments = path.split(/[\\/]/).filter(Boolean);
  const name = segments.length > 0 ? segments[segments.length - 1] : undefined;
  return name && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name : null;
}

function normalizeSkillName(goal: string): string {
  const compact = goal.trim().toLowerCase();
  if (compact.includes("浏览器") && compact.includes("摘要")) {
    return "organize-browser-research-and-summarize";
  }
  const words = compact.match(/[a-z0-9]+/g) ?? ["mimic", "generated", "skill"];
  return words.join("-").slice(0, 63).replace(/-+$/g, "") || "mimic-generated-skill";
}
