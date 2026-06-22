import type { ModelConfig, TaskModel } from "../core/artifacts";
import { localTaskUnderstandingProvider as coreLocalTaskUnderstandingProvider } from "../core/localTaskUnderstandingProvider";
import {
  applyUploadPolicy,
  PipelineError,
  type TaskUnderstandingInput,
  type TaskUnderstandingProvider
} from "../core/pipeline";

type ProviderFetch = typeof fetch;

export type HttpTaskUnderstandingProviderOptions = {
  fetch?: ProviderFetch;
  readMediaArtifact?: (
    sessionId: string,
    path: string
  ) => Promise<{ dataUrl: string; mimeType: string }>;
  readVideoArtifact?: (
    sessionId: string,
    path: string
  ) => Promise<{ dataUrl: string; mimeType: string }>;
};

type ProviderEndpoint = {
  url: string;
  headers: Record<string, string>;
  secrets: string[];
};

export const localTaskUnderstandingProvider = coreLocalTaskUnderstandingProvider;

export type ModelConnectionTestResult = {
  ok: boolean;
  message: string;
};

export function createHttpTaskUnderstandingProvider(
  options: HttpTaskUnderstandingProviderOptions = {}
): TaskUnderstandingProvider {
  const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);

  return {
    async understandTask(input, config) {
      if (config.provider === "local") {
        return localTaskUnderstandingProvider.understandTask(input, config);
      }

      if (!fetchImpl) {
        throw new PipelineError(
          "missing-model-config",
          "当前运行环境没有可用的 fetch，无法调用真实模型 provider。"
        );
      }

      const preparedInput = applyUploadPolicy(input, config);
      const endpoint = resolveProviderEndpoint(config);
      const body = await buildProviderPayload(
        preparedInput,
        config,
        options.readMediaArtifact,
        options.readVideoArtifact
      );
      let response: Response;

      try {
        response = await fetchImpl(endpoint.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...endpoint.headers
          },
          body: JSON.stringify(body)
        });
      } catch (error) {
        throw new PipelineError("network-error", "模型 provider 网络请求失败。", {
          provider: config.provider,
          cause: error instanceof Error ? error.message : String(error)
        });
      }

      const responseText = await readProviderResponseText(response, {
        provider: config.provider,
        model: config.model,
        url: endpoint.url,
        secrets: endpoint.secrets,
        phase: "task-understanding"
      });
      if (!response.ok) {
        throw new PipelineError("provider-error", "模型 provider 返回错误状态。", {
          provider: config.provider,
          status: response.status,
          body: summarizeProviderBody(responseText, endpoint.secrets)
        });
      }

      const json = parseProviderJson(responseText);
      return extractTaskModel(json, config.provider);
    }
  };
}

export async function testModelConnection(
  config: ModelConfig,
  options: { fetch?: ProviderFetch } = {}
): Promise<ModelConnectionTestResult> {
  if (config.provider === "local") {
    return { ok: true, message: "Local provider 不需要 API Key。" };
  }

  const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
  if (!fetchImpl) {
    throw new PipelineError(
      "missing-model-config",
      "当前运行环境没有可用的 fetch，无法测试模型连接。"
    );
  }

  const endpoint = resolveProviderEndpoint(config);
  const body = buildConnectionTestPayload(config);
  let response: Response;
  try {
    response = await fetchImpl(endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...endpoint.headers
      },
      body: JSON.stringify(body)
    });
  } catch (error) {
    throw new PipelineError("network-error", "模型连接测试网络请求失败。", {
      provider: config.provider,
      cause: error instanceof Error ? error.message : String(error)
    });
  }

  const responseText = await readProviderResponseText(response, {
    provider: config.provider,
    model: config.model,
    url: endpoint.url,
    secrets: endpoint.secrets,
    phase: "connection-test"
  }).catch(() => "");
  if (!response.ok) {
    throw new PipelineError("provider-error", "模型连接测试失败。", {
      provider: config.provider,
      status: response.status,
      body: summarizeProviderBody(responseText, endpoint.secrets)
    });
  }

  return { ok: true, message: "模型连接成功。" };
}

