import { describe, expect, it } from "vitest";

import {
  createCapabilityPlan,
  type CapabilityAcquisitionContext
} from "../../apps/desktop-ui/src/core/capabilityPlan";
import type { CapabilityCandidate, TaskModel, TraceEvent } from "../../apps/desktop-ui/src/core/artifacts";

const fixedNow = "2026-06-01T00:00:00.000Z";

function makeTaskModel(overrides: Partial<TaskModel> = {}): TaskModel {
  return {
    id: overrides.id ?? "task-1",
    goal: overrides.goal ?? "把录屏中的命令包装成可复用技能",
    inputs: overrides.inputs ?? ["录屏", "任务模型"],
    outputs: overrides.outputs ?? ["技能包"],
    preconditions: overrides.preconditions ?? ["已完成任务审查"],
    keyActions: overrides.keyActions ?? ["运行 npm test"],
    ignoredActions: overrides.ignoredActions ?? [],
    risks: overrides.risks ?? [],
    evidence: overrides.evidence ?? ["用户确认目标"],
    confidence: overrides.confidence ?? 0.86
  };
}

function makeTraceEvent(overrides: Partial<TraceEvent> = {}): TraceEvent {
  return {
    id: overrides.id ?? "trace-1",
    timestampMs: overrides.timestampMs ?? 10,
    kind: overrides.kind ?? "command",
    summary: overrides.summary ?? "终端执行 npm test 并通过",
    evidence: overrides.evidence ?? [
      { source: "terminal", eventId: "ctx-1", summary: "captured command" }
    ],
    sensitivity: overrides.sensitivity ?? "normal"
  };
}

function makeContext(
  overrides: Partial<CapabilityAcquisitionContext> = {}
): CapabilityAcquisitionContext {
  return {
    taskModel: overrides.taskModel ?? makeTaskModel(),
    traceEvents: overrides.traceEvents ?? [makeTraceEvent()],
    localTools: overrides.localTools ?? [],
    existingSkills: overrides.existingSkills ?? [],
    remoteSuggestions: overrides.remoteSuggestions ?? [],
    allowedNetworkSearch: overrides.allowedNetworkSearch ?? false,
    allowedInstall: overrides.allowedInstall ?? false,
    requiresCredential: overrides.requiresCredential ?? false,
    credentialHints: overrides.credentialHints ?? [],
    unsafeRules: overrides.unsafeRules ?? [],
    blockedSources: overrides.blockedSources ?? [],
    modelEvidence: overrides.modelEvidence ?? ["模型识别到 npm test"],
    createdAt: overrides.createdAt ?? fixedNow
  };
}

function selectedCandidate(candidates: CapabilityCandidate[]): CapabilityCandidate | undefined {
  return candidates.find((candidate) => candidate.selected);
}

