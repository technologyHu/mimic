import type {
  PendingAction,
  PendingActionKind,
  SkillGenerationReport,
  SkillPackage,
  VerificationResult
} from "./artifacts";

export type ActionConfirmationContext = {
  skillPackage?: SkillPackage | null;
  report?: SkillGenerationReport | null;
  verification?: VerificationResult | null;
  modelProvider?: string;
  modelEndpoint?: string | null;
};

export type ActionConfirmationCopy = {
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  confirmedMessage: string;
  cancelledMessage: string;
  impact: string[];
  riskWarnings: string[];
};

const ACTION_LABELS: Record<PendingActionKind, string> = {
  codex: "安装到 Codex",
  claude: "安装到 Claude Code",
  "open-directory": "打开技能目录",
  export: "导出技能包",
  "delete-session": "删除会话",
  "start-analysis": "开始分析视频",
  "model-upload-video": "上传视频到模型",
  "model-upload-context": "上传敏感上下文到模型",
  "tool-installation": "外部工具安装",
  "capability-network-search": "启用网络搜索",
  "capability-plan-fallback": "继续使用降级能力计划生成技能"
};

export function describePendingAction(
  action: PendingAction,
  context: ActionConfirmationContext = {}
): ActionConfirmationCopy {
  const label = ACTION_LABELS[action.kind];
  const title = action.kind === "tool-installation"
    ? (action.toolInstallationPlan?.kind === "customAdapter" ? "确认生成 adapter" : "确认安装外部工具")
    : action.kind === "start-analysis"
      ? "确认开始分析视频"
      : action.kind === "capability-plan-fallback"
        ? "确认使用降级能力计划"
      : action.kind === "capability-network-search"
        ? "确认启用网络搜索"
      : `确认${label}`;
  const riskWarnings = createRiskWarnings(action, context);

  return {
    title,
    confirmLabel: action.kind === "start-analysis" ? "开始分析" : "确认执行",
    cancelLabel: "取消",
    confirmedMessage: `操作已确认：${label}。`,
    cancelledMessage: `已取消：${label}。`,
    impact: createImpactMessages(action, context),
    riskWarnings
  };
}

function createImpactMessages(
  action: PendingAction,
  context: ActionConfirmationContext
): string[] {
  const kind = action.kind;
  const skillName = context.skillPackage?.name ?? "当前技能包";

  if (kind === "codex") {
    return [
      `将准备把 ${skillName} 写入 Codex 的技能目录。`,
      `写入位置：${action.targetRoot ?? "Codex 技能目录（当前尚未解析真实路径）"}。`,
      "请先审查 SKILL.md、脚本和引用文件，确认没有未经授权的凭据、路径或外部调用。"
    ];
  }

  if (kind === "claude") {
    return [
      `将准备把 ${skillName} 写入 Claude Code 的技能目录。`,
      `写入位置：${action.targetRoot ?? "Claude Code 技能目录（当前尚未解析真实路径）"}。`,
      "请先审查 SKILL.md、脚本和引用文件，确认目标 Agent 可以安全使用该技能。"
    ];
  }

  if (kind === "open-directory") {
    return [
      `将准备打开 ${skillName} 所在的本地目录。`,
      "该操作会暴露本机文件路径和生成产物位置。"
    ];
  }

  if (kind === "export") {
    return [
      `将准备导出 ${skillName} 的技能包归档。`,
      "导出前请确认包内没有敏感 URL、剪贴板内容、文件路径或凭据引用。"
    ];
  }

  if (kind === "delete-session") {
    return [
      `将删除会话 ${action.sessionId ?? "当前会话"} 的本地产物。`,
      `会话目录：${action.sessionRootPath ?? "Mimic sessions root 内的对应会话目录"}。`,
      "删除范围包括录屏、时间线、任务模型、能力计划、技能包、验证报告和模型输入缓存。",
      "删除后本机产物目录将不可从 Mimic 运行历史中恢复。"
    ];
  }

  if (kind === "start-analysis") {
    return [
      "将使用当前视频理解模型配置分析已保存的视频。",
      "分析完成后会生成任务模型、关键动作、工作流和后续技能生成所需的中间产物。",
      "取消后不会丢失视频，仍可回到录制会话点击“开始分析”。"
    ];
  }

  if (kind === "tool-installation") {
    const plan = action.toolInstallationPlan;
    if (!plan) {
      return ["将准备执行外部工具获取动作，但当前确认缺少结构化安装计划。"];
    }
    const command = plan.command
      ? [plan.command.program, ...plan.command.args].join(" ")
      : `write adapter ${plan.adapter?.relativePath ?? "adapters/generated-adapter.ts"}`;
    return [
      `来源：${plan.source}`,
      `版本：${plan.version}`,
      `校验方式：${plan.checksumDescription}`,
      `拟执行命令：${command}`,
      ...plan.writeLocations.map((location) => `写入位置：${location}`),
      `卸载建议：${plan.uninstall}`,
      `回滚建议：${plan.rollback.join("；")}`,
      plan.kind === "customAdapter"
        ? "生成后只写入受管 session 目录，不会自动执行生成代码。"
        : "确认后才会调用结构化 allowlist 执行层；不会执行任意 shell 字符串。"
    ];
  }

  if (kind === "capability-plan-fallback") {
    return [
      "能力计划已降级，可能来自 deterministic fallback、TypeScript fallback 或建议型来源。",
      `降级原因：${action.fallbackReason ?? "未返回具体原因"}。`,
      "确认后才会继续调用 skill-creator 生成技能；取消会停留在能力计划预览，便于先人工审查。"
    ];
  }

  if (kind === "capability-network-search") {
    return [
      "仅为下一次能力计划生成启用网络搜索。",
      "Mimic 会把搜索授权传给 Python capability-planning 工具，但不会授权安装或执行外部工具。",
      "本次生成结束或取消后，网络搜索会恢复为默认关闭。"
    ];
  }

  if (kind === "model-upload-video") {
    return [
      `将准备把视频片段、关键帧和屏幕 OCR 输入上传到 ${context.modelProvider ?? "配置的模型供应商"}。`,
      `目标 endpoint：${context.modelEndpoint ?? "未配置，将使用供应商默认 endpoint"}。`,
      "拒绝后可改用本地模型或降级为仅基于已采集文本的分析。"
    ];
  }

  return [
    `将准备把浏览器 URL、剪贴板、文件路径或辅助功能摘要上传到 ${context.modelProvider ?? "配置的模型供应商"}。`,
    `目标 endpoint：${context.modelEndpoint ?? "未配置，将使用供应商默认 endpoint"}。`,
    "拒绝后可关闭上下文上传，或仅使用非敏感的本地事件摘要。"
  ];
}

