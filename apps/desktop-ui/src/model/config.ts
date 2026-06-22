import {
  createDefaultModelConfig,
  type ModelConfig,
  type ModelProvider
} from "../core/artifacts";

const MODEL_PROVIDERS: ModelProvider[] = [
  "openai",
  "anthropic",
  "gemini",
  "glm",
  "qwen",
  "local",
  "custom"
];

type ModelConfigFile = Partial<ModelConfig>;

export function parseModelConfigFile(contents: string): ModelConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw new Error("模型配置文件不是有效 JSON。");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("模型配置文件必须是对象。");
  }

  return parseModelConfigObject(parsed);
}

function parseModelConfigObject(parsed: unknown): ModelConfigFile {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("模型配置文件必须是对象。");
  }

  const input = parsed as Record<string, unknown>;
  const config: ModelConfigFile = {};
  applyAnthropicEnvConfig(input, config);

  if (input.id !== undefined) {
    config.id = readString(input.id, "id");
  }
  if (input.provider !== undefined) {
    const provider = readString(input.provider, "provider") as ModelProvider;
    if (!MODEL_PROVIDERS.includes(provider)) {
      throw new Error(`不支持的模型供应商：${provider}`);
    }
    config.provider = provider;
  }
  if (input.model !== undefined) {
    config.model = readString(input.model, "model");
  }
  if (input.endpoint !== undefined) {
    config.endpoint = readEndpoint(input.endpoint);
  }
  if (input.apiKey !== undefined) {
    config.apiKey = readApiKey(input.apiKey, "apiKey");
  }
  if (input.allowVideoUpload !== undefined) {
    config.allowVideoUpload = readBoolean(input.allowVideoUpload, "allowVideoUpload");
  }
  if (input.allowContextUpload !== undefined) {
    config.allowContextUpload = readBoolean(input.allowContextUpload, "allowContextUpload");
  }
  if (input.maxVideoSeconds !== undefined) {
    config.maxVideoSeconds = readPositiveNumber(input.maxVideoSeconds, "maxVideoSeconds");
  }
  if (input.frameSampleRate !== undefined) {
    config.frameSampleRate = readNonNegativeNumber(input.frameSampleRate, "frameSampleRate");
  }
  if (input.temperature !== undefined) {
    config.temperature = readBoundedNumber(input.temperature, "temperature", 0, 2);
  }
  if (input.topP !== undefined) {
    config.topP = readBoundedNumber(input.topP, "topP", 0, 1);
  }
  if (input.maxOutputTokens !== undefined) {
    config.maxOutputTokens = readPositiveNumber(input.maxOutputTokens, "maxOutputTokens");
  }

  return config;
}

function applyAnthropicEnvConfig(
  input: Record<string, unknown>,
  config: ModelConfigFile
): void {
  const env = input.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    return;
  }

  const anthropicEnv = env as Record<string, unknown>;
  const apiKey = readEnvString(anthropicEnv, "ANTHROPIC_AUTH_TOKEN");
  const baseUrl = readEnvString(anthropicEnv, "ANTHROPIC_BASE_URL");
  const model =
    readEnvString(anthropicEnv, "ANTHROPIC_DEFAULT_SONNET_MODEL") ??
    readEnvString(anthropicEnv, "ANTHROPIC_DEFAULT_OPUS_MODEL") ??
    readEnvString(anthropicEnv, "ANTHROPIC_DEFAULT_HAIKU_MODEL") ??
    readEnvString(anthropicEnv, "ANTHROPIC_REASONING_MODEL") ??
    readEnvString(anthropicEnv, "ANTHROPIC_SMALL_FAST_MODEL");

  if (!apiKey && !baseUrl && !model) {
    return;
  }

  config.provider = "anthropic";
  if (apiKey) {
    config.apiKey = validateApiKey(apiKey);
  }
  if (baseUrl) {
    config.endpoint = readEndpoint(normalizeAnthropicMessagesEndpoint(baseUrl));
  }
  if (model) {
    config.model = model;
  }
}

export function mergeModelConfig(
  fileConfig: Partial<ModelConfig> | null | undefined,
  frontendConfig: Partial<ModelConfig> = {}
): ModelConfig {
  return createDefaultModelConfig({
    ...parseModelConfigObject(fileConfig ?? {}),
    ...parseModelConfigObject(frontendConfig)
  });
}

export function normalizeModelConfig(input: Partial<ModelConfig>): ModelConfig {
  return createDefaultModelConfig(parseModelConfigObject(input));
}

export function validateApiKey(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("API Key 不能为空。");
  }

  return trimmed;
}

export function maskApiKey(value: string | undefined): string {
  if (!value) {
    return "未设置";
  }
  const trimmed = value.trim();
  if (trimmed.length <= 8) {
    return "已设置：***";
  }
  return `已设置：${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function readString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`模型配置字段 ${field} 必须是非空字符串。`);
  }
  return value;
}

function readEnvString(env: Record<string, unknown>, field: string): string | undefined {
  const value = env[field];
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return readString(value, `env.${field}`).trim();
}

function readOptionalString(value: unknown, field: string): string | undefined {
  if (value === null || value === "") {
    return undefined;
  }
  return readString(value, field);
}

function readApiKey(value: unknown, field: string): string | undefined {
  if (value === null || value === "") {
    return undefined;
  }
  return validateApiKey(readString(value, field));
}

function readEndpoint(value: unknown): string | undefined {
  const endpoint = readOptionalString(value, "endpoint");
  if (!endpoint) {
    return undefined;
  }
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new Error("模型配置字段 endpoint 必须是 http/https URL。");
  }
  return endpoint;
}

function normalizeAnthropicMessagesEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("模型配置字段 endpoint 必须是 http/https URL。");
  }
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/v1/messages";
  }
  return url.toString();
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`模型配置字段 ${field} 必须是布尔值。`);
  }
  return value;
}

function readPositiveNumber(value: unknown, field: string): number {
  return readBoundedNumber(value, field, Number.MIN_VALUE, Number.POSITIVE_INFINITY);
}

function readNonNegativeNumber(value: unknown, field: string): number {
  return readBoundedNumber(value, field, 0, Number.POSITIVE_INFINITY);
}

function readBoundedNumber(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(`模型配置字段 ${field} 超出允许范围。`);
  }
  return value;
}
