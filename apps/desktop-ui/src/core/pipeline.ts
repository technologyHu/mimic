import type {
  ContextEvent,
  ContextEventSource,
  ModelConfig,
  RecordingSession,
  Sensitivity,
  TaskModel,
  TraceEvent,
  TraceEventKind,
  TraceEvidence
} from "./artifacts";

export type Observation = {
  timestampMs: number;
  source: ContextEventSource | "video" | "user";
  summary: string;
  payload?: Record<string, unknown>;
  evidence?: TraceEvidence[];
  sensitivity?: Sensitivity;
};

export type TaskUnderstandingInput = {
  sessionId: string;
  goalDescription: string;
  videoPath: string | null;
  videoSourceKind: "recording" | "upload";
  keyframePaths: string[];
  ocrText: string[];
  traceEvents: TraceEvent[];
  contextEvents: ContextEvent[];
  constraints: string[];
  risks: string[];
};

export type TaskUnderstandingProvider = {
  understandTask(input: TaskUnderstandingInput, config: ModelConfig): Promise<TaskModel>;
};

export type TaskUnderstandingModelProvider = TaskUnderstandingProvider;

export type KeyframeArtifact = {
  id: string;
  timestampMs: number;
  path: string;
  summary: string;
};

export type OcrItem = {
  id: string;
  timestampMs: number;
  frameId?: string;
  framePath?: string;
  text: string;
  confidence?: number;
  evidenceSummary?: string;
};

export type OcrReport = {
  status: "succeeded" | "degraded";
  adapter: string;
  items: OcrItem[];
  reason?: string;
};

export type VideoPreprocessResult = {
  sessionId: string;
  keyframesDir: string;
  keyframes: KeyframeArtifact[];
  ocrPath: string;
  ocr: OcrReport;
  tracePath: string;
  traceEvents: TraceEvent[];
  degradations: string[];
};

export type BuildReviewTraceInput = {
  session: RecordingSession;
  preprocess: VideoPreprocessResult | null;
  contextEvents: ContextEvent[];
};

export type PipelineErrorCode =
  | "missing-model-config"
  | "missing-video"
  | "api-key-unavailable"
  | "video-upload-disabled"
  | "invalid-model-output"
  | "provider-timeout"
  | "network-error"
  | "provider-error";

export class PipelineError extends Error {
  readonly code: PipelineErrorCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: PipelineErrorCode,
    message: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "PipelineError";
    this.code = code;
    this.details = { ...details };
  }
}

export type UnderstandTaskOptions = {
  session: RecordingSession;
  modelConfig: ModelConfig | null;
  provider: TaskUnderstandingProvider;
  traceEvents: TraceEvent[];
  contextEvents: ContextEvent[];
  keyframePaths: string[];
  ocrText: string[];
};

const DEFAULT_GOAL = "未命名任务";

export function buildTrace(observations: Observation[]): TraceEvent[] {
  return [...observations]
    .sort((left, right) => left.timestampMs - right.timestampMs)
    .map((observation, index) => {
      const summary = observation.summary;
      return {
        id: `trace-${index + 1}`,
        timestampMs: observation.timestampMs,
        kind: inferTraceEventKind(observation),
        summary,
        evidence: buildEvidence(observation),
        sensitivity: observation.sensitivity ?? "normal"
      };
    });
}

export function buildReviewTrace(input: BuildReviewTraceInput): TraceEvent[] {
  const observations: Observation[] = [
    ...videoPreprocessObservations(input.session, input.preprocess),
    userGoalObservation(input.session),
    ...input.contextEvents.map(contextEventToObservation),
    ...ocrObservations(input.preprocess)
  ];

  return buildTrace(observations);
}

