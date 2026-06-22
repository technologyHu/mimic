import { describe, expect, it } from "vitest";

import { createDefaultModelConfig, type ModelConfig } from "../../apps/desktop-ui/src/core/artifacts";
import {
  createTaskUnderstandingProvider,
  type TaskUnderstandingProviderRegistry
} from "../../apps/desktop-ui/src/core/taskUnderstandingProviders";
import type { TaskUnderstandingInput } from "../../apps/desktop-ui/src/core/pipeline";
import { modelTask } from "../../apps/desktop-ui/src/core/pipeline";
import {
  mergeModelConfig,
  maskApiKey,
  normalizeModelConfig,
  parseModelConfigFile,
  validateApiKey
} from "../../apps/desktop-ui/src/model/config";
import {
  createHttpTaskUnderstandingProvider,
  localTaskUnderstandingProvider,
  testModelConnection
} from "../../apps/desktop-ui/src/model/providers";

function makeInput(overrides: Partial<TaskUnderstandingInput> = {}): TaskUnderstandingInput {
  return {
    sessionId: "session-001",
    goalDescription: "分析演示",
    videoPath: "sessions/session-001/source-video.mov",
    videoSourceKind: "recording",
    keyframePaths: ["sessions/session-001/keyframes/frame-001.png"],
    ocrText: ["Secret OCR text"],
    traceEvents: [
      {
        id: "trace-url",
        timestampMs: 1,
        kind: "url",
        summary: "浏览器 URL：https://example.test/private",
        evidence: [
          {
            source: "browser-url",
            eventId: "ctx-url",
            summary: "浏览器 URL：https://example.test/private"
          }
        ],
        sensitivity: "sensitive"
      },
      {
        id: "trace-ocr",
        timestampMs: 2,
        kind: "ocr",
        summary: "OCR：Secret OCR text",
        evidence: [
          {
            source: "video",
            framePath: "sessions/session-001/keyframes/frame-001.png",
            summary: "OCR evidence: Secret OCR text"
          }
        ],
        sensitivity: "normal"
      }
    ],
    contextEvents: [
      {
        id: "ctx-url",
        timestampMs: 1,
        source: "browser-url",
        summary: "浏览器 URL：https://example.test/private",
        payload: { url: "https://example.test/private" },
        sensitivity: "sensitive"
      }
    ],
    constraints: [],
    risks: [],
    ...overrides
  };
}

function validTaskJson() {
  return {
    id: "task-session-001",
    goal: "分析演示",
    inputs: ["录屏"],
    outputs: ["任务模型"],
    preconditions: ["已授权"],
    keyActions: ["查看示范"],
    ignoredActions: [],
    risks: [],
    evidence: ["trace-url"],
    confidence: 0.8
  };
}

