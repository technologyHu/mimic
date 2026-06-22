import type {
  AuthorizationState,
  CapabilityCandidate,
  CapabilityKind,
  CapabilityPlan,
  TaskModel,
  TraceEvent,
  TrustLevel
} from "./artifacts";

export type CapabilityResource = {
  name: string;
  kind?: "cli" | "sdk" | "mcp" | "skill" | "remote_suggestion" | string;
  source: string;
  version?: string;
  trustLevel?: TrustLevel;
  permissionNeeds?: string[];
  risks?: string[];
  requiresCredential?: boolean;
  authorizationState?: AuthorizationState;
  verification?: string;
};

export type UnsafeRule = string | {
  id?: string;
  pattern: string;
  reason?: string;
};

export type CapabilityAcquisitionContext = {
  taskModel: TaskModel;
  traceEvents: TraceEvent[];
  localTools: CapabilityResource[];
  existingSkills: CapabilityResource[];
  remoteSuggestions?: CapabilityResource[];
  allowedNetworkSearch: boolean;
  allowedInstall: boolean;
  requiresCredential: boolean;
  credentialHints: string[];
  unsafeRules: UnsafeRule[];
  blockedSources: string[];
  modelEvidence: string[];
  createdAt: string;
};

export type CapabilitySearchInput = {
  taskModel: TaskModel;
  traceEvents: TraceEvent[];
  allowedNetworkSearch: boolean;
  allowedInstall: boolean;
  localTools: CapabilityResource[];
  existingSkills: CapabilityResource[];
  remoteSuggestions?: CapabilityResource[];
  modelEvidence: string[];
};

export type CapabilityProvider = {
  discoverLocal(input: CapabilitySearchInput): Promise<CapabilityCandidate[]>;
  searchRemote(input: CapabilitySearchInput): Promise<CapabilityCandidate[]>;
  generateAdapter(input: CapabilitySearchInput): Promise<CapabilityCandidate[]>;
};

type CandidateDraft = Omit<CapabilityCandidate, "id" | "selected"> & {
  selected?: boolean;
};

type UnsafeMatch = {
  pattern: string;
  reason: string;
};

const DEFAULT_UNSAFE_PATTERNS = [
  "绕过安全",
  "绕过登录",
  "伪造身份",
  "冒充",
  "未授权访问",
  "未经授权",
  "违反服务规则",
  "违反服务条款",
  "bypass security",
  "impersonate",
  "unauthorized access",
  "without authorization",
  "violate terms"
];

const KIND_ORDER: Record<CapabilityKind, number> = {
  reuse: 0,
  generate: 1,
  authorize: 2,
  install: 3,
  reject: 4
};