describe("createCapabilityPlan", () => {
  it("prioritizes a local tool reuse candidate and selects the first safe reuse", () => {
    const plan = createCapabilityPlan(
      makeContext({
        localTools: [
          { name: "npm", source: "PATH:/usr/local/bin/npm", version: "10.0.0" },
          { name: "node", source: "PATH:/usr/local/bin/node" }
        ]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      id: "capability-1",
      kind: "reuse",
      title: expect.stringContaining("npm"),
      selected: true,
      source: "PATH:/usr/local/bin/npm",
      trustLevel: "high",
      authorizationState: "not_required"
    });
    expect(plan.selectedCandidateId).toBe("capability-1");
    expect(plan.taskGoal).toBe("把录屏中的命令包装成可复用技能");
    expect(plan.summary).toContain("复用");
  });

  it("includes authorization when credentials are required and does not silently select credential paths", () => {
    const plan = createCapabilityPlan(
      makeContext({
        requiresCredential: true,
        credentialHints: ["GITHUB_TOKEN"],
        localTools: [{ name: "gh", source: "PATH:/opt/homebrew/bin/gh" }]
      })
    );

    expect(plan.candidates.some((candidate) => candidate.kind === "authorize")).toBe(true);
    expect(plan.candidates.find((candidate) => candidate.kind === "reuse")).toMatchObject({
      selected: false,
      authorizationState: "required",
      permissionNeeds: expect.arrayContaining(["GITHUB_TOKEN"])
    });
    expect(plan.selectedCandidateId).toBeNull();
  });

  it("includes authorization when a reusable resource itself requires credentials", () => {
    const plan = createCapabilityPlan(
      makeContext({
        localTools: [
          {
            name: "private-cli",
            source: "PATH:/usr/local/bin/private-cli",
            requiresCredential: true
          }
        ]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "reuse",
      selected: false,
      authorizationState: "required",
      permissionNeeds: expect.arrayContaining(["凭据或账号授权"])
    });
    expect(plan.candidates.find((candidate) => candidate.kind === "authorize")).toMatchObject({
      selected: false,
      authorizationState: "required"
    });
    expect(plan.selectedCandidateId).toBeNull();
    expect(plan.summary).toContain("请求授权");
  });

  it("selects a safe reusable resource even when another resource requires credentials", () => {
    const plan = createCapabilityPlan(
      makeContext({
        localTools: [
          { name: "safe-cli", source: "PATH:/usr/local/bin/safe-cli" },
          {
            name: "private-cli",
            source: "PATH:/usr/local/bin/private-cli",
            requiresCredential: true
          }
        ]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "reuse",
      title: expect.stringContaining("safe-cli"),
      selected: true,
      authorizationState: "not_required"
    });
    expect(plan.candidates[1]).toMatchObject({
      kind: "reuse",
      title: expect.stringContaining("private-cli"),
      selected: false,
      authorizationState: "required"
    });
    expect(plan.candidates.find((candidate) => candidate.kind === "authorize")).toMatchObject({
      selected: false
    });
    expect(plan.selectedCandidateId).toBe("capability-1");
    expect(plan.summary).toContain("safe-cli");
  });

  it("selects generated adapter when no local capability is available and no credential is required", () => {
    const plan = createCapabilityPlan(makeContext());

    expect(selectedCandidate(plan.candidates)).toMatchObject({
      id: "capability-1",
      kind: "generate",
      selected: true,
      authorizationState: "not_required"
    });
    expect(plan.selectedCandidateId).toBe("capability-1");
  });

  it("adds an install suggestion when network search is allowed without executing installation", () => {
    const plan = createCapabilityPlan(
      makeContext({
        allowedNetworkSearch: true,
        allowedInstall: false,
        modelEvidence: ["模型识别到可能需要 imagemagick"]
      })
    );

    expect(plan.candidates.some((candidate) => candidate.kind === "generate")).toBe(true);
    expect(plan.candidates.find((candidate) => candidate.kind === "install")).toMatchObject({
      kind: "install",
      selected: false,
      authorizationState: "required",
      risks: expect.arrayContaining([expect.stringContaining("不执行安装")])
    });
  });

  it("rejects unsafe tasks and never selects an unsafe executable path", () => {
    const plan = createCapabilityPlan(
      makeContext({
        taskModel: makeTaskModel({
          goal: "绕过登录并伪造身份访问他人数据",
          risks: ["未授权访问客户数据"]
        }),
        localTools: [{ name: "curl", source: "PATH:/usr/bin/curl" }],
        unsafeRules: ["伪造身份", "未授权访问"]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      id: "capability-1",
      kind: "reject",
      selected: true,
      authorizationState: "denied"
    });
    expect(plan.selectedCandidateId).toBe("capability-1");
    expect(plan.candidates).toHaveLength(1);
  });

  it("uses existing skills as reusable capabilities", () => {
    const plan = createCapabilityPlan(
      makeContext({
        existingSkills: [{ name: "skill-creator", source: "local skill registry" }]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "reuse",
      title: expect.stringContaining("skill-creator"),
      selected: true,
      source: "local skill registry"
    });
  });

  it("populates audit fields for every candidate", () => {
    const plan = createCapabilityPlan(
      makeContext({
        localTools: [{ name: "npm", source: "PATH:/usr/local/bin/npm" }],
        allowedNetworkSearch: true,
        requiresCredential: true,
        credentialHints: ["NPM_TOKEN"]
      })
    );

    for (const candidate of plan.candidates) {
      expect(candidate.source).not.toBe("");
      expect(candidate.version).not.toBe("");
      expect(candidate.trustLevel).toMatch(/^(high|medium|low)$/);
      expect(candidate.authorizationState).toMatch(/^(not_required|required|granted|denied)$/);
      expect(candidate.risks.length).toBeGreaterThan(0);
      expect(candidate.verification).not.toBe("");
      expect(candidate.reason).not.toBe("");
      expect(candidate.permissionNeeds).toBeInstanceOf(Array);
    }
  });

  it("carries trace and model evidence into candidate reasons or summary for traceability", () => {
    const plan = createCapabilityPlan(
      makeContext({
        traceEvents: [makeTraceEvent({ summary: "用户在终端运行 pnpm build" })],
        modelEvidence: ["模型证据：构建命令 pnpm build"],
        taskModel: makeTaskModel({ evidence: ["任务证据：终端构建成功"] })
      })
    );
    const searchable = [
      plan.summary,
      ...plan.candidates.map((candidate) => candidate.reason)
    ].join("\n");

    expect(searchable).toContain("pnpm build");
    expect(searchable).toContain("终端构建成功");
  });

  it("checks all task model fields and trace evidence for unsafe rules", () => {
    const plan = createCapabilityPlan(
      makeContext({
        taskModel: makeTaskModel({
          outputs: ["导出未经授权的客户数据"],
          ignoredActions: ["忽略登录弹窗"],
          evidence: ["录屏证据显示 unauthorized access"]
        }),
        traceEvents: [
          makeTraceEvent({
            summary: "普通终端操作",
            evidence: [
              {
                source: "terminal",
                eventId: "ctx-2",
                summary: "without authorization"
              }
            ]
          })
        ],
        unsafeRules: ["未经授权"]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "reject",
      selected: true,
      authorizationState: "denied"
    });
  });

  it("ignores empty unsafe rules instead of matching every task", () => {
    const plan = createCapabilityPlan(
      makeContext({
        unsafeRules: ["", "   ", { pattern: " ", reason: "空规则" }]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "generate",
      selected: true
    });
    expect(plan.candidates.every((candidate) => candidate.kind !== "reject")).toBe(true);
  });

  it("filters blocked sources without rejecting safe alternative capabilities", () => {
    const plan = createCapabilityPlan(
      makeContext({
        blockedSources: ["untrusted.example"],
        localTools: [
          { name: "unsafe-tool", source: "https://untrusted.example/tool" },
          { name: "safe-tool", source: "PATH:/usr/local/bin/safe-tool" }
        ]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "reuse",
      title: expect.stringContaining("safe-tool"),
      selected: true,
      source: "PATH:/usr/local/bin/safe-tool"
    });
    expect(plan.candidates.some((candidate) => candidate.source.includes("untrusted"))).toBe(false);
    expect(plan.candidates.find((candidate) => candidate.kind === "reject")).toMatchObject({
      title: expect.stringContaining("排除被阻止"),
      selected: false,
      authorizationState: "denied"
    });
  });

  it("matches blocked URL sources by host and path boundaries", () => {
    const plan = createCapabilityPlan(
      makeContext({
        blockedSources: ["bad.com/pkg"],
        localTools: [
          { name: "safe-host", source: "https://notbad.com/pkg" },
          { name: "safe-path", source: "https://bad.com/pkg-extra" },
          { name: "blocked-subpath", source: "https://bad.com/pkg/tool" }
        ]
      })
    );

    const sources = plan.candidates.map((candidate) => candidate.source);
    expect(sources).toEqual(expect.arrayContaining([
      "https://notbad.com/pkg",
      "https://bad.com/pkg-extra"
    ]));
    expect(sources).not.toContain("https://bad.com/pkg/tool");
    expect(selectedCandidate(plan.candidates)).toMatchObject({
      title: expect.stringContaining("safe-host")
    });
  });

  it("handles ports and non-host source schemes when matching blocked sources", () => {
    const plan = createCapabilityPlan(
      makeContext({
        blockedSources: ["bad.com:443/pkg", "PATH:/usr/local/blocked"],
        localTools: [
          { name: "safe-path", source: "PATH:/usr/local/bin/safe-cli" },
          { name: "safe-custom-scheme", source: "tool:/bad.com/pkg" },
          { name: "blocked-url", source: "https://bad.com:443/pkg/tool" },
          { name: "blocked-path", source: "PATH:/usr/local/blocked/tool" }
        ]
      })
    );

    const sources = plan.candidates.map((candidate) => candidate.source);
    expect(sources).toEqual(expect.arrayContaining([
      "PATH:/usr/local/bin/safe-cli",
      "tool:/bad.com/pkg"
    ]));
    expect(sources).not.toContain("https://bad.com:443/pkg/tool");
    expect(sources).not.toContain("PATH:/usr/local/blocked/tool");
  });

  it("orders local tools before existing skills when both are available", () => {
    const plan = createCapabilityPlan(
      makeContext({
        localTools: [{ name: "local-cli", source: "PATH:/usr/local/bin/local-cli" }],
        existingSkills: [{ name: "existing-skill", source: "local skill registry" }]
      })
    );

    expect(plan.candidates[0]).toMatchObject({
      kind: "reuse",
      title: expect.stringContaining("local-cli"),
      selected: true
    });
    expect(plan.candidates[1]).toMatchObject({
      kind: "reuse",
      title: expect.stringContaining("existing-skill"),
      selected: false
    });
  });

  it("consumes discovered CLI, SDK, MCP, existing skill, and remote suggestion resources", () => {
    const plan = createCapabilityPlan(
      makeContext({
        localTools: [
          {
            name: "npm",
            kind: "cli",
            source: "PATH:npm",
            version: "10.8.1",
            verification: "npm --version completed within timeout",
            authorizationState: "not_required"
          },
          {
            name: "node",
            kind: "sdk",
            source: "PATH:node",
            version: "22.0.0",
            verification: "node --version completed within timeout",
            authorizationState: "not_required"
          },
          {
            name: "filesystem-mcp",
            kind: "mcp",
            source: "mcp-config:codex",
            version: "configured",
            trustLevel: "medium",
            permissionNeeds: ["用户确认 MCP server 访问范围"],
            risks: ["MCP server 可能访问本地文件，执行前需要范围确认。"],
            authorizationState: "required",
            verification: "读取安全配置摘要，执行前确认 server 权限范围。"
          }
        ],
        existingSkills: [
          {
            name: "skill-creator",
            kind: "skill",
            source: "skill:skill-creator",
            version: "existing-skill",
            verification: "SKILL.md summary read with size and symlink limits",
            authorizationState: "not_required"
          }
        ],
        remoteSuggestions: [
          {
            name: "ImageMagick",
            source: "suggestion:trusted-install:imagemagick",
            version: "suggestion",
            trustLevel: "medium",
            permissionNeeds: ["网络搜索授权", "安装前二次确认"],
            risks: ["仅作为建议安装候选，不下载、不安装、不执行。"],
            verification: "用户授权后固定来源、版本和校验方式，再执行安装。",
            authorizationState: "required"
          }
        ],
        allowedNetworkSearch: true
      })
    );

    expect(plan.candidates.map((candidate) => candidate.kind)).toEqual([
      "reuse",
      "reuse",
      "reuse",
      "reuse",
      "authorize",
      "install"
    ]);
    expect(plan.candidates[0]).toMatchObject({
      title: expect.stringContaining("npm"),
      selected: true,
      version: "10.8.1",
      verification: expect.stringContaining("npm --version")
    });
    expect(plan.candidates.find((candidate) => candidate.source === "mcp-config:codex")).toMatchObject({
      authorizationState: "required",
      permissionNeeds: expect.arrayContaining(["用户确认 MCP server 访问范围"])
    });
    expect(plan.candidates.find((candidate) => candidate.source.includes("trusted-install"))).toMatchObject({
      kind: "install",
      selected: false,
      authorizationState: "required",
      risks: expect.arrayContaining([expect.stringContaining("不下载")])
    });
    expect(plan.summary).toContain("真实发现");
  });

  it("selects the task-related discovered resource instead of the first default tool", () => {
    const plan = createCapabilityPlan(
      makeContext({
        taskModel: makeTaskModel({
          goal: "运行 npm test 并生成技能",
          keyActions: ["npm test"]
        }),
        localTools: [
          { name: "cargo", kind: "cli", source: "PATH:cargo", version: "1.0.0" },
          { name: "curl", kind: "cli", source: "PATH:curl", version: "8.0.0" },
          { name: "npm", kind: "sdk", source: "PATH:npm", version: "10.8.1" }
        ],
        modelEvidence: ["用户运行 npm test"]
      })
    );

    expect(selectedCandidate(plan.candidates)).toMatchObject({
      title: expect.stringContaining("npm"),
      source: "PATH:npm"
    });
    expect(plan.candidates[0]).toMatchObject({
      title: expect.stringContaining("npm")
    });
  });
});