describe("model provider configuration", () => {
  it("merges optional config file values with frontend overrides", () => {
    const fileConfig = parseModelConfigFile(
      JSON.stringify({
        provider: "anthropic",
        model: "claude-3-5-sonnet-latest",
        endpoint: "https://api.anthropic.com/v1/messages",
        apiKey: "anthropic-test-key",
        allowVideoUpload: true,
        allowContextUpload: true,
        temperature: 0.2,
        topP: 0.9,
        maxOutputTokens: 1200
      })
    );

    const merged = mergeModelConfig(fileConfig, {
      model: "claude-override",
      allowVideoUpload: false
    });

    expect(merged).toMatchObject({
      provider: "anthropic",
      model: "claude-override",
      endpoint: "https://api.anthropic.com/v1/messages",
      apiKey: "anthropic-test-key",
      allowVideoUpload: false,
      allowContextUpload: true,
      temperature: 0.2,
      topP: 0.9,
      maxOutputTokens: 1200
    });
  });

  it("dispatches each provider through the configured registry", async () => {
    const calls: string[] = [];
    const registry: TaskUnderstandingProviderRegistry = {
      openai: { async understandTask() { calls.push("openai"); return validTaskJson(); } },
      anthropic: { async understandTask() { calls.push("anthropic"); return validTaskJson(); } },
      gemini: { async understandTask() { calls.push("gemini"); return validTaskJson(); } },
      glm: { async understandTask() { calls.push("glm"); return validTaskJson(); } },
      qwen: { async understandTask() { calls.push("qwen"); return validTaskJson(); } },
      custom: { async understandTask() { calls.push("custom"); return validTaskJson(); } },
      local: { async understandTask() { calls.push("local"); return validTaskJson(); } }
    };

    for (const provider of ["openai", "anthropic", "gemini", "glm", "qwen", "custom", "local"] as const) {
      await createTaskUnderstandingProvider(
        createDefaultModelConfig({ provider }),
        registry
      ).understandTask(makeInput(), createDefaultModelConfig({ provider }));
    }

    expect(calls).toEqual(["openai", "anthropic", "gemini", "glm", "qwen", "custom", "local"]);
  });

  it("validates and masks directly entered API keys", () => {
    expect(validateApiKey("sk-real-secret-value")).toBe("sk-real-secret-value");
    expect(maskApiKey("sk-real-secret-value")).toBe("已设置：sk-r...alue");
    expect(maskApiKey(undefined)).toBe("未设置");
    expect(() => validateApiKey("")).toThrow(/API Key/);
  });

  it("rejects non-http endpoints through the shared parser", () => {
    expect(() =>
      parseModelConfigFile(
        JSON.stringify({
          provider: "custom",
          model: "task-model",
          endpoint: "file:///tmp/model.sock",
          apiKey: "custom-key"
        })
      )
    ).toThrow(/endpoint/);
  });

  it("normalizes localStorage config through the same schema as config files", () => {
    expect(() =>
      normalizeModelConfig({
        allowVideoUpload: "yes" as unknown as boolean
      })
    ).toThrow(/allowVideoUpload/);

    expect(() =>
      normalizeModelConfig({
        provider: "unknown" as never
      })
    ).toThrow(/模型供应商/);
  });

  it("accepts mainstream video understanding providers from config files", () => {
    for (const provider of ["gemini", "glm", "qwen"] as const) {
      expect(
        parseModelConfigFile(
          JSON.stringify({
            provider,
            model: "video-model",
            apiKey: "mimic-model-key",
            allowVideoUpload: true
          })
        )
      ).toMatchObject({
        provider,
        model: "video-model",
        apiKey: "mimic-model-key",
        allowVideoUpload: true
      });
    }
  });

  it("maps Anthropic-compatible env config files into Mimic model config", () => {
    expect(
      parseModelConfigFile(
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "anthropic-compatible-key",
            ANTHROPIC_BASE_URL: "http://113.46.219.251:8080/",
            ANTHROPIC_DEFAULT_SONNET_MODEL: "Qwen3.6-Plus"
          },
          includeCoAuthoredBy: false
        })
      )
    ).toMatchObject({
      provider: "anthropic",
      model: "Qwen3.6-Plus",
      endpoint: "http://113.46.219.251:8080/v1/messages",
      apiKey: "anthropic-compatible-key"
    });
  });
});