export async function modelTask(
  input: TaskUnderstandingInput,
  config: ModelConfig,
  provider: TaskUnderstandingProvider
): Promise<TaskModel> {
  let output: TaskModel;
  const originalGoalDescription = input.goalDescription.trim();
  const preparedInput = applyUploadPolicy(
    {
      ...input,
      goalDescription: originalGoalDescription || DEFAULT_GOAL
    },
    config
  );

  try {
    output = await provider.understandTask(
      copyTaskUnderstandingInput(preparedInput),
      copyModelConfig(config)
    );
  } catch (error) {
    if (error instanceof PipelineError) {
      throw error;
    }
    throw new PipelineError("provider-error", "模型任务理解调用失败。", {
      cause: error instanceof Error ? error.message : String(error)
    });
  }

  assertTaskModel(output);

  let confidence = output.confidence;
  const hasEmptyTimeline = preparedInput.traceEvents.length === 0;

  if (!originalGoalDescription || output.goal.trim() === DEFAULT_GOAL) {
    confidence = Math.min(confidence, 0.55);
  }

  if (hasEmptyTimeline) {
    confidence = Math.min(confidence, 0.5);
  }

  const evidence = uniqueStrings([
    ...output.evidence,
    ...fallbackEvidence(preparedInput)
  ]);

  const { risks: _risks, ...outputWithoutRisks } = output;

  return {
    ...outputWithoutRisks,
    goal: output.goal.trim() || DEFAULT_GOAL,
    inputs: [...output.inputs],
    outputs: [...output.outputs],
    preconditions: [...output.preconditions],
    keyActions: [...output.keyActions],
    workflow: Array.isArray(output.workflow) ? [...output.workflow] : undefined,
    ignoredActions: [...output.ignoredActions],
    evidence,
    confidence
  };
}

export async function understandTask(options: UnderstandTaskOptions): Promise<TaskModel> {
  if (!options.modelConfig) {
    throw new PipelineError("missing-model-config", "模型配置缺失，无法开始任务理解。");
  }

  if (options.modelConfig.provider === "local") {
    throw new PipelineError(
      "missing-model-config",
      "录制/上传视频理解必须使用真实视频理解模型，请选择 Gemini、GLM、Qwen 或其它真实 provider。"
    );
  }

  const video = resolveVideoSource(options.session);
  if (!video.path) {
    throw new PipelineError("missing-video", "会话缺少可分析的视频路径。", {
      sessionId: options.session.id
    });
  }

  const goalDescription = options.session.goalDescription.trim();
  const constraints: string[] = [];
  const risks: string[] = [];
  const allowVideo = options.modelConfig.allowVideoUpload;
  const allowContext = options.modelConfig.allowContextUpload;

  if (!allowVideo) {
    throw new PipelineError(
      "video-upload-disabled",
      "录制/上传视频理解需要上传完整视频，请在模型设置中开启视频上传授权。"
    );
  }

  if (!allowContext) {
    constraints.push("上下文上传未授权，provider 输入已移除上下文事件和 OCR 文本。");
    risks.push("OCR、URL、剪贴板、文件路径和命令等上下文未提供给模型。");
  }

  const input: TaskUnderstandingInput = applyUploadPolicy({
    sessionId: options.session.id,
    goalDescription,
    videoPath: video.path,
    videoSourceKind: video.kind,
    keyframePaths: [...options.keyframePaths],
    ocrText: [...options.ocrText],
    traceEvents: options.traceEvents.map(copyTraceEvent),
    contextEvents: options.contextEvents.map(copyContextEvent),
    constraints,
    risks
  }, options.modelConfig);

  return modelTask(input, options.modelConfig, options.provider);
}

function inferTraceEventKind(observation: Observation): TraceEventKind {
  const summary = observation.summary.toLowerCase();

  if (summary.includes("ocr") || summary.includes("文字识别")) {
    return "ocr";
  }

  if (
    observation.source === "terminal" ||
    summary.includes("命令") ||
    summary.includes("command")
  ) {
    return "command";
  }

  if (
    observation.source === "browser-url" ||
    summary.includes("url") ||
    summary.includes("网址")
  ) {
    return "url";
  }

  if (observation.source === "file-event" || summary.includes("文件")) {
    return "file";
  }

  if (observation.source === "clipboard" || summary.includes("剪贴板")) {
    return "clipboard";
  }

  if (
    observation.source === "accessibility" ||
    summary.includes("输入") ||
    summary.includes("点击") ||
    summary.includes("键盘") ||
    summary.includes("鼠标")
  ) {
    return "input";
  }

  if (
    observation.source === "window-title" ||
    summary.includes("窗口") ||
    summary.includes("切换")
  ) {
    return "window";
  }

  if (observation.source === "video") {
    return "video-frame";
  }

  if (observation.source === "user" || summary.includes("用户备注")) {
    return "user-note";
  }

  return "context";
}

function buildEvidence(observation: Observation): TraceEvidence[] {
  if (observation.evidence) {
    return observation.evidence.map((evidence) => ({ ...evidence }));
  }

  return [
    {
      source: observation.source === "user" ? "accessibility" : observation.source,
      summary: buildEvidenceSummary(observation)
    }
  ];
}

