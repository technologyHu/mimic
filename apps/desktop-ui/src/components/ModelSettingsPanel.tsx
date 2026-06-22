import type { ModelConfig, ModelProvider, VerificationMode } from "../core/artifacts";
import { maskApiKey } from "../model/config";

type ModelConfigPurpose =
  | "video-understanding"
  | "skill-generation"
  | "skill-verification";

type ModelConnectionStatus = {
  state: "idle" | "testing" | "success" | "failed";
  message: string;
};

type ModelSettingsPanelProps = {
  modelConfig: ModelConfig;
  onModelConfigChange: (modelConfig: ModelConfig) => void;
  agentModelConfig: ModelConfig;
  onAgentModelConfigChange: (modelConfig: ModelConfig) => void;
  skillVerificationModelConfig: ModelConfig;
  onSkillVerificationModelConfigChange: (modelConfig: ModelConfig) => void;
  useAgentModelForVerification: boolean;
  onUseAgentModelForVerificationChange: (useSameModel: boolean) => void;
  verificationMode: VerificationMode;
  onVerificationModeChange: (mode: VerificationMode) => void;
  connectionStatuses: Record<ModelConfigPurpose, ModelConnectionStatus>;
  onTestConnection: (purpose: ModelConfigPurpose, modelConfig: ModelConfig) => void;
};

const MODEL_PROVIDERS: ModelProvider[] = [
  "openai",
  "anthropic",
  "gemini",
  "glm",
  "qwen",
  "local",
  "custom"
];

