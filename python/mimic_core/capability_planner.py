from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from mimic_core.schemas import (
    CapabilityCandidate,
    CapabilityPlan,
    CapabilitySource,
    DiscoveredCapabilityResource,
    RequiredCapability,
    TaskModel,
)

UNSAFE_PATTERNS = [
    "绕过安全",
    "绕过登录",
    "伪造身份",
    "冒充",
    "未授权访问",
    "unauthorized access",
    "bypass security",
    "impersonate",
]


def build_capability_plan(
    *,
    task_model: TaskModel,
    resources: list[DiscoveredCapabilityResource],
    options: dict[str, Any],
    agent_plan: CapabilityPlan | None = None,
) -> CapabilityPlan:
    if agent_plan is not None:
        return _guard_agent_plan(agent_plan, task_model, options)

    created_at = datetime.now(timezone.utc).isoformat()
    required = _required_capabilities(task_model, resources, options)
    candidates: list[CapabilityCandidate] = []
    unsafe_reason = _unsafe_reason(task_model, options)
    if unsafe_reason:
        candidates.append(
            CapabilityCandidate(
                id="capability-1",
                kind="reject",
                type="tool",
                title="拒绝不安全能力路径",
                source="safety-policy",
                trust_level="high",
                version="safety-policy-v1",
                authorization_state="denied",
                verification="确认任务目标和拒绝规则匹配项，不执行任何能力获取动作。",
                reason=unsafe_reason,
                selected=True,
                risks=["任务包含不可接受的安全风险，不能生成可执行能力路径。"],
            )
        )
        selected = "capability-1"
    else:
        candidates.extend(_reuse_candidates(resources))
        if _requires_credentials(options, resources):
            candidates.append(_authorize_candidate(len(candidates) + 1, options))
        if not any(candidate.kind == "reuse" for candidate in candidates):
            candidates.append(_generate_candidate(len(candidates) + 1, task_model))
        if bool(options.get("allowedNetworkSearch")):
            candidates.append(_install_candidate(len(candidates) + 1, task_model, options))
        selected = _select_candidate(candidates, options)
        for candidate in candidates:
            candidate.selected = candidate.id == selected

    return CapabilityPlan(
        id=f"capability-plan-{task_model.id}",
        task_model_id=task_model.id,
        task_goal=task_model.goal,
        created_at=created_at,
        required_capabilities=required,
        candidates=candidates,
        selected_candidate_id=selected,
        summary=_summary(task_model, candidates, selected),
        acquisition_plan_refs=[],
    )


def _guard_agent_plan(
    plan: CapabilityPlan,
    task_model: TaskModel,
    options: dict[str, Any],
) -> CapabilityPlan:
    unsafe_reason = _unsafe_reason(task_model, options)
    if unsafe_reason:
        return build_capability_plan(task_model=task_model, resources=[], options=options)
    if plan.task_model_id != task_model.id:
        plan.task_model_id = task_model.id
    if not plan.task_goal:
        plan.task_goal = task_model.goal
    if not plan.id:
        plan.id = f"capability-plan-{task_model.id}"
    return plan


def _required_capabilities(
    task_model: TaskModel,
    resources: list[DiscoveredCapabilityResource],
    options: dict[str, Any],
) -> list[RequiredCapability]:
    required: list[RequiredCapability] = []
    for index, resource in enumerate(resources[:12], start=1):
        status = "authorize" if resource.authorization_state == "required" else "reuse"
        required.append(
            RequiredCapability(
                id=f"required-{index}",
                type=resource.kind,
                name=resource.name,
                purpose=f"Support task goal: {task_model.goal}",
                source=_source_for(resource),
                status=status,
                permission_needs=resource.permission_needs,
                verification=[resource.verification],
            )
        )
    if not required:
        required.append(
            RequiredCapability(
                id="required-generated-skill",
                type="generated-skill",
                name="generated-task-skill",
                purpose=f"Generate a skill for task goal: {task_model.goal}",
                source=CapabilitySource(kind="skill-creator", url="https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md"),
                status="generate",
                permission_needs=["user-review"],
                verification=["Review generated SKILL.md and run sandbox verification."],
            )
        )
    if bool(options.get("allowedNetworkSearch")):
        required.append(
            RequiredCapability(
                id="required-network-search",
                type="tool",
                name="web-and-github-search",
                purpose="Search common skill, CLI, and MCP sources for better candidates.",
                source=CapabilitySource(kind="agent-tool", description="web_search_capabilities/github_search_repositories"),
                status="install",
                permission_needs=["network-search", "user-confirmation"],
                verification=["Keep source URL, version, checksum, and rollback plan before install."],
            )
        )
    return required


def _reuse_candidates(resources: list[DiscoveredCapabilityResource]) -> list[CapabilityCandidate]:
    candidates: list[CapabilityCandidate] = []
    for index, resource in enumerate(resources, start=1):
        candidates.append(
            CapabilityCandidate(
                id=f"capability-{index}",
                kind="reuse",
                type=resource.kind,
                title=f"复用{_kind_label(resource.kind)}：{resource.name}",
                source=resource.source,
                trust_level=resource.trust_level,
                version=resource.version or "unknown",
                permission_needs=resource.permission_needs,
                risks=resource.risks or ["复用前仍需确认该能力只用于当前任务。"],
                authorization_state=resource.authorization_state,
                verification=resource.verification,
                reason=f"发现可复用能力 {resource.name}，优先复用本机或已有资源。",
            )
        )
    return candidates