function buildEvidenceSummary(observation: Observation): string {
  if (!observation.payload || Object.keys(observation.payload).length === 0) {
    return observation.summary;
  }

  return `${observation.summary} | payload: ${JSON.stringify(observation.payload)}`;
}

function videoPreprocessObservations(
  session: RecordingSession,
  preprocess: VideoPreprocessResult | null
): Observation[] {
  const sourceKind = session.videoSource?.kind === "upload" ? "upload" : "recording";
  const videoPath = resolveVideoSource(session).path;
  const videoSummary =
    sourceKind === "upload"
      ? "上传视频已导入并完成本地预处理。"
      : "录制视频已保存并完成本地预处理。";

  if (!preprocess || preprocess.keyframes.length === 0) {
    return [
      {
        timestampMs: 0,
        source: "video",
        summary: preprocess?.degradations.length
          ? `${videoSummary} 未抽取到关键帧：${preprocess.degradations.join("；")}`
          : videoSummary,
        evidence: [
          {
            source: "video",
            framePath: videoPath ?? undefined,
            summary: `${sourceKind === "upload" ? "上传视频路径" : "录制视频路径"} ${videoPath ?? "未知视频路径"}`
          }
        ]
      }
    ];
  }

  return preprocess.keyframes.map((keyframe) => ({
    timestampMs: keyframe.timestampMs,
    source: "video" as const,
    summary: keyframe.summary,
    evidence: [
      {
        source: "video" as const,
        framePath: keyframe.path,
        summary: `关键帧 ${keyframe.id} ${formatTraceTimestamp(keyframe.timestampMs)}：${keyframe.path}`
      }
    ]
  }));
}