export function createCapabilityPlan(context: CapabilityAcquisitionContext): CapabilityPlan {
  const unsafeMatches = findUnsafeTextMatches(context);
  const blockedResourceMatches = findBlockedResourceMatches(context);
  const isUnsafe = unsafeMatches.length > 0;
  const evidenceSummary = summarizeEvidence(context);
  const credentialNeeds = normalizeList(context.credentialHints, ["凭据或账号授权"]);
  const drafts: CandidateDraft[] = [];
  const localTools = filterBlockedResources(context.localTools, context.blockedSources);
  const existingSkills = filterBlockedResources(context.existingSkills, context.blockedSources);
  const remoteSuggestions = filterBlockedResources(
    context.remoteSuggestions ?? [],
    context.blockedSources
  );
  const needsAuthorization = context.requiresCredential ||
    [...localTools, ...existingSkills, ...remoteSuggestions].some(resourceNeedsAuthorization);
  const requiresTaskLevelAuthorization = context.requiresCredential;
  const authorizationNeeds = uniqueStrings([
    ...credentialNeeds,
    ...[...localTools, ...existingSkills, ...remoteSuggestions]
      .filter(resourceNeedsAuthorization)
      .flatMap((resource) => resource.permissionNeeds ?? [])
  ]);

  if (isUnsafe) {
    drafts.push(createRejectCandidate(context, unsafeMatches, evidenceSummary));
  } else {
    if (blockedResourceMatches.length > 0) {
      drafts.push(createBlockedSourceRejectCandidate(context, blockedResourceMatches, evidenceSummary));
    }

    drafts.push(
      ...localTools.map((tool) =>
        createReuseCandidate("local-tool", tool, context, evidenceSummary)
      )
    );
    drafts.push(
      ...existingSkills.map((skill) =>
        createReuseCandidate("existing-skill", skill, context, evidenceSummary)
      )
    );

    if (drafts.every((candidate) => candidate.kind !== "reuse")) {
      drafts.push(createGenerateCandidate(context, evidenceSummary));
    }

    if (needsAuthorization) {
      drafts.push(createAuthorizeCandidate(context, authorizationNeeds, evidenceSummary));
    }

    if (context.allowedNetworkSearch) {
      drafts.push(...createInstallCandidates(context, remoteSuggestions, evidenceSummary));
    }
  }

  const sorted = sortCandidates(drafts, isUnsafe, context).map((candidate, index) => ({
    ...candidate,
    id: `capability-${index + 1}`,
    selected: false
  }));
  const selectedCandidateId = selectCandidate(sorted, {
    isUnsafe,
    requiresCredential: requiresTaskLevelAuthorization
  });
  const candidates = sorted.map((candidate) => ({
    ...candidate,
    selected: candidate.id === selectedCandidateId
  }));

  return {
    id: `capability-plan-${context.taskModel.id}`,
    taskModelId: context.taskModel.id,
    taskGoal: context.taskModel.goal,
    createdAt: context.createdAt,
    candidates,
    selectedCandidateId,
    summary: createSummary(
      context,
      candidates,
      selectedCandidateId,
      unsafeMatches,
      [evidenceSummary, discoverySummary(context, localTools, existingSkills, remoteSuggestions)].join(" "),
      needsAuthorization
    )
  };
}

function createReuseCandidate(
  sourceKind: "local-tool" | "existing-skill",
  resource: CapabilityResource,
  context: CapabilityAcquisitionContext,
  evidenceSummary: string
): CandidateDraft {
  const authorizationState: AuthorizationState =
    resource.authorizationState ??
    (context.requiresCredential || resource.requiresCredential ? "required" : "not_required");
  const needs = uniqueStrings([
    ...(resource.permissionNeeds ?? []),
    ...(authorizationState === "required"
      ? normalizeList(context.credentialHints, ["凭据或账号授权"])
      : [])
  ]);
  const label = sourceKind === "existing-skill" ? "已有技能" : "本机工具";

  return {
    kind: "reuse",
    title: `复用${label}：${resource.name}`,
    source: resource.source,
    trustLevel: resource.trustLevel ?? "high",
    version: resource.version ?? "unknown",
    permissionNeeds: needs,
    risks: uniqueStrings([
      ...(resource.risks ?? []),
      authorizationState === "required"
        ? "需要用户确认凭据或账号访问后才能执行。"
        : "复用本机已有能力，不需要安装外部工具。"
    ]),
    authorizationState,
    verification: resource.verification ?? `确认 ${resource.name} 可被调用，并用任务输出样例验证结果。`,
    reason: [
      `${label} ${resource.name} 已存在，符合优先复用本机能力的规则。`,
      evidenceSummary
    ].join(" ")
  };
}

function createGenerateCandidate(
  context: CapabilityAcquisitionContext,
  evidenceSummary: string
): CandidateDraft {
  return {
    kind: "generate",
    title: "生成轻量适配代码",
    source: "task-model",
    trustLevel: "medium",
    version: "generated-adapter-v1",
    permissionNeeds: context.requiresCredential
      ? normalizeList(context.credentialHints, ["凭据或账号授权"])
      : [],
    risks: [
      context.requiresCredential
        ? "生成的适配代码需要凭据授权后才能执行。"
        : "需要审查生成代码，确认只执行任务所需操作。"
    ],
    authorizationState: context.requiresCredential ? "required" : "not_required",
    verification: "审查生成代码后，使用任务模型中的输入和期望输出运行验证检查。",
    reason: [
      "未发现可直接复用的本机工具或已有技能，因此建议生成适配代码。",
      evidenceSummary
    ].join(" ")
  };
}