describe("HTTP task understanding providers", () => {
  it("throws readable configuration errors for missing API Key or custom endpoint", async () => {
    const openaiProvider = createHttpTaskUnderstandingProvider({
      fetch: async () => new Response(JSON.stringify({}), { status: 200 })
    });

    await expect(
      openaiProvider.understandTask(
        makeInput(),
        createDefaultModelConfig({ provider: "openai", apiKey: undefined })
      )
    ).rejects.toMatchObject({
      code: "api-key-unavailable"
    });

    await expect(
      openaiProvider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "custom",
          apiKey: "custom-key",
          endpoint: undefined
        })
      )
    ).rejects.toMatchObject({
      code: "missing-model-config"
    });
  });

  it("rejects non-official endpoints for OpenAI providers", async () => {
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () => new Response(JSON.stringify({}), { status: 200 })
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "openai",
          endpoint: "https://proxy.example.test/v1/responses",
          apiKey: "openai-key"
        })
      )
    ).rejects.toMatchObject({
      code: "missing-model-config"
    });
  });

  it("allows Anthropic-compatible proxy endpoints", async () => {
    let capturedUrl = "";
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | null = null;
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (url, init) => {
        capturedUrl = String(url);
        capturedHeaders = init?.headers;
        capturedBody = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            content: [{ type: "text", text: JSON.stringify(validTaskJson()) }]
          }),
          { status: 200 }
        );
      }
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "anthropic",
          model: "Qwen3.6-Plus",
          endpoint: "http://113.46.219.251:8080/",
          apiKey: "anthropic-key"
        })
      )
    ).resolves.toMatchObject({
      goal: "分析演示"
    });

    expect(capturedUrl).toBe("http://113.46.219.251:8080/v1/messages");
    expect(capturedHeaders).toMatchObject({
      "x-api-key": "anthropic-key",
      "anthropic-version": "2023-06-01"
    });
    expect(capturedBody).toMatchObject({
      model: "Qwen3.6-Plus"
    });
  });

  it("parses Anthropic task JSON wrapped in markdown fences", async () => {
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () =>
        new Response(
          JSON.stringify({
            content: [
              {
                type: "text",
                text: `这里是任务模型：\n\n\`\`\`json\n${JSON.stringify(validTaskJson())}\n\`\`\``
              }
            ]
          }),
          { status: 200 }
        )
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "anthropic",
          endpoint: "http://113.46.219.251:8080/",
          apiKey: "anthropic-key"
        })
      )
    ).resolves.toMatchObject({
      goal: "分析演示"
    });
  });

  it("moves Mimic recording boundary actions out of key actions", async () => {
    const task = {
      ...validTaskJson(),
      keyActions: [
        "在 Mimic 中确认录制状态为录制中",
        "切换至 Google Chrome 浏览器",
        "返回 Mimic 点击结束录制按钮"
      ],
      ignoredActions: ["鼠标在 Dock 栏短暂停留"]
    };
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () =>
        new Response(
          JSON.stringify({
            content: [{ type: "text", text: JSON.stringify(task) }]
          }),
          { status: 200 }
        )
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "anthropic",
          endpoint: "http://113.46.219.251:8080/",
          apiKey: "anthropic-key"
        })
      )
    ).resolves.toMatchObject({
      keyActions: ["切换至 Google Chrome 浏览器"],
      ignoredActions: [
        "鼠标在 Dock 栏短暂停留",
        "在 Mimic 中确认录制状态为录制中",
        "返回 Mimic 点击结束录制按钮"
      ]
    });
  });

  it("drops model-generated risks and guarantees workflow steps", async () => {
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () =>
        new Response(
          JSON.stringify({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ...validTaskJson(),
                  keyActions: ["在 Chrome 打开目标文档页面", "在页面中定位 API 示例"],
                  workflow: [
                    "在 Chrome 打开目标文档页面",
                    "在页面中定位 API 示例",
                    "复制示例命令到目标工具"
                  ],
                  risks: ["模型猜测的风险不应在视频理解阶段保留"]
                })
              }
            ]
          }),
          { status: 200 }
        )
    });

    const task = await provider.understandTask(
      makeInput(),
      createDefaultModelConfig({
        provider: "anthropic",
        endpoint: "http://113.46.219.251:8080/",
        apiKey: "anthropic-key"
      })
    );

    expect(task).not.toHaveProperty("risks");
    expect(task).toMatchObject({
      workflow: [
        "在 Chrome 打开目标文档页面",
        "在页面中定位 API 示例",
        "复制示例命令到目标工具"
      ]
    });
  });

  it("falls back to key actions when the model omits workflow", async () => {
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () =>
        new Response(
          JSON.stringify({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ...validTaskJson(),
                  keyActions: ["在目标应用打开输入区域", "提交抽象化后的任务输入"]
                })
              }
            ]
          }),
          { status: 200 }
        )
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "anthropic",
          endpoint: "http://113.46.219.251:8080/",
          apiKey: "anthropic-key"
        })
      )
    ).resolves.toMatchObject({
      workflow: ["在目标应用打开输入区域", "提交抽象化后的任务输入"]
    });
  });

  it("redacts the configured API key from provider error bodies", async () => {
    const resolvedKey = "configured-openai-secret";
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () =>
        new Response(`upstream echoed ${resolvedKey}`, {
          status: 500
        })
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({
          provider: "openai",
          apiKey: resolvedKey
        })
      )
    ).rejects.toMatchObject({
      code: "provider-error",
      details: {
        body: expect.not.stringContaining(resolvedKey)
      }
    });
  });

  it("tests model connectivity with the directly configured API Key", async () => {
    let capturedUrl = "";
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | null = null;

    const result = await testModelConnection(
      createDefaultModelConfig({
        provider: "openai",
        model: "gpt-4.1-mini",
        apiKey: "openai-direct-key"
      }),
      {
        fetch: async (url, init) => {
          capturedUrl = String(url);
          capturedHeaders = init?.headers;
          capturedBody = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
      }
    );

    expect(result).toEqual({ ok: true, message: "模型连接成功。" });
    expect(capturedUrl).toBe("https://api.openai.com/v1/responses");
    expect(capturedHeaders).toMatchObject({
      authorization: "Bearer openai-direct-key"
    });
    expect(capturedBody).toMatchObject({
      model: "gpt-4.1-mini",
      max_output_tokens: 8
    });
  });

  it("redacts direct API keys from connection test failures", async () => {
    await expect(
      testModelConnection(
        createDefaultModelConfig({
          provider: "gemini",
          apiKey: "gemini-direct-secret"
        }),
        {
          fetch: async () =>
            new Response("invalid key gemini-direct-secret", {
              status: 401
            })
        }
      )
    ).rejects.toMatchObject({
      code: "provider-error",
      details: {
        body: expect.not.stringContaining("gemini-direct-secret")
      }
    });
  });

  it("validates structured output before returning provider results", async () => {
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async () =>
        new Response(JSON.stringify({ output_text: JSON.stringify({ goal: "missing fields" }) }), {
          status: 200
        })
    });

    await expect(
      provider.understandTask(
        makeInput(),
        createDefaultModelConfig({ provider: "openai", apiKey: "openai-key" })
      )
    ).rejects.toMatchObject({
      code: "invalid-model-output"
    });
  });

  it("applies FR-026 redaction before constructing custom provider payloads", async () => {
    let capturedBody = "";
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (_url, init) => {
        capturedBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ taskModel: validTaskJson() }), { status: 200 });
      }
    });

    await modelTask(
      makeInput(),
      createDefaultModelConfig({
        provider: "custom",
        endpoint: "https://model.example.test/task",
        apiKey: "custom-secret",
        allowVideoUpload: false,
        allowContextUpload: true
      }),
      provider
    );

    expect(capturedBody).toContain("trace-url");
    expect(capturedBody).not.toContain("source-video.mov");
    expect(capturedBody).not.toContain("frame-001.png");
    expect(capturedBody).not.toContain("Secret OCR text");
  });

  it("re-applies FR-026 redaction when directly invoking an HTTP provider", async () => {
    let capturedBody = "";
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (_url, init) => {
        capturedBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ taskModel: validTaskJson() }), { status: 200 });
      }
    });

    await provider.understandTask(
      makeInput(),
      createDefaultModelConfig({
        provider: "custom",
        endpoint: "https://model.example.test/task",
        apiKey: "custom-secret",
        allowVideoUpload: false,
        allowContextUpload: true
      })
    );

    expect(capturedBody).toContain("trace-url");
    expect(capturedBody).not.toContain("source-video.mov");
    expect(capturedBody).not.toContain("frame-001.png");
    expect(capturedBody).not.toContain("Secret OCR text");
  });

  it("loads authorized keyframes as image data URLs for OpenAI payloads", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ output_text: JSON.stringify(validTaskJson()) }), {
          status: 200
        });
      },
      readMediaArtifact: async () => ({
        dataUrl: "data:image/png;base64,a2V5ZnJhbWU=",
        mimeType: "image/png"
      })
    });

    await provider.understandTask(
      makeInput(),
      createDefaultModelConfig({
        provider: "openai",
        apiKey: "openai-secret",
        allowVideoUpload: true,
        allowContextUpload: true
      })
    );

    expect(JSON.stringify(capturedBody)).toContain("data:image/png;base64,a2V5ZnJhbWU=");
    expect(JSON.stringify(capturedBody)).toContain("input_image");
  });

  it("sends complete video bytes to Gemini video understanding payloads", async () => {
    let capturedUrl = "";
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | null = null;
    let videoReads = 0;
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (url, init) => {
        capturedUrl = String(url);
        capturedHeaders = init?.headers;
        capturedBody = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify(validTaskJson()) }]
                }
              }
            ]
          }),
          { status: 200 }
        );
      },
      readVideoArtifact: async () => {
        videoReads += 1;
        return {
          dataUrl: "data:video/mp4;base64,dmlkZW8=",
          mimeType: "video/mp4"
        };
      }
    });

    await provider.understandTask(
      makeInput({ videoPath: "sessions/session-001/source-video.mp4" }),
      createDefaultModelConfig({
        provider: "gemini",
        apiKey: "gemini-secret",
        allowVideoUpload: true,
        allowContextUpload: true
      })
    );

    expect(videoReads).toBe(1);
    expect(capturedUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    );
    expect(capturedHeaders).toMatchObject({
      "x-goog-api-key": "gemini-secret"
    });
    expect(JSON.stringify(capturedBody)).toContain('"inline_data"');
    expect(JSON.stringify(capturedBody)).toContain('"mime_type":"video/mp4"');
    expect(JSON.stringify(capturedBody)).toContain('"data":"dmlkZW8="');
    expect(JSON.stringify(capturedBody)).toContain("观看完整演示视频");
    expect(JSON.stringify(capturedBody)).toContain("任务模型应泛化具体任务输入，但必须保留完成任务的动作细节");
    expect(JSON.stringify(capturedBody)).toContain("keyActions 必须提取可自动化复现的具体操作步骤");
    expect(JSON.stringify(capturedBody)).toContain("完成任务实际使用的网站、应用、CLI、API、文档站或其它工具必须出现在 keyActions 中");
    expect(JSON.stringify(capturedBody)).toContain("在 Google Translate 左侧文本框输入待翻译文本");
    expect(JSON.stringify(capturedBody)).toContain("keyActions 中也不能包含本次 case 的具体输入值");
    expect(JSON.stringify(capturedBody)).toContain("在左侧文本框输入待翻译文本");
    expect(JSON.stringify(capturedBody)).toContain("workflow 必须生成，并用字符串数组表示完整顺序工作流");
    expect(JSON.stringify(capturedBody)).toContain("不要返回 risks 字段");
  });

  it("sends complete video to GLM and Qwen compatible video payloads", async () => {
    const calls: Array<{ provider: string; body: Record<string, unknown>; url: string }> = [];
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push({ provider: String(body.model), body, url: String(url) });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify(validTaskJson())
                }
              }
            ]
          }),
          { status: 200 }
        );
      },
      readVideoArtifact: async () => ({
        dataUrl: "data:video/mp4;base64,dmlkZW8=",
        mimeType: "video/mp4"
      })
    });

    await provider.understandTask(
      makeInput({ videoPath: "sessions/session-001/source-video.mp4" }),
      createDefaultModelConfig({
        provider: "glm",
        apiKey: "glm-secret",
        allowVideoUpload: true
      })
    );
    await provider.understandTask(
      makeInput({ videoPath: "sessions/session-001/source-video.mp4" }),
      createDefaultModelConfig({
        provider: "qwen",
        apiKey: "qwen-secret",
        allowVideoUpload: true
      })
    );

    expect(calls[0]?.url).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
    expect(calls[1]?.url).toBe(
      "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
    );
    expect(JSON.stringify(calls[0]?.body)).toContain('"type":"video_url"');
    expect(JSON.stringify(calls[0]?.body)).toContain('"url":"dmlkZW8="');
    expect(JSON.stringify(calls[1]?.body)).toContain('"type":"video_url"');
    expect(JSON.stringify(calls[1]?.body)).toContain('"url":"data:video/mp4;base64,dmlkZW8="');
  });

  it("does not load or send image data when video upload is disabled", async () => {
    let capturedBody = "";
    let mediaReads = 0;
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (_url, init) => {
        capturedBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ output_text: JSON.stringify(validTaskJson()) }), {
          status: 200
        });
      },
      readMediaArtifact: async () => {
        mediaReads += 1;
        return {
          dataUrl: "data:image/png;base64,a2V5ZnJhbWU=",
          mimeType: "image/png"
        };
      }
    });

    await provider.understandTask(
      makeInput(),
      createDefaultModelConfig({
        provider: "openai",
        apiKey: "openai-secret",
        allowVideoUpload: false,
        allowContextUpload: true
      })
    );

    expect(mediaReads).toBe(0);
    expect(capturedBody).not.toContain("data:image");
    expect(capturedBody).not.toContain("Secret OCR text");
  });

  it("sends the expected custom provider payload and inference parameters", async () => {
    let capturedUrl = "";
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | null = null;
    const provider = createHttpTaskUnderstandingProvider({
      fetch: async (url, init) => {
        capturedUrl = String(url);
        capturedHeaders = init?.headers;
        capturedBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ taskModel: validTaskJson() }), { status: 200 });
      }
    });

    await provider.understandTask(
      makeInput(),
      createDefaultModelConfig({
        provider: "custom",
        endpoint: "https://model.example.test/task",
        apiKey: "custom-secret",
        allowVideoUpload: true,
        allowContextUpload: true,
        temperature: 0.15,
        topP: 0.8,
        maxOutputTokens: 900
      })
    );

    expect(capturedUrl).toBe("https://model.example.test/task");
    expect(capturedHeaders).toMatchObject({
      authorization: "Bearer custom-secret"
    });
    expect(capturedBody).toMatchObject({
      provider: "custom",
      model: "gpt-4.1",
      inference: {
        temperature: 0.15,
        topP: 0.8,
        maxOutputTokens: 900
      },
      input: {
        sessionId: "session-001",
        videoPath: "sessions/session-001/source-video.mov",
        keyframePaths: ["sessions/session-001/keyframes/frame-001.png"]
      }
    });
  });

  it("marks the local provider result as heuristic fallback", async () => {
    const task = await localTaskUnderstandingProvider.understandTask(
      makeInput({ ocrText: [], contextEvents: [] }),
      createDefaultModelConfig({ provider: "local" })
    );

    expect(task.inputs).toContain("本地启发式分析");
    expect(task).not.toHaveProperty("risks");
    expect(task.confidence).toBeLessThanOrEqual(0.55);
  });
});