function parseBoundedNumber(
  value: string,
  minimum: number,
  maximum = Number.POSITIVE_INFINITY
): number | null {
  if (value.trim() === "") {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return Math.min(maximum, Math.max(minimum, parsed));
}

function getModelConfigNotice(modelConfig: ModelConfig): string {
  if (modelConfig.provider === "local") {
    return "Local provider 仅使用本地启发式分析，不会调用真实视频理解模型。";
  }

  if (!modelConfig.apiKey) {
    return "真实 provider 需要 API Key；缺失时模型调用会失败。";
  }

  if (modelConfig.provider === "custom" && !modelConfig.endpoint) {
    return "Custom provider 需要 endpoint；缺失时分析会被阻止。";
  }

  if (!modelConfig.allowVideoUpload && !modelConfig.allowContextUpload) {
    return "视频和上下文上传均禁止，分析会降级为有限输入。";
  }

  if (!modelConfig.allowVideoUpload) {
    return "视频上传禁止时，视频、关键帧和 OCR 派生证据不会发送。";
  }

  if (!modelConfig.allowContextUpload) {
    return "上下文上传禁止时，URL、剪贴板、文件路径和命令内容不会发送。";
  }

  return "配置可用于真实 provider 调用；API Key 只会以掩码展示。";
}

export function ModelSettingsPanel({
  modelConfig,
  onModelConfigChange,
  agentModelConfig,
  onAgentModelConfigChange,
  skillVerificationModelConfig,
  onSkillVerificationModelConfigChange,
  useAgentModelForVerification,
  onUseAgentModelForVerificationChange,
  verificationMode,
  onVerificationModeChange,
  connectionStatuses,
  onTestConnection
}: ModelSettingsPanelProps) {
  const updateModelConfig = (patch: Partial<ModelConfig>) => {
    onModelConfigChange({
      ...modelConfig,
      ...patch
    });
  };
  const updateAgentModelConfig = (patch: Partial<ModelConfig>) => {
    onAgentModelConfigChange({
      ...agentModelConfig,
      ...patch
    });
  };
  const effectiveVerificationModelConfig = useAgentModelForVerification
    ? agentModelConfig
    : skillVerificationModelConfig;
  const updateSkillVerificationModelConfig = (patch: Partial<ModelConfig>) => {
    onSkillVerificationModelConfigChange({
      ...skillVerificationModelConfig,
      ...patch
    });
  };

  return (
    <section className="workspace-view compact-view" aria-labelledby="model-title">
      <div className="tool-panel">
        <div className="panel-heading">
          <h2 id="model-title">模型配置</h2>
          <div className="model-summary" aria-live="polite">
            <span>当前模型：{modelConfig.provider} / {modelConfig.model}</span>
            <span>API Key：{maskApiKey(modelConfig.apiKey)}</span>
            <span>Endpoint：{modelConfig.endpoint || "默认"}</span>
            <span>视频上传：{modelConfig.allowVideoUpload ? "允许" : "禁止"}</span>
            <span>上下文上传：{modelConfig.allowContextUpload ? "允许" : "禁止"}</span>
          </div>
        </div>
        <p className="form-hint" aria-live="polite">
          {getModelConfigNotice(modelConfig)}
        </p>

        <div className="model-form">
          <label>
            <span>模型供应商</span>
            <select
              value={modelConfig.provider}
              onChange={(event) =>
                updateModelConfig({
                  provider: event.target.value as ModelProvider
                })
              }
            >
              {MODEL_PROVIDERS.map((provider) => (
                <option key={provider} value={provider}>
                  {provider}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>模型名</span>
            <input
              type="text"
              value={modelConfig.model}
              onChange={(event) => updateModelConfig({ model: event.target.value })}
            />
          </label>

          <label>
            <span>Endpoint</span>
            <input
              type="url"
              value={modelConfig.endpoint ?? ""}
              onChange={(event) =>
                updateModelConfig({ endpoint: event.target.value || undefined })
              }
            />
          </label>

          <label>
            <span>API Key</span>
            <input
              type="password"
              value={modelConfig.apiKey ?? ""}
              onChange={(event) =>
                updateModelConfig({ apiKey: event.target.value || undefined })
              }
            />
          </label>
          <ModelConnectionTestButton
            purpose="video-understanding"
            modelConfig={modelConfig}
            status={connectionStatuses["video-understanding"]}
            onTestConnection={onTestConnection}
          />

          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={modelConfig.allowVideoUpload}
              onChange={(event) =>
                updateModelConfig({ allowVideoUpload: event.target.checked })
              }
            />
            <span>允许上传视频</span>
          </label>

          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={modelConfig.allowContextUpload}
              onChange={(event) =>
                updateModelConfig({ allowContextUpload: event.target.checked })
              }
            />
            <span>允许上传上下文</span>
          </label>

          <label>
            <span>每秒抽帧数</span>
            <input
              min="0"
              step="0.1"
              type="number"
              value={modelConfig.frameSampleRate}
              onChange={(event) => {
                const frameSampleRate = parseBoundedNumber(event.target.value, 0);
                if (frameSampleRate === null) {
                  return;
                }
                updateModelConfig({ frameSampleRate });
              }}
            />
          </label>

          <label>
            <span>最长视频秒数</span>
            <input
              min="1"
              step="1"
              type="number"
              value={modelConfig.maxVideoSeconds}
              onChange={(event) => {
                const maxVideoSeconds = parseBoundedNumber(event.target.value, 1);
                if (maxVideoSeconds === null) {
                  return;
                }
                updateModelConfig({ maxVideoSeconds });
              }}
            />
          </label>

          <label>
            <span>Temperature</span>
            <input
              min="0"
              max="2"
              step="0.1"
              type="number"
              value={modelConfig.temperature ?? ""}
              onChange={(event) => {
                const temperature = parseBoundedNumber(event.target.value, 0, 2);
                updateModelConfig({ temperature: temperature ?? undefined });
              }}
            />
          </label>

          <label>
            <span>Top P</span>
            <input
              min="0"
              max="1"
              step="0.05"
              type="number"
              value={modelConfig.topP ?? ""}
              onChange={(event) => {
                const topP = parseBoundedNumber(event.target.value, 0, 1);
                updateModelConfig({ topP: topP ?? undefined });
              }}
            />
          </label>

          <label>
            <span>最大输出 tokens</span>
            <input
              min="1"
              step="1"
              type="number"
              value={modelConfig.maxOutputTokens ?? ""}
              onChange={(event) => {
                const maxOutputTokens = parseBoundedNumber(event.target.value, 1);
                updateModelConfig({ maxOutputTokens: maxOutputTokens ?? undefined });
              }}
            />
          </label>
        </div>
      </div>

      <div className="tool-panel">
        <div className="panel-heading">
          <h2>Skill 生成 Agent 模型</h2>
          <div className="model-summary" aria-live="polite">
            <span>
              Skill 生成模型：{agentModelConfig.provider} / {agentModelConfig.model}
            </span>
            <span>API Key：{maskApiKey(agentModelConfig.apiKey)}</span>
            <span>Endpoint：{agentModelConfig.endpoint || "默认"}</span>
          </div>
        </div>

        <div className="model-form">
          <label>
            <span>Skill 生成模型供应商</span>
            <select
              value={agentModelConfig.provider}
              onChange={(event) =>
                updateAgentModelConfig({
                  provider: event.target.value as ModelProvider
                })
              }
            >
              {MODEL_PROVIDERS.map((provider) => (
                <option key={provider} value={provider}>
                  {provider}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>Skill 生成模型名</span>
            <input
              type="text"
              value={agentModelConfig.model}
              onChange={(event) =>
                updateAgentModelConfig({ model: event.target.value })
              }
            />
          </label>

          <label>
            <span>Skill 生成 Endpoint</span>
            <input
              type="url"
              value={agentModelConfig.endpoint ?? ""}
              onChange={(event) =>
                updateAgentModelConfig({
                  endpoint: event.target.value || undefined
                })
              }
            />
          </label>

          <label>
            <span>Skill 生成 API Key</span>
            <input
              type="password"
              value={agentModelConfig.apiKey ?? ""}
              onChange={(event) =>
                updateAgentModelConfig({
                  apiKey: event.target.value || undefined
                })
              }
            />
          </label>
          <ModelConnectionTestButton
            purpose="skill-generation"
            modelConfig={agentModelConfig}
            status={connectionStatuses["skill-generation"]}
            onTestConnection={onTestConnection}
          />

          <label>
            <span>Skill 生成 Temperature</span>
            <input
              min="0"
              max="2"
              step="0.1"
              type="number"
              value={agentModelConfig.temperature ?? ""}
              onChange={(event) => {
                const temperature = parseBoundedNumber(event.target.value, 0, 2);
                updateAgentModelConfig({ temperature: temperature ?? undefined });
              }}
            />
          </label>

          <label>
            <span>Skill 生成 Top P</span>
            <input
              min="0"
              max="1"
              step="0.05"
              type="number"
              value={agentModelConfig.topP ?? ""}
              onChange={(event) => {
                const topP = parseBoundedNumber(event.target.value, 0, 1);
                updateAgentModelConfig({ topP: topP ?? undefined });
              }}
            />
          </label>

          <label>
            <span>Skill 生成最大输出 tokens</span>
            <input
              min="1"
              step="1"
              type="number"
              value={agentModelConfig.maxOutputTokens ?? ""}
              onChange={(event) => {
                const maxOutputTokens = parseBoundedNumber(event.target.value, 1);
                updateAgentModelConfig({
                  maxOutputTokens: maxOutputTokens ?? undefined
                });
              }}
            />
          </label>
        </div>
      </div>

      <div className="tool-panel">
        <div className="panel-heading">
          <h2>Skill 验证策略</h2>
          <div className="model-summary" aria-live="polite">
            <span>
              当前验证：{verificationMode === "sandbox" ? "真实沙箱" : "基础验证"}
            </span>
            <span>
              Skill 验证模型：{effectiveVerificationModelConfig.provider} / {effectiveVerificationModelConfig.model}
            </span>
          </div>
        </div>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={useAgentModelForVerification}
            onChange={(event) =>
              onUseAgentModelForVerificationChange(event.target.checked)
            }
          />
          <span>Skill 生成和验证使用相同模型配置</span>
        </label>
        {!useAgentModelForVerification ? (
          <div className="model-form">
            <label>
              <span>Skill 验证模型供应商</span>
              <select
                value={skillVerificationModelConfig.provider}
                onChange={(event) =>
                  updateSkillVerificationModelConfig({
                    provider: event.target.value as ModelProvider
                  })
                }
              >
                {MODEL_PROVIDERS.map((provider) => (
                  <option key={provider} value={provider}>
                    {provider}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>Skill 验证模型名</span>
              <input
                type="text"
                value={skillVerificationModelConfig.model}
                onChange={(event) =>
                  updateSkillVerificationModelConfig({ model: event.target.value })
                }
              />
            </label>

            <label>
              <span>Skill 验证 Endpoint</span>
              <input
                type="url"
                value={skillVerificationModelConfig.endpoint ?? ""}
                onChange={(event) =>
                  updateSkillVerificationModelConfig({
                    endpoint: event.target.value || undefined
                  })
                }
              />
            </label>

            <label>
              <span>Skill 验证 API Key</span>
              <input
                type="password"
                value={skillVerificationModelConfig.apiKey ?? ""}
                onChange={(event) =>
                  updateSkillVerificationModelConfig({
                    apiKey: event.target.value || undefined
                  })
                }
              />
            </label>
            <ModelConnectionTestButton
              purpose="skill-verification"
              modelConfig={skillVerificationModelConfig}
              status={connectionStatuses["skill-verification"]}
              onTestConnection={onTestConnection}
            />
          </div>
        ) : null}
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={verificationMode === "sandbox"}
            onChange={(event) =>
              onVerificationModeChange(event.target.checked ? "sandbox" : "basic")
            }
          />
          <span>启用真实沙箱验证</span>
        </label>
        <p className="form-hint">
          基础验证默认开启且不执行脚本；普通安装需要真实沙箱验证通过。
        </p>
      </div>
    </section>
  );
}

function ModelConnectionTestButton({
  purpose,
  modelConfig,
  status,
  onTestConnection
}: {
  purpose: ModelConfigPurpose;
  modelConfig: ModelConfig;
  status: ModelConnectionStatus;
  onTestConnection: (purpose: ModelConfigPurpose, modelConfig: ModelConfig) => void;
}) {
  const isTesting = status.state === "testing";
  return (
    <div className="connection-test-row">
      <button
        type="button"
        disabled={isTesting}
        onClick={() => onTestConnection(purpose, modelConfig)}
      >
        {isTesting ? "测试中" : "测试连接"}
      </button>
      {status.message ? (
        <p
          className={`connection-test-status ${status.state}`}
          role={status.state === "failed" ? "alert" : "status"}
        >
          {status.message}
        </p>
      ) : null}
    </div>
  );
}