function userGoalObservation(session: RecordingSession): Observation {
  const goal = session.goalDescription.trim() || DEFAULT_GOAL;
  return {
    timestampMs: 1,
    source: "user",
    summary: `用户目标描述：${goal}`,
    evidence: [
      {
        source: "accessibility",
        summary: "目标描述文本"
      }
    ]
  };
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

function ocrObservations(preprocess: VideoPreprocessResult | null): Observation[] {
  if (!preprocess) {
    return [];
  }

  if (preprocess.ocr.status === "degraded") {
    return [
      {
        timestampMs: Number.MAX_SAFE_INTEGER,
        source: "screen",
        summary: `OCR 降级：${preprocess.ocr.reason ?? "未配置可用 OCR adapter"}`,
        evidence: [
          {
            source: "video",
            summary: `OCR 报告 ${preprocess.ocrPath}`
          }
        ]
      }
    ];
  }

  return preprocess.ocr.items.map((item) => ({
    timestampMs: item.timestampMs,
    source: "screen" as const,
    summary: `OCR：${item.text}`,
    evidence: [
      {
        source: "video" as const,
        framePath: item.framePath,
        summary:
          item.evidenceSummary ??
          `OCR ${item.id}${item.frameId ? ` 关联 ${item.frameId}` : ""}：${item.text}`
      }
    ]
  }));
}

function formatTraceTimestamp(timestampMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(timestampMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function resolveVideoSource(
  session: RecordingSession
): { kind: "recording" | "upload"; path: string | null } {
  if (session.videoSource?.kind === "recording") {
    return { kind: "recording", path: session.videoSource.recordingPath };
  }

  if (session.videoSource?.kind === "upload") {
    return { kind: "upload", path: session.videoSource.importedPath };
  }

  return { kind: "recording", path: session.artifacts.videoPath };
}

export function applyUploadPolicy(
  input: TaskUnderstandingInput,
  config: ModelConfig
): TaskUnderstandingInput {
  const allowVideo = config.allowVideoUpload;
  const allowContext = config.allowContextUpload;

  return {
    ...input,
    videoPath: allowVideo ? input.videoPath : null,
    keyframePaths: allowVideo ? [...input.keyframePaths] : [],
    ocrText: allowVideo && allowContext ? [...input.ocrText] : [],
    traceEvents: redactTraceEvents(input.traceEvents, {
      allowVideo,
      allowContext
    }),
    contextEvents: allowContext ? input.contextEvents.map(copyContextEvent) : [],
    constraints: [...input.constraints],
    risks: [...input.risks]
  };
}

function redactTraceEvents(
  traceEvents: TraceEvent[],
  policy: { allowVideo: boolean; allowContext: boolean }
): TraceEvent[] {
  return traceEvents.map((event) => ({
    ...event,
    summary: redactTraceSummary(event, policy),
    sensitivity: redactTraceSensitivity(event, policy),
    evidence: event.evidence.map((evidence) => redactEvidence(evidence, policy))
  }));
}

function redactTraceSummary(
  event: TraceEvent,
  policy: { allowVideo: boolean; allowContext: boolean }
): string {
  if (!policy.allowContext) {
    return "上下文上传未授权，事件摘要已裁剪。";
  }

  if (!policy.allowVideo && isVideoDerivedTraceEvent(event)) {
    return "视频上传未授权，视频事件摘要已裁剪。";
  }

  return event.summary;
}

function redactTraceSensitivity(
  event: TraceEvent,
  policy: { allowVideo: boolean; allowContext: boolean }
): Sensitivity {
  if (!policy.allowContext) {
    return "normal";
  }

  if (!policy.allowVideo && isVideoDerivedTraceEvent(event)) {
    return "normal";
  }

  return event.sensitivity;
}

function redactEvidence(
  evidence: TraceEvidence,
  policy: { allowVideo: boolean; allowContext: boolean }
): TraceEvidence {
  const nextEvidence = { ...evidence };

  if (!policy.allowVideo && nextEvidence.source === "video") {
    delete nextEvidence.framePath;
    nextEvidence.summary = "视频上传未授权，视频证据已裁剪。";
    return nextEvidence;
  }

  if (!policy.allowContext) {
    nextEvidence.summary = "上下文上传未授权，证据摘要已裁剪。";
  }

  return nextEvidence;
}

function isVideoDerivedTraceEvent(event: TraceEvent): boolean {
  return (
    event.kind === "video-frame" ||
    event.kind === "ocr" ||
    event.evidence.some((evidence) => evidence.source === "video")
  );
}

function copyTaskUnderstandingInput(input: TaskUnderstandingInput): TaskUnderstandingInput {
  return {
    ...input,
    keyframePaths: [...input.keyframePaths],
    ocrText: [...input.ocrText],
    traceEvents: input.traceEvents.map(copyTraceEvent),
    contextEvents: input.contextEvents.map(copyContextEvent),
    constraints: [...input.constraints],
    risks: [...input.risks]
  };
}

function copyTraceEvent(event: TraceEvent): TraceEvent {
  return {
    ...event,
    evidence: event.evidence.map((evidence) => ({ ...evidence }))
  };
}

function copyContextEvent(event: ContextEvent): ContextEvent {
  return {
    ...event,
    payload: cloneJsonLikeRecord(event.payload)
  };
}

function copyModelConfig(config: ModelConfig): ModelConfig {
  return { ...config };
}

function fallbackEvidence(input: TaskUnderstandingInput): string[] {
  const traceEvidence = input.traceEvents.map((event) => event.id);
  const keyframeEvidence = input.keyframePaths.map((path) => `keyframe:${path}`);
  const contextEvidence = input.contextEvents.map((event) => event.id);
  return [...traceEvidence, ...keyframeEvidence, ...contextEvidence];
}

function assertTaskModel(value: TaskModel): asserts value is TaskModel {
  if (!value || typeof value !== "object") {
    throwInvalidModel("模型输出不是对象。");
  }

  const candidate = value as Partial<TaskModel>;
  const stringFields: Array<keyof Pick<TaskModel, "id" | "goal">> = ["id", "goal"];
  for (const field of stringFields) {
    if (typeof candidate[field] !== "string" || !candidate[field]?.trim()) {
      throwInvalidModel(`模型输出缺少 ${field}。`);
    }
  }

  for (const field of [
    "inputs",
    "outputs",
    "preconditions",
    "keyActions",
    "ignoredActions",
    "evidence"
  ] as const) {
    if (!Array.isArray(candidate[field]) || !candidate[field]?.every(isString)) {
      throwInvalidModel(`模型输出字段 ${field} 必须是字符串数组。`);
    }
  }

  if (
    typeof candidate.confidence !== "number" ||
    !Number.isFinite(candidate.confidence) ||
    candidate.confidence < 0 ||
    candidate.confidence > 1
  ) {
    throwInvalidModel("模型输出 confidence 必须在 0 到 1 之间。");
  }
}

function throwInvalidModel(message: string): never {
  throw new PipelineError("invalid-model-output", message);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function cloneJsonLikeRecord(payload: Record<string, unknown>): Record<string, unknown> {
  return cloneJsonLikeValue(payload) as Record<string, unknown>;
}

function cloneJsonLikeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneJsonLikeValue);
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key,
        cloneJsonLikeValue(nestedValue)
      ])
    );
  }

  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}