function createRiskWarnings(
  action: PendingAction,
  context: ActionConfirmationContext
): string[] {
  const kind = action.kind;
  const warnings: string[] = [];

  if ((kind === "codex" || kind === "claude") && context.report?.status === "failed") {
    warnings.push("生成报告显示失败：这是半成品技能，继续安装可能导致目标 Agent 加载不可用或不完整的技能。");
  }

  if (
    (kind === "codex" || kind === "claude") &&
    context.verification &&
    context.verification.status !== "passed"
  ) {
    warnings.push("验证未通过：继续安装前应先修复失败原因，除非你明确接受风险。");
  }

  if (
    (kind === "codex" || kind === "claude") &&
    context.verification?.status === "passed" &&
    (context.verification.executionResult.status !== "passed" ||
      context.verification.mode !== "sandbox")
  ) {
    warnings.push("尚未执行真实沙盒命令：当前只是基础验证通过，普通安装前应启用真实沙箱验证。");
  }

  if (
    (kind === "codex" || kind === "claude") &&
    !context.verification
  ) {
    warnings.push("尚未验证：建议先运行验证，再继续安装。");
  }

  if (kind === "model-upload-video") {
    warnings.push("视频或关键帧可能包含屏幕内容、账号信息、私有文档或客户数据。");
  }

  if (kind === "model-upload-context") {
    warnings.push("上下文事件可能包含浏览器 URL、剪贴板内容、文件路径和辅助功能文本。");
  }

  if (kind === "delete-session") {
    warnings.push("删除会话会移除本机录屏和生成产物；该操作不可自动恢复。");
  }

  if (kind === "tool-installation") {
    warnings.push(...(action.toolInstallationPlan?.risks ?? []));
    warnings.push("外部工具或生成 adapter 可能引入第三方代码；执行前请核对来源、版本、命令和回滚方式。");
  }

  if (kind === "capability-plan-fallback") {
    warnings.push("降级能力计划置信度较低：继续生成前请确认候选能力、权限需求和验证方式可接受。");
  }

  if (kind === "capability-network-search") {
    warnings.push("网络搜索可能访问外部资源并暴露任务关键词；确认前不会启用。");
  }

  return warnings;
}
