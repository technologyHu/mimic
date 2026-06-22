from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .schemas import EvidenceSummary, SensitivityPolicy, SkillGenerationContext


REQUIRED_FILES = {
    "task_model": "task-model.json",
    "capability_plan": "capability-plan.json",
}

OPTIONAL_DEFAULTS: dict[str, dict[str, Any]] = {
    "authorization_summary": {
        "status": "not_required",
        "notes": "No authorization-summary.json was provided.",
    },
    "verification_strategy": {
        "status": "not_provided",
        "checks": ["Validate generated skill package structure before installation."],
    },
}

SECRET_KEY_PATTERN = re.compile(
    r"(api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password|credential|private[-_]?key|authorization(?!state$))",
    re.IGNORECASE,
)
SECRET_VALUE_PATTERN = re.compile(
    r"((?<![A-Za-z0-9])sk-[A-Za-z0-9_\-]{8,}|ghp_[A-Za-z0-9_]{8,}|Bearer\s+[A-Za-z0-9._\-]+|[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|SECRET[A-Za-z0-9_\-]*|(?:password|api_key)\s*=\s*[^\s,;]+)",
    re.IGNORECASE,
)
SECRET_REFERENCE_KEYS = {"apiKeyRef", "api_key_ref"}


class ContextBuildError(RuntimeError):
    pass


def build_skill_generation_context(session_dir: Path | str) -> SkillGenerationContext:
    root = Path(session_dir)
    if not root.exists():
        raise ContextBuildError(f"session directory does not exist: {root}")

    task_model = _read_required(root, REQUIRED_FILES["task_model"])
    capability_plan = _read_required(root, REQUIRED_FILES["capability_plan"])
    authorization_summary = _read_optional(
        root,
        "authorization-summary.json",
        OPTIONAL_DEFAULTS["authorization_summary"],
    )
    verification_strategy = _read_optional(
        root,
        "verification-strategy.json",
        OPTIONAL_DEFAULTS["verification_strategy"],
    )
    agent_model_config = _read_optional(root, "agent-model-config.json", {})
    trace_summary = _read_optional(root, "trace-summary.json", {})

    redacted_fields: list[str] = []
    safe_task_model = _redact(task_model, "task-model.json", redacted_fields)
    safe_capability_plan = _redact(capability_plan, "capability-plan.json", redacted_fields)
    safe_authorization = _redact(
        authorization_summary,
        "authorization-summary.json",
        redacted_fields,
    )
    safe_verification = _redact(
        verification_strategy,
        "verification-strategy.json",
        redacted_fields,
    )
    safe_agent_model_config = _redact(
        agent_model_config,
        "agent-model-config.json",
        redacted_fields,
    )
    safe_trace = _redact(trace_summary, "trace-summary.json", redacted_fields)

    return SkillGenerationContext(
        task_model=safe_task_model,
        capability_plan=safe_capability_plan,
        authorization_summary=safe_authorization,
        verification_strategy=safe_verification,
        evidence_summary=_build_evidence_summary(safe_task_model, safe_trace),
        sensitivity_policy=SensitivityPolicy(redacted_fields=redacted_fields),
        agent_model_config=safe_agent_model_config,
    )


def input_summary(context: SkillGenerationContext) -> list[str]:
    goal = str(context.task_model.get("goal") or "Untitled task")
    selected = str(context.capability_plan.get("selectedCandidateId") or "no selected candidate")
    auth = str(context.authorization_summary.get("status") or "unknown")
    summary = [
        f"Task model: {goal}",
        f"Capability plan selected candidate: {selected}",
        f"Authorization summary: {auth}",
        f"Redacted fields: {len(context.sensitivity_policy.redacted_fields)}",
    ]
    if context.agent_model_config:
        provider = context.agent_model_config.get("provider") or "unknown"
        model = context.agent_model_config.get("model") or "unknown"
        summary.insert(3, f"Agent model: {provider} / {model}")
    return summary


def _read_required(root: Path, filename: str) -> dict[str, Any]:
    path = root / filename
    if not path.exists():
        raise ContextBuildError(f"required input {filename} is missing")
    return _read_json_object(path)


def _read_optional(root: Path, filename: str, default: dict[str, Any]) -> dict[str, Any]:
    path = root / filename
    if not path.exists():
        return dict(default)
    return _read_json_object(path)


def _read_json_object(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ContextBuildError(f"invalid JSON in {path.name}: {exc}") from exc
    if not isinstance(value, dict):
        raise ContextBuildError(f"{path.name} must contain a JSON object")
    return value


def _build_evidence_summary(
    task_model: dict[str, Any],
    trace_summary: dict[str, Any],
) -> EvidenceSummary:
    return EvidenceSummary(
        key_actions=_string_list(trace_summary.get("keyActions") or task_model.get("keyActions")),
        keyframes=_string_list(trace_summary.get("keyframes")),
        ocr_snippets=_string_list(trace_summary.get("ocrSnippets")),
        context_event_summaries=_string_list(trace_summary.get("contextEventSummaries")),
    )


def _string_list(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(item) for item in value]
    if isinstance(value, str):
        return [value]
    return []


def _redact(value: Any, path: str, redacted_fields: list[str]) -> Any:
    if isinstance(value, dict):
        output: dict[str, Any] = {}
        for key, item in value.items():
            child_path = f"{path}:{key}"
            if str(key) not in SECRET_REFERENCE_KEYS and SECRET_KEY_PATTERN.search(str(key)):
                output[key] = "[REDACTED]"
                redacted_fields.append(child_path)
            else:
                output[key] = _redact(item, child_path, redacted_fields)
        return output

    if isinstance(value, list):
        return [_redact(item, f"{path}[{index}]", redacted_fields) for index, item in enumerate(value)]

    if isinstance(value, str) and SECRET_VALUE_PATTERN.search(value):
        redacted_fields.append(path)
        return SECRET_VALUE_PATTERN.sub("[REDACTED]", value)

    return value
