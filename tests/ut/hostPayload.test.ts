import { describe, expect, it } from "vitest";
import { createDefaultModelConfig } from "../../apps/desktop-ui/src/core/artifacts";
import {
  modelConfigForPythonHost,
  stripModelConfigSecretsForHost
} from "../../apps/desktop-ui/src/model/hostPayload";

describe("host model config payloads", () => {
  it("passes only apiKeyRef across the Tauri IPC boundary", () => {
    const payload = modelConfigForPythonHost(
      createDefaultModelConfig({
        provider: "openai",
        model: "gpt-test",
        apiKey: "sk-frontend-token",
        allowVideoUpload: true
      }),
      "mimic://model-config/api-key"
    );

    expect(payload).toMatchObject({
      provider: "openai",
      model: "gpt-test",
      apiKeyRef: "mimic://model-config/api-key"
    });
    expect("apiKey" in payload).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("sk-frontend-token");
  });

  it("defensively strips apiKey from generic model config records", () => {
    const payload = stripModelConfigSecretsForHost({
      provider: "anthropic",
      model: "claude-test",
      apiKeyRef: "mimic://agent-model-config/api-key",
      apiKey: "agent-direct-test-token"
    });

    expect(payload).toEqual({
      provider: "anthropic",
      model: "claude-test",
      apiKeyRef: "mimic://agent-model-config/api-key"
    });
    expect(JSON.stringify(payload)).not.toContain("agent-direct-test-token");
  });
});
