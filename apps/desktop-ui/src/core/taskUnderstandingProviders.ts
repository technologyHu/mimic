import type { ModelConfig } from "./artifacts";
import type { TaskUnderstandingProvider } from "./pipeline";
import {
  createHttpTaskUnderstandingProvider,
  localTaskUnderstandingProvider
} from "../model/providers";

export type TaskUnderstandingProviderRegistry = Partial<
  Record<ModelConfig["provider"], TaskUnderstandingProvider>
>;

export const defaultTaskUnderstandingProviderRegistry: TaskUnderstandingProviderRegistry = {
  openai: createHttpTaskUnderstandingProvider(),
  anthropic: createHttpTaskUnderstandingProvider(),
  gemini: createHttpTaskUnderstandingProvider(),
  glm: createHttpTaskUnderstandingProvider(),
  qwen: createHttpTaskUnderstandingProvider(),
  local: localTaskUnderstandingProvider,
  custom: createHttpTaskUnderstandingProvider()
};

export function createTaskUnderstandingProvider(
  modelConfig: ModelConfig,
  registry: TaskUnderstandingProviderRegistry = defaultTaskUnderstandingProviderRegistry
): TaskUnderstandingProvider {
  return registry[modelConfig.provider] ?? localTaskUnderstandingProvider;
}