function buildConnectionTestPayload(config: ModelConfig): Record<string, unknown> {
  const prompt = "Return only the word ok.";
  if (config.provider === "openai") {
    return {
      model: config.model,
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      max_output_tokens: 8
    };
  }
  if (config.provider === "anthropic") {
    return {
      model: config.model,
      max_tokens: 8,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }]
    };
  }
  if (config.provider === "gemini") {
    return {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 8 }
    };
  }
  if (config.provider === "glm" || config.provider === "qwen") {
    return {
      model: config.model,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      max_tokens: 8
    };
  }
  return {
    provider: config.provider,
    model: config.model,
    input: prompt,
    maxOutputTokens: 8
  };
}

export async function buildProviderPayload(
  input: TaskUnderstandingInput,
  config: ModelConfig,
  readMediaArtifact?: HttpTaskUnderstandingProviderOptions["readMediaArtifact"],
  readVideoArtifact?: HttpTaskUnderstandingProviderOptions["readVideoArtifact"]
) {
  const inference = {
    temperature: config.temperature,
    topP: config.topP,
    maxOutputTokens: config.maxOutputTokens
  };
  const compactInput = {
    sessionId: input.sessionId,
    goalDescription: input.goalDescription,
    videoSourceKind: input.videoSourceKind,
    videoPath: input.videoPath,
    keyframePaths: input.keyframePaths,
    ocrText: input.ocrText,
    traceEvents: input.traceEvents,
    contextEvents: input.contextEvents,
    constraints: input.constraints,
    risks: input.risks
  };

  const mediaArtifacts =
    config.allowVideoUpload && readMediaArtifact
      ? await loadMediaArtifacts(input, readMediaArtifact)
      : [];
  const videoArtifact =
    config.allowVideoUpload && readVideoArtifact && shouldLoadFullVideoArtifact(config.provider)
      ? await loadVideoArtifact(input, readVideoArtifact)
      : null;

  if (config.provider === "openai") {
    return {
      model: config.model,
      temperature: config.temperature,
      top_p: config.topP,
      max_output_tokens: config.maxOutputTokens,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: buildTaskPrompt(compactInput)
            },
            ...mediaArtifacts.map((artifact) => ({
              type: "input_image",
              image_url: artifact.dataUrl
            }))
          ]
        }
      ],
      text: {
        format: {
          type: "json_object"
        }
      }
    };
  }

  if (config.provider === "anthropic") {
    return {
      model: config.model,
      max_tokens: config.maxOutputTokens ?? 1200,
      temperature: config.temperature,
      top_p: config.topP,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: buildTaskPrompt(compactInput)
            },
            ...mediaArtifacts.map((artifact) => ({
              type: "image",
              source: {
                type: "base64",
                media_type: artifact.mimeType,
                data: artifact.dataUrl.split(",", 2)[1] ?? ""
              }
            }))
          ]
        }
      ]
    };
  }

  if (config.provider === "gemini") {
    return {
      contents: [
        {
          role: "user",
          parts: [
            ...buildGeminiVideoParts(videoArtifact),
            {
              text: buildTaskPrompt(compactInput)
            }
          ]
        }
      ],
      generationConfig: {
        temperature: config.temperature,
        topP: config.topP,
        maxOutputTokens: config.maxOutputTokens,
        responseMimeType: "application/json"
      }
    };
  }

  if (config.provider === "glm" || config.provider === "qwen") {
    return {
      model: config.model,
      messages: [
        {
          role: "user",
          content: [
            ...buildOpenAiCompatibleVideoParts(videoArtifact, config.provider),
            {
              type: "text",
              text: buildTaskPrompt(compactInput)
            }
          ]
        }
      ],
      temperature: config.temperature,
      top_p: config.topP,
      max_tokens: config.maxOutputTokens
    };
  }

  return {
    provider: config.provider,
    model: config.model,
    inference,
    input: compactInput,
    responseFormat: "mimic.taskModel.v1",
    videoArtifact: videoArtifact
      ? {
          dataUrl: videoArtifact.dataUrl,
          mimeType: videoArtifact.mimeType
        }
      : null
  };
}