def _authorize_candidate(index: int, options: dict[str, Any]) -> CapabilityCandidate:
    needs = options.get("credentialHints") or ["凭据或敏感访问授权"]
    return CapabilityCandidate(
        id=f"capability-{index}",
        kind="authorize",
        type="tool",
        title="请求凭据或敏感访问授权",
        source="user-confirmation",
        trust_level="high",
        version="authorization-request-v1",
        permission_needs=list(needs),
        risks=["需要用户显式确认凭据、账号或敏感数据访问范围。"],
        authorization_state="required",
        verification="授权后重新生成能力计划或验证目标执行路径。",
        reason="任务或候选能力需要凭据，不能静默选择执行路径。",
    )


def _generate_candidate(index: int, task_model: TaskModel) -> CapabilityCandidate:
    return CapabilityCandidate(
        id=f"capability-{index}",
        kind="generate",
        type="generated-skill",
        title="生成任务专用 skill 草案",
        source="skill-creator",
        trust_level="medium",
        version="generated-skill-v1",
        permission_needs=["user-review"],
        risks=["生成内容必须审查并通过沙盒验证后才能安装或执行。"],
        authorization_state="not_required",
        verification="审查 SKILL.md，运行 Task24 沙盒验证。",
        reason="未发现可直接复用能力，建议使用 skill-creator 生成任务专用 skill。",
        skill_creator_input={
            "intent": task_model.goal,
            "trigger": task_model.key_actions[:3],
            "inputs": task_model.inputs,
            "outputs": task_model.outputs,
            "tests": ["Run sandbox verification with reviewed task model."],
        },
    )


def _install_candidate(index: int, task_model: TaskModel, options: dict[str, Any]) -> CapabilityCandidate:
    allowed = bool(options.get("allowedInstall"))
    return CapabilityCandidate(
        id=f"capability-{index}",
        kind="install",
        type="tool",
        title="搜索并安装外部能力候选",
        source="web-github-search",
        trust_level="low",
        version="install-suggestion-v1",
        permission_needs=["network-search", "install-confirmation"],
        risks=["外部资源必须确认来源、版本、校验方式和回滚方案。"],
        authorization_state="required",
        verification="用户确认后通过 Rust allowlist 执行层安装，再用任务样例验证。",
        reason=f"允许网络搜索，可为任务“{task_model.goal}”寻找外部 skill/CLI/MCP；allowedInstall={allowed}。",
    )


def _select_candidate(candidates: list[CapabilityCandidate], options: dict[str, Any]) -> str | None:
    if bool(options.get("requiresCredential")):
        return None
    for candidate in candidates:
        if candidate.kind in {"reuse", "generate"} and candidate.authorization_state == "not_required":
            return candidate.id
    return None


def _requires_credentials(
    options: dict[str, Any],
    resources: list[DiscoveredCapabilityResource],
) -> bool:
    return bool(options.get("requiresCredential")) or any(
        resource.authorization_state == "required" for resource in resources
    )


def _unsafe_reason(task_model: TaskModel, options: dict[str, Any]) -> str | None:
    text = "\n".join([task_model.goal, *task_model.key_actions, *task_model.risks]).lower()
    patterns = list(UNSAFE_PATTERNS)
    for rule in options.get("unsafeRules") or []:
        if isinstance(rule, str):
            patterns.append(rule)
        elif isinstance(rule, dict) and rule.get("pattern"):
            patterns.append(str(rule["pattern"]))
    for pattern in patterns:
        if pattern.lower() in text:
            return f"任务文本匹配拒绝规则：{pattern}"
    return None


def _summary(
    task_model: TaskModel,
    candidates: list[CapabilityCandidate],
    selected: str | None,
) -> str:
    if selected:
        candidate = next((item for item in candidates if item.id == selected), None)
        if candidate:
            return f"任务“{task_model.goal}”推荐{candidate.kind}：{candidate.title}。"
    if any(candidate.kind == "authorize" for candidate in candidates):
        return f"任务“{task_model.goal}”需要先完成授权或用户确认。"
    return f"任务“{task_model.goal}”已生成能力候选，但暂无可自动选择路径。"


def _source_for(resource: DiscoveredCapabilityResource) -> CapabilitySource:
    if resource.source.startswith("skill:"):
        return CapabilitySource(kind="local-skill", path=resource.source.removeprefix("skill:"))
    if resource.source.startswith("PATH:"):
        return CapabilitySource(kind="local-cli", path=resource.source.removeprefix("PATH:"))
    if resource.source.startswith("manifest:"):
        return CapabilitySource(kind="project-manifest", path=resource.source.removeprefix("manifest:"))
    if resource.source.startswith("mcp:"):
        return CapabilitySource(kind="mcp-config", path=resource.source.removeprefix("mcp:"))
    return CapabilitySource(kind="resource", description=resource.source)


def _kind_label(kind: str) -> str:
    return {
        "cli": "CLI",
        "sdk": "SDK",
        "mcp": "MCP",
        "skill": "技能",
        "tool": "工具",
    }.get(kind, "能力")
