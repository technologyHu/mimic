import type { ModelConfig } from "../core/artifacts";

export type HostModelConfigPayload = Omit<ModelConfig, "apiKey"> & {
  apiKeyRef?: string;
};

export function modelConfigForPythonHost(
  config: ModelConfig,
  apiKeyRef = "mimic://model-config/api-key"
): HostModelConfigPayload {
  const { apiKey: _apiKey, ...safeConfig } = config;
  return {
    ...safeConfig,
    ...(config.apiKey?.trim() ? { apiKeyRef } : {})
  };
}

export function stripModelConfigSecretsForHost<T extends Record<string, unknown>>(
  config: T
): Omit<T, "apiKey"> {
  const { apiKey: _apiKey, ...safeConfig } = config;
  return safeConfig;
}