function resolveProviderEndpoint(config: ModelConfig): ProviderEndpoint {
  if (config.provider === "custom") {
    const endpoint = config.endpoint;
    if (!endpoint) {
      throw new PipelineError(
        "missing-model-config",
        "Custom provider 需要配置 endpoint。"
      );
    }

    const apiKey = readConfigApiKey(config);
    if (!apiKey) {
      throw new PipelineError(
        "api-key-unavailable",
        "真实模型 provider 需要配置 API Key。"
      );
    }

    return {
      url: endpoint,
      headers: {
        authorization: `Bearer ${apiKey}`
      },
      secrets: [apiKey]
    };
  }

  const apiKey = readConfigApiKey(config);
  if (!apiKey) {
    throw new PipelineError(
      "api-key-unavailable",
      "真实模型 provider 需要配置 API Key。"
    );
  }

  if (config.provider === "openai") {
    const url = assertOfficialProviderEndpoint(
      config.endpoint ?? "https://api.openai.com/v1/responses",
      "api.openai.com",
      "OpenAI"
    );
    return {
      url,
      headers: {
        authorization: `Bearer ${apiKey}`
      },
      secrets: [apiKey]
    };
  }

  if (config.provider === "anthropic") {
    const url = config.endpoint
      ? assertHttpProviderEndpoint(
          normalizeAnthropicMessagesEndpoint(config.endpoint),
          "Anthropic"
        )
      : assertOfficialProviderEndpoint(
          "https://api.anthropic.com/v1/messages",
          "api.anthropic.com",
          "Anthropic"
        );
    return {
      url,
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      secrets: [apiKey]
    };
  }

  if (config.provider === "gemini") {
    const url = assertOfficialProviderEndpoint(
      config.endpoint ??
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          config.model
        )}:generateContent`,
      "generativelanguage.googleapis.com",
      "Gemini"
    );
    return {
      url,
      headers: {
        "x-goog-api-key": apiKey
      },
      secrets: [apiKey]
    };
  }

  if (config.provider === "glm") {
    const url = assertOfficialProviderEndpoint(
      config.endpoint ?? "https://open.bigmodel.cn/api/paas/v4/chat/completions",
      "open.bigmodel.cn",
      "GLM"
    );
    return {
      url,
      headers: {
        authorization: `Bearer ${apiKey}`
      },
      secrets: [apiKey]
    };
  }

  if (config.provider === "qwen") {
    const url = assertOfficialProviderEndpoint(
      config.endpoint ?? "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      "dashscope.aliyuncs.com",
      "Qwen"
    );
    return {
      url,
      headers: {
        authorization: `Bearer ${apiKey}`
      },
      secrets: [apiKey]
    };
  }

  throw new PipelineError("missing-model-config", "不支持的真实模型 provider。", {
    provider: config.provider
  });
}

function assertOfficialProviderEndpoint(
  endpoint: string,
  expectedHost: string,
  providerName: string
): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PipelineError(
      "missing-model-config",
      `${providerName} provider endpoint 配置不可用。`
    );
  }

  if (url.protocol !== "https:" || url.hostname !== expectedHost) {
    throw new PipelineError(
      "missing-model-config",
      `${providerName} provider 只能使用官方 endpoint；自定义 endpoint 请使用 custom provider。`
    );
  }

  return endpoint;
}

function assertHttpProviderEndpoint(endpoint: string, providerName: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PipelineError(
      "missing-model-config",
      `${providerName} provider endpoint 配置不可用。`
    );
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new PipelineError(
      "missing-model-config",
      `${providerName} provider endpoint 必须是 http/https URL。`
    );
  }

  return endpoint;
}

function normalizeAnthropicMessagesEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new PipelineError(
      "missing-model-config",
      "Anthropic provider endpoint 配置不可用。"
    );
  }
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/v1/messages";
  }
  return url.toString();
}

function readConfigApiKey(config: ModelConfig): string | undefined {
  const apiKey = config.apiKey?.trim();
  return apiKey || undefined;
}

async function loadMediaArtifacts(
  input: TaskUnderstandingInput,
  readMediaArtifact: NonNullable<HttpTaskUnderstandingProviderOptions["readMediaArtifact"]>
): Promise<{ dataUrl: string; mimeType: string }[]> {
  const artifacts = await Promise.all(
    input.keyframePaths.map((path) => readMediaArtifact(input.sessionId, path))
  );
  return artifacts.filter((artifact) => artifact.dataUrl.startsWith("data:image/"));
}

async function loadVideoArtifact(
  input: TaskUnderstandingInput,
  readVideoArtifact: NonNullable<HttpTaskUnderstandingProviderOptions["readVideoArtifact"]>
): Promise<{ dataUrl: string; mimeType: string } | null> {
  if (!input.videoPath) {
    return null;
  }
  const artifact = await readVideoArtifact(input.sessionId, input.videoPath);
  return artifact.dataUrl.startsWith("data:video/") ? artifact : null;
}

function shouldLoadFullVideoArtifact(provider: ModelConfig["provider"]): boolean {
  return provider === "gemini" || provider === "glm" || provider === "qwen" || provider === "custom";
}

function buildGeminiVideoParts(
  videoArtifact: { dataUrl: string; mimeType: string } | null
): Array<Record<string, unknown>> {
  if (!videoArtifact) {
    return [];
  }
  return [
    {
      inline_data: {
        mime_type: videoArtifact.mimeType,
        data: dataUrlPayload(videoArtifact.dataUrl)
      }
    }
  ];
}

function buildOpenAiCompatibleVideoParts(
  videoArtifact: { dataUrl: string; mimeType: string } | null,
  provider: "glm" | "qwen"
): Array<Record<string, unknown>> {
  if (!videoArtifact) {
    return [];
  }
  if (provider === "glm") {
    return [
      {
        type: "video_url",
        video_url: {
          url: dataUrlPayload(videoArtifact.dataUrl)
        }
      }
    ];
  }
  return [
    {
      type: "video_url",
      video_url: {
        url: videoArtifact.dataUrl
      }
    }
  ];
}

function buildTaskPrompt(input: Record<string, unknown>): string {
  return [
    "你是 Mimic 的任务理解模型。请观看完整演示视频，并结合辅助的关键帧、OCR、URL、文件事件、剪贴板和终端上下文理解用户完成任务的过程。",
    "识别任务目的、输入输出、前置条件、关键动作、可忽略动作、证据和置信度。关键动作应面向后续用 API、CLI、文件和代码自动完成同类任务，而不是复述鼠标点击细节。",
    "任务模型应泛化具体任务输入，但必须保留完成任务的动作细节。goal 应描述可复用的任务类型和输入意图，不要把本次演示里的具体 case 当成任务本身；inputs 应概括输入的类型、来源和意图，例如“用户提供的查询主题/目标网页/待处理文件”，而不是只复述具体值。",
    "keyActions 必须提取可自动化复现的具体操作步骤，包括打开/切换工具、定位信息、选择命令、复制或填写内容、提交、保存、验证结果等动作细节；不要因为任务要通用化而把关键步骤写得过于宽泛。具体网站、页面标题、模型名、文件名、查询词、示例内容和一次性数据可以作为 evidence 或参数线索，但不要取代通用任务目标。",
    "完成任务实际使用的网站、应用、CLI、API、文档站或其它工具必须出现在 keyActions 中，并和对应动作绑定描述，例如“在 Google Translate 左侧文本框输入待翻译文本”或“在 Chrome 打开目标文档页面并定位 API 示例”。不要只写“打开工具”或“查询资料”而省略工具/网站名称。",
    "keyActions 中也不能包含本次 case 的具体输入值；保留控件位置、命令类型和操作意图，用抽象参数描述代替实际内容。例如写“在左侧文本框输入待翻译文本”，不要写“在左侧文本框输入 hello world”；写“在搜索框输入用户提供的查询主题”，不要写具体查询词。",
    "workflow 必须生成，并用字符串数组表示完整顺序工作流；每一步应是可执行、可复现的动作，包含使用的网站/工具和抽象输入参数。keyActions 可以是 workflow 的关键摘要，但不能代替 workflow。",
    "视频理解阶段不要生成风险，也不要返回 risks 字段。风险评估会在后续能力计划阶段处理。",
    "请只返回 JSON 对象，不要 Markdown 代码块、解释文字或额外字段。字段和类型必须严格符合 TaskModel：",
    '{"id":"string","goal":"string","inputs":["string"],"outputs":["string"],"preconditions":["string"],"keyActions":["string"],"workflow":["string"],"ignoredActions":["string"],"evidence":["string"],"confidence":0.8}',
    "inputs、outputs、preconditions、keyActions、workflow、ignoredActions、evidence 必须始终是字符串数组，即使只有一项也要写成数组。",
    "Mimic 自身的录制边界动作必须忽略：不要把开始录屏、开始录制、录制中状态确认、结束录制、停止录制、返回 Mimic 点击结束录制等动作写入 keyActions；如果画面中出现这些动作，只能写入 ignoredActions。",
    "evidence 字段应引用视频时间线、关键帧、OCR 或上下文事件中的具体证据；confidence 必须在 0 到 1 之间。",
    "输入如下：",
    JSON.stringify(input)
  ].join("\n");
}

function dataUrlPayload(dataUrl: string): string {
  return dataUrl.split(",", 2)[1] ?? dataUrl;
}

function parseProviderJson(responseText: string): unknown {
  try {
    return JSON.parse(responseText);
  } catch {
    throw new PipelineError("invalid-model-output", "模型 provider 响应不是有效 JSON。");
  }
}

function extractTaskModel(json: unknown, provider: ModelConfig["provider"]): TaskModel {
  const candidate =
    provider === "openai"
      ? extractOpenAiTaskModel(json)
      : provider === "anthropic"
        ? extractAnthropicTaskModel(json)
        : provider === "gemini"
          ? extractGeminiTaskModel(json)
          : provider === "glm" || provider === "qwen"
            ? extractChatCompletionTaskModel(json)
            : extractCustomTaskModel(json);

  assertTaskModel(candidate);
  return normalizeVideoTaskModel(candidate);
}

function extractGeminiTaskModel(json: unknown): unknown {
  if (!json || typeof json !== "object") {
    return json;
  }
  const response = json as Record<string, unknown>;
  if (response.taskModel !== undefined) {
    return response.taskModel;
  }
  const candidates = response.candidates;
  if (Array.isArray(candidates)) {
    const text = candidates
      .map((candidate) => {
        if (!candidate || typeof candidate !== "object") {
          return "";
        }
        const content = (candidate as Record<string, unknown>).content;
        if (!content || typeof content !== "object") {
          return "";
        }
        const parts = (content as Record<string, unknown>).parts;
        if (!Array.isArray(parts)) {
          return "";
        }
        return parts
          .map((part) =>
            part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
              ? (part as Record<string, string>).text
              : ""
          )
          .join("");
      })
      .join("");
    if (text.trim()) {
      return parseEmbeddedTaskJson(text);
    }
  }
  return response;
}

function extractChatCompletionTaskModel(json: unknown): unknown {
  if (!json || typeof json !== "object") {
    return json;
  }
  const response = json as Record<string, unknown>;
  if (response.taskModel !== undefined) {
    return response.taskModel;
  }
  const choices = response.choices;
  if (Array.isArray(choices)) {
    const text = choices
      .map((choice) => {
        if (!choice || typeof choice !== "object") {
          return "";
        }
        const message = (choice as Record<string, unknown>).message;
        if (!message || typeof message !== "object") {
          return "";
        }
        const content = (message as Record<string, unknown>).content;
        return typeof content === "string" ? content : "";
      })
      .join("");
    if (text.trim()) {
      return parseEmbeddedTaskJson(text);
    }
  }
  return response;
}

function extractOpenAiTaskModel(json: unknown): unknown {
  if (!json || typeof json !== "object") {
    return json;
  }

  const response = json as Record<string, unknown>;
  if (typeof response.output_text === "string") {
    return parseEmbeddedTaskJson(response.output_text);
  }
  if (response.taskModel !== undefined) {
    return response.taskModel;
  }
  return response;
}

function extractAnthropicTaskModel(json: unknown): unknown {
  if (!json || typeof json !== "object") {
    return json;
  }

  const response = json as Record<string, unknown>;
  if (response.taskModel !== undefined) {
    return response.taskModel;
  }
  const content = response.content;
  if (Array.isArray(content)) {
    const text = content
      .map((item) =>
        item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string"
          ? (item as Record<string, string>).text
          : ""
      )
      .join("");
    if (text.trim()) {
      return parseEmbeddedTaskJson(text);
    }
  }
  return response;
}

function extractCustomTaskModel(json: unknown): unknown {
  if (json && typeof json === "object" && "taskModel" in json) {
    return (json as { taskModel: unknown }).taskModel;
  }
  return json;
}

function parseEmbeddedTaskJson(text: string): unknown {
  const candidate = extractJsonText(text);
  try {
    return JSON.parse(candidate);
  } catch {
    throw new PipelineError(
      "invalid-model-output",
      "模型 provider 未返回可解析的任务模型 JSON。"
    );
  }
}

function extractJsonText(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]?.trim()) {
    return fenced[1].trim();
  }

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return trimmed;
  }

  const start = trimmed.indexOf("{");
  if (start < 0) {
    return trimmed;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "\"") {
      inString = !inString;
      continue;
    }
    if (inString) {
      continue;
    }
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(start, index + 1);
      }
    }
  }

  return trimmed;
}

function assertTaskModel(value: unknown): asserts value is TaskModel {
  if (!value || typeof value !== "object") {
    throwInvalidModel("模型输出不是对象。");
  }

  const candidate = value as Partial<TaskModel>;
  for (const field of ["id", "goal"] as const) {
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

function normalizeVideoTaskModel(task: TaskModel): TaskModel {
  const recordingNormalized = ignoreMimicRecordingBoundaryActions(task);
  const { risks: _risks, ...withoutRisks } = recordingNormalized;
  const workflow =
    Array.isArray(recordingNormalized.workflow) && recordingNormalized.workflow.every(isString)
      ? recordingNormalized.workflow
      : [];

  return {
    ...withoutRisks,
    workflow: workflow.length > 0 ? workflow : [...recordingNormalized.keyActions]
  };
}

function ignoreMimicRecordingBoundaryActions(task: TaskModel): TaskModel {
  const boundaryActions = task.keyActions.filter(isMimicRecordingBoundaryAction);
  if (boundaryActions.length === 0) {
    return task;
  }

  return {
    ...task,
    keyActions: task.keyActions.filter((action) => !isMimicRecordingBoundaryAction(action)),
    ignoredActions: uniqueStrings([...task.ignoredActions, ...boundaryActions])
  };
}

function isMimicRecordingBoundaryAction(action: string): boolean {
  const mentionsMimicOrRecording = /mimic|录制会话|录屏|录制/i.test(action);
  if (!mentionsMimicOrRecording) {
    return false;
  }

  return /开始录屏|开始录制|启动录屏|启动录制|录制中|结束录制|停止录制|结束录屏|停止录屏/.test(
    action
  );
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function throwInvalidModel(message: string): never {
  throw new PipelineError("invalid-model-output", message);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function summarizeProviderBody(body: string, secrets: string[] = []): string {
  return redactSensitiveText(body, secrets).slice(0, 500);
}

async function readProviderResponseText(
  response: Response,
  context: {
    provider: ModelConfig["provider"];
    model: string;
    url: string;
    secrets: string[];
    phase: "connection-test" | "task-understanding";
  }
): Promise<string> {
  if (!response.body?.getReader) {
    const text = await response.text();
    logProviderResponseChunk(text, context);
    logProviderResponseComplete(text, context);
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      text += chunk;
      logProviderResponseChunk(chunk, context);
    }
    const tail = decoder.decode();
    if (tail) {
      text += tail;
      logProviderResponseChunk(tail, context);
    }
  } catch (error) {
    throw new PipelineError("provider-error", "读取模型 provider 响应失败。", {
      provider: context.provider,
      cause: error instanceof Error ? redactSensitiveText(error.message, context.secrets) : "unknown"
    });
  }
  logProviderResponseComplete(text, context);
  return text;
}

function logProviderResponseChunk(
  chunk: string,
  context: {
    provider: ModelConfig["provider"];
    model: string;
    url: string;
    secrets: string[];
    phase: "connection-test" | "task-understanding";
  }
) {
  if (!chunk) {
    return;
  }
  console.info(
    `[Mimic model stream] ${context.phase} ${context.provider}/${context.model} chunk:`,
    redactSensitiveText(chunk, context.secrets)
  );
}

function logProviderResponseComplete(
  text: string,
  context: {
    provider: ModelConfig["provider"];
    model: string;
    url: string;
    secrets: string[];
    phase: "connection-test" | "task-understanding";
  }
) {
  console.info(
    `[Mimic model stream] ${context.phase} ${context.provider}/${context.model} complete:`,
    {
      endpoint: redactSensitiveText(context.url, context.secrets),
      status: text ? "received" : "empty",
      length: text.length,
      body: summarizeProviderBody(text, context.secrets)
    }
  );
}

function redactSensitiveText(value: string, secrets: string[] = []): string {
  let redacted = value;
  for (const secret of secrets) {
    if (secret) {
      redacted = redacted.split(secret).join("[redacted-secret]");
    }
  }
  return redacted
    .replace(/\bsk-[A-Za-z0-9_-]+/g, "[redacted-secret]")
    .replace(/Bearer\s+[A-Za-z0-9._:-]+/gi, "Bearer [redacted]")
    .replace(/\/[^"\s]+\/(sessions|keyframes)\/[^"\s]+/g, "[redacted-path]")
    .replace(/https?:\/\/[^"\s]+/g, "[redacted-url]");
}