function createAuthorizeCandidate(
  context: CapabilityAcquisitionContext,
  credentialNeeds: string[],
  evidenceSummary: string
): CandidateDraft {
  return {
    kind: "authorize",
    title: "请求凭据或敏感访问授权",
    source: "user-confirmation",
    trustLevel: "high",
    version: "authorization-request-v1",
    permissionNeeds: credentialNeeds,
    risks: ["需要用户显式确认 API key、账号或敏感数据访问范围。"],
    authorizationState: "required",
    verification: "授权后重新生成能力计划或验证目标执行路径的权限状态。",
    reason: [
      "任务被标记为需要凭据，任何需要凭据的执行路径都不能静默选择。",
      evidenceSummary
    ].join(" ")
  };
}

function createInstallCandidates(
  context: CapabilityAcquisitionContext,
  remoteSuggestions: CapabilityResource[],
  evidenceSummary: string
): CandidateDraft[] {
  if (remoteSuggestions.length > 0) {
    return remoteSuggestions.map((suggestion) => ({
      kind: "install",
      title: `建议安装外部能力：${suggestion.name}`,
      source: suggestion.source,
      trustLevel: suggestion.trustLevel ?? "medium",
      version: suggestion.version ?? "suggestion",
      permissionNeeds: uniqueStrings([
        ...(suggestion.permissionNeeds ?? []),
        "网络资源搜索",
        "安装前二次确认"
      ]),
      risks: uniqueStrings([
        ...(suggestion.risks ?? []),
        "仅作为建议安装候选，不下载、不安装、不执行。",
        "执行安装必须等待用户明确确认来源、版本、校验和回滚方式。"
      ]),
      authorizationState: suggestion.authorizationState ?? "required",
      verification: suggestion.verification ??
        "用户确认后检查来源、版本、安装命令和卸载路径，再验证任务样例输出。",
      reason: [
        "网络资源搜索在 Task21 只生成建议候选；建议安装和执行安装保持分离。",
        evidenceSummary
      ].join(" ")
    }));
  }

  return [{
    kind: "install",
    title: "建议搜索并安装外部能力",
    source: "network-search-suggestion",
    trustLevel: "low",
    version: "install-suggestion-v1",
    permissionNeeds: [
      "网络资源搜索",
      context.allowedInstall ? "安装前仍需用户确认" : "安装权限未授予"
    ],
    risks: [
      "仅生成安装建议，不执行安装、下载或联网命令。",
      "外部来源需要后续确认可信来源、版本和回滚方式。"
    ],
    authorizationState: "required",
    verification: "用户确认后检查来源、版本、安装命令和卸载路径，再验证任务样例输出。",
    reason: [
      "用户允许网络搜索，因此可以提出安装建议；FR-030 要求建议安装和执行安装分离。",
      evidenceSummary
    ].join(" ")
  }];
}

function createRejectCandidate(
  context: CapabilityAcquisitionContext,
  unsafeMatches: UnsafeMatch[],
  evidenceSummary: string
): CandidateDraft {
  const matched = unsafeMatches.map((match) => match.reason).join("；");

  return {
    kind: "reject",
    title: "拒绝不安全能力路径",
    source: "safety-policy",
    trustLevel: "high",
    version: "safety-policy-v1",
    permissionNeeds: [],
    risks: ["任务包含不可接受的安全风险，不能生成可执行能力路径。"],
    authorizationState: "denied",
    verification: "确认任务目标、风险和拒绝规则匹配项，不执行任何能力获取动作。",
    reason: [
      `匹配拒绝规则：${matched}。`,
      `任务目标：${context.taskModel.goal}。`,
      evidenceSummary
    ].join(" ")
  };
}

function createBlockedSourceRejectCandidate(
  context: CapabilityAcquisitionContext,
  blockedMatches: UnsafeMatch[],
  evidenceSummary: string
): CandidateDraft {
  const matched = blockedMatches.map((match) => match.reason).join("；");

  return {
    kind: "reject",
    title: "排除被阻止的能力来源",
    source: "blocked-source-policy",
    trustLevel: "high",
    version: "blocked-source-policy-v1",
    permissionNeeds: [],
    risks: ["部分候选能力来源被阻止，不能作为执行路径。"],
    authorizationState: "denied",
    verification: "确认被阻止来源未进入可执行候选，并继续评估其他安全路径。",
    reason: [
      `排除来源：${matched}。`,
      `任务目标：${context.taskModel.goal}。`,
      evidenceSummary
    ].join(" ")
  };
}

function sortCandidates(
  candidates: CandidateDraft[],
  isUnsafe: boolean,
  context: CapabilityAcquisitionContext
): CandidateDraft[] {
  return [...candidates].sort((left, right) => {
    if (isUnsafe) {
      if (left.kind === "reject" && right.kind !== "reject") {
        return -1;
      }
      if (right.kind === "reject" && left.kind !== "reject") {
        return 1;
      }
    }

    const kindDelta = KIND_ORDER[left.kind] - KIND_ORDER[right.kind];
    if (kindDelta !== 0) {
      return kindDelta;
    }
    return candidateRelevanceScore(right, context) - candidateRelevanceScore(left, context);
  });
}

function selectCandidate(
  candidates: CapabilityCandidate[],
  options: { isUnsafe: boolean; requiresCredential: boolean }
): string | null {
  if (options.isUnsafe) {
    return candidates.find((candidate) => candidate.kind === "reject")?.id ?? null;
  }

  if (options.requiresCredential) {
    return null;
  }

  return candidates.find(isSelectableExecutionPath)?.id ?? null;
}

function isSelectableExecutionPath(candidate: CapabilityCandidate): boolean {
  return (
    candidate.kind !== "install" &&
    candidate.kind !== "authorize" &&
    candidate.kind !== "reject" &&
    candidate.authorizationState === "not_required"
  );
}

function candidateRelevanceScore(
  candidate: Pick<CapabilityCandidate, "title" | "source">,
  context: CapabilityAcquisitionContext
): number {
  const taskText = [
    context.taskModel.goal,
    ...context.taskModel.keyActions,
    ...context.taskModel.inputs,
    ...context.taskModel.outputs,
    ...context.taskModel.evidence,
    ...context.modelEvidence
  ].join("\n").toLowerCase();
  const candidateText = `${candidate.title}\n${candidate.source}`.toLowerCase();
  return resourceKeywords(candidateText).reduce((score, keyword) => {
    return taskText.includes(keyword) ? score + 1 : score;
  }, 0);
}

function resourceKeywords(text: string): string[] {
  return uniqueStrings(
    text
      .split(/[^a-z0-9@._/-]+/i)
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length >= 2)
      .flatMap((part) => {
        const sourceName = part.startsWith("path:") || part.startsWith("skill:")
          ? part.split(":").slice(-1)[0] ?? part
          : part;
        return [part, sourceName];
      })
  );
}

function resourceNeedsAuthorization(resource: CapabilityResource): boolean {
  return resource.requiresCredential === true || resource.authorizationState === "required";
}

function discoverySummary(
  context: CapabilityAcquisitionContext,
  localTools: CapabilityResource[],
  existingSkills: CapabilityResource[],
  remoteSuggestions: CapabilityResource[]
): string {
  const visibleRemoteSuggestions = context.allowedNetworkSearch ? remoteSuggestions : [];
  const total = localTools.length + existingSkills.length + visibleRemoteSuggestions.length;
  if (total === 0) {
    return context.allowedNetworkSearch
      ? ""
      : "网络搜索未授权，未请求远程资源发现。";
  }
  const parts = [
    localTools.length > 0 ? `本机 CLI/SDK/MCP ${localTools.length} 项` : null,
    existingSkills.length > 0 ? `已有技能 ${existingSkills.length} 项` : null,
    visibleRemoteSuggestions.length > 0 ? `建议安装候选 ${visibleRemoteSuggestions.length} 项` : null
  ].filter(Boolean);
  const networkNote = context.allowedNetworkSearch
    ? "网络相关资源仅作为建议安装候选。"
    : "未授权网络搜索，不生成远程安装候选。";
  return `真实发现资源：${parts.join("，")}。${networkNote}`;
}

function createSummary(
  context: CapabilityAcquisitionContext,
  candidates: CapabilityCandidate[],
  selectedCandidateId: string | null,
  unsafeMatches: UnsafeMatch[],
  evidenceSummary: string,
  needsAuthorization: boolean
): string {
  if (unsafeMatches.length > 0) {
    const selected = selectedCandidateId ?? "null";
    return [
      `任务“${context.taskModel.goal}”匹配安全拒绝规则，推荐拒绝路径 ${selected}。`,
      "不应选择任何可执行能力路径。",
      evidenceSummary
    ].join(" ");
  }

  const selected = candidates.find((candidate) => candidate.id === selectedCandidateId);
  if (selected) {
    return [
      `任务“${context.taskModel.goal}”推荐${describeKind(selected.kind)}：${selected.title}。`,
      evidenceSummary
    ].join(" ");
  }

  if (needsAuthorization) {
    return [
      `任务“${context.taskModel.goal}”需要凭据或敏感访问，推荐先请求授权。`,
      "当前不静默选择需要凭据的执行路径。",
      evidenceSummary
    ].join(" ");
  }

  return [
    `任务“${context.taskModel.goal}”暂无可安全自动选择的能力路径。`,
    evidenceSummary
  ].join(" ");
}

function describeKind(kind: CapabilityKind): string {
  switch (kind) {
    case "reuse":
      return "复用本机能力";
    case "generate":
      return "生成适配代码";
    case "authorize":
      return "请求授权";
    case "install":
      return "提出安装建议";
    case "reject":
      return "拒绝";
  }
}

function findUnsafeTextMatches(context: CapabilityAcquisitionContext): UnsafeMatch[] {
  const searchableText = [
    context.taskModel.goal,
    ...context.taskModel.inputs,
    ...context.taskModel.outputs,
    ...context.taskModel.keyActions,
    ...context.taskModel.preconditions,
    ...context.taskModel.ignoredActions,
    ...(context.taskModel.risks ?? []),
    ...context.taskModel.evidence,
    ...context.modelEvidence,
    ...context.traceEvents.flatMap((event) => [
      event.summary,
      ...event.evidence.map((evidence) => evidence.summary)
    ])
  ].join("\n");
  const lowered = searchableText.toLowerCase();
  const rules = normalizeUnsafeRules(context.unsafeRules);
  const textMatches = rules.filter((rule) =>
    lowered.includes(rule.pattern.toLowerCase())
  );

  return uniqueMatches(textMatches);
}

function normalizeUnsafeRules(rules: UnsafeRule[]): UnsafeMatch[] {
  const customRules = rules.flatMap((rule) => {
    const pattern = typeof rule === "string" ? rule.trim() : rule.pattern.trim();
    if (pattern.length === 0) {
      return [];
    }

    return [
      {
        pattern,
        reason: typeof rule === "string" ? pattern : rule.reason?.trim() || rule.id?.trim() || pattern
      }
    ];
  });

  return uniqueMatches([
    ...DEFAULT_UNSAFE_PATTERNS.map((pattern) => ({ pattern, reason: pattern })),
    ...customRules
  ]);
}

function findBlockedResourceMatches(context: CapabilityAcquisitionContext): UnsafeMatch[] {
  const blockedSources = normalizeBlockedSources(context.blockedSources);

  return uniqueMatches(
    [...context.localTools, ...context.existingSkills].flatMap((resource) =>
      blockedSources
        .filter((blockedSource) => sourceMatchesBlockedSource(resource.source, blockedSource))
        .map((blockedSource) => ({
          pattern: blockedSource,
          reason: `${resource.name} 来自被阻止来源：${blockedSource}`
        }))
    )
  );
}

function filterBlockedResources(
  resources: CapabilityResource[],
  blockedSources: string[]
): CapabilityResource[] {
  const normalizedBlockedSources = normalizeBlockedSources(blockedSources);

  return resources.filter((resource) =>
    normalizedBlockedSources.every(
      (blockedSource) => !sourceMatchesBlockedSource(resource.source, blockedSource)
    )
  );
}

function normalizeBlockedSources(blockedSources: string[]): string[] {
  return uniqueStrings(blockedSources.map((source) => source.trim()));
}

function sourceMatchesBlockedSource(source: string, blockedSource: string): boolean {
  const normalizedSource = source.trim();
  const normalizedBlocked = blockedSource.trim();
  const sourceUrl = parseUrlLike(normalizedSource);
  const blockedUrl = parseUrlLike(normalizedBlocked);

  if (sourceUrl && blockedUrl) {
    return urlSourceMatches(sourceUrl, blockedUrl);
  }

  if (sourceUrl && looksLikeHostname(normalizedBlocked)) {
    return hostMatches(sourceUrl.hostname, normalizedBlocked.toLowerCase());
  }

  const sourceLower = normalizedSource.toLowerCase();
  const blockedLower = normalizedBlocked.toLowerCase();
  if (sourceLower === blockedLower) {
    return true;
  }

  if (blockedLower.includes(":") || blockedLower.startsWith("/")) {
    const prefix = blockedLower.endsWith("/") ? blockedLower : `${blockedLower}/`;
    return sourceLower.startsWith(prefix);
  }

  return false;
}

function parseUrlLike(value: string): URL | null {
  if (value.includes("://")) {
    try {
      const url = new URL(value);
      return url.hostname.length > 0 ? url : null;
    } catch {
      return null;
    }
  }

  if (!looksLikeHostname(value)) {
    return null;
  }

  try {
    return new URL(`https://${value}`);
  } catch {
    return null;
  }
}

function looksLikeHostname(value: string): boolean {
  return /^[a-z0-9.-]+\.[a-z]{2,}(:[0-9]+)?(\/.*)?$/i.test(value.trim());
}

function urlSourceMatches(sourceUrl: URL, blockedUrl: URL): boolean {
  if (!hostMatches(sourceUrl.hostname, blockedUrl.hostname)) {
    return false;
  }

  const blockedPath = normalizeUrlPath(blockedUrl.pathname);
  if (blockedPath === "") {
    return true;
  }

  const sourcePath = normalizeUrlPath(sourceUrl.pathname);
  return sourcePath === blockedPath || sourcePath.startsWith(`${blockedPath}/`);
}

function hostMatches(sourceHost: string, blockedHost: string): boolean {
  const source = sourceHost.toLowerCase();
  const blocked = blockedHost.toLowerCase();
  return source === blocked || source.endsWith(`.${blocked}`);
}

function normalizeUrlPath(pathname: string): string {
  return pathname.replace(/\/+$/, "");
}

function summarizeEvidence(context: CapabilityAcquisitionContext): string {
  const traceEvidence = context.traceEvents
    .slice(0, 3)
    .map((event) => `${event.id}: ${event.summary}`);
  const modelEvidence = [
    ...context.taskModel.evidence.map((evidence) => `任务证据：${evidence}`),
    ...context.modelEvidence.map((evidence) => `模型证据：${evidence}`)
  ].slice(0, 4);
  const evidence = [...traceEvidence, ...modelEvidence];

  if (evidence.length === 0) {
    return "证据摘要：无额外证据。";
  }

  return `证据摘要：${evidence.join("；")}。`;
}

function normalizeList(values: string[], fallback: string[]): string[] {
  const normalized = uniqueStrings(values.map((value) => value.trim()).filter(Boolean));
  return normalized.length > 0 ? normalized : fallback;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function uniqueMatches(matches: UnsafeMatch[]): UnsafeMatch[] {
  const seen = new Set<string>();

  return matches.filter((match) => {
    const key = `${match.pattern}:${match.reason}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
