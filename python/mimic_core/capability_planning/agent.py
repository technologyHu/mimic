from __future__ import annotations

import json
import os
import re
from typing import Any

from mimic_core.schemas import CapabilityPlan
from mimic_core.timeouts import coerce_timeout_seconds

from .tools import get_capability_planning_tools


class CapabilityPlanningError(ValueError):
    pass


def create_capability_planning_agent(
    model_config: dict[str, Any] | None = None,
    *,
    tool_timeout_seconds: float | None = None,
):
    try:
        from openjiuwen.harness import create_deep_agent  # type: ignore[import-not-found]
    except Exception as exc:  # pragma: no cover - exercised by fallback tests
        raise CapabilityPlanningError("openjiuwen.harness.create_deep_agent is unavailable") from exc

    return create_deep_agent(
        name="capability-planning",
        instructions=build_capability_planning_instructions(),
        tools=get_capability_planning_tools(
            default_timeout_seconds=coerce_timeout_seconds(tool_timeout_seconds)
        ),
        model_config=_safe_model_config(model_config or {}),
    )


def build_capability_planning_instructions() -> str:
    return "\n".join(
        [
            "You are Mimic's capability-planning Agent.",
            "Understand the reviewed task model and decide which skills, tools, MCP servers, CLI tools, SDKs, generated skills, or generated tools are required.",
            "Use only provided tools and evidence. Keep sources, permission needs, risks, authorization state, and verification instructions.",
            "Do not install, download, execute, or write outside managed paths. Installation and generation require explicit user confirmation.",
            "Return JSON matching CapabilityPlan with requiredCapabilities, candidates, selectedCandidateId, summary, and acquisitionPlanRefs.",
        ]
    )


def invoke_capability_planning_agent(agent: Any, request: dict[str, Any]) -> CapabilityPlan:
    if hasattr(agent, "invoke"):
        raw = agent.invoke(request)
    elif callable(agent):
        raw = agent(request)
    else:
        raise CapabilityPlanningError("capability-planning Agent is not invokable")
    return parse_capability_plan_output(raw)


def parse_capability_plan_output(raw: Any) -> CapabilityPlan:
    if isinstance(raw, CapabilityPlan):
        return raw
    if isinstance(raw, dict):
        payload = raw.get("capabilityPlan", raw)
        return CapabilityPlan.model_validate(payload)
    if isinstance(raw, str):
        text = raw.strip()
        fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
        if fenced:
            text = fenced.group(1)
        else:
            start = text.find("{")
            end = text.rfind("}")
            if start >= 0 and end > start:
                text = text[start : end + 1]
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as exc:
            raise CapabilityPlanningError("unsupported capability plan output") from exc
        return parse_capability_plan_output(payload)
    raise CapabilityPlanningError("unsupported capability plan output")


def _safe_model_config(config: dict[str, Any]) -> dict[str, Any]:
    safe: dict[str, Any] = {}
    for key in ("provider", "model", "endpoint", "apiBase", "apiKeyRef", "temperature", "maxTokens", "maxOutputTokens"):
        if key in config and config[key] not in (None, ""):
            safe[key] = config[key]
    api_key_ref, api_key_env = _resolve_api_key_ref(config)
    if api_key_ref and "apiKeyRef" not in safe:
        safe["apiKeyRef"] = api_key_ref
    if api_key_env:
        safe["apiKeyEnv"] = api_key_env
    return safe


def _resolve_api_key_ref(config: dict[str, Any]) -> tuple[str | None, str | None]:
    direct = _clean_string(config.get("apiKey"))
    if direct:
        api_key_ref = _clean_string(config.get("apiKeyRef")) or "mimic://agent-model-config/api-key"
        env_name = _api_key_ref_env_name(api_key_ref)
        os.environ[env_name] = direct
        return api_key_ref, env_name
    api_key_ref = _clean_string(config.get("apiKeyRef"))
    if api_key_ref:
        env_name = _api_key_ref_env_name(api_key_ref)
        return (api_key_ref, env_name) if _clean_string(os.environ.get(env_name)) else (api_key_ref, None)
    provider = (_clean_string(config.get("provider")) or "").lower().replace("-", "").replace("_", "")
    for env_name in _provider_api_key_env_refs(provider):
        if _clean_string(os.environ.get(env_name)):
            return env_name, env_name
    return None, None


def _api_key_ref_env_name(api_key_ref: str) -> str:
    if api_key_ref == "mimic://model-config/api-key":
        return "MIMIC_MODEL_CONFIG_API_KEY"
    if api_key_ref == "mimic://agent-model-config/api-key":
        return "MIMIC_AGENT_MODEL_CONFIG_API_KEY"
    suffix = "".join(
        character.upper() if character.isalnum() else "_" for character in api_key_ref
    ).strip("_")
    return f"MIMIC_API_KEY_REF_{suffix}" if suffix else "MIMIC_API_KEY"


def _provider_api_key_env_refs(provider: str) -> list[str]:
    if provider == "openai":
        return ["OPENAI_API_KEY"]
    if provider in {"gemini", "google", "googleai", "googlevertex"}:
        return ["GEMINI_API_KEY", "GOOGLE_API_KEY"]
    if provider in {"anthropic", "claude"}:
        return ["ANTHROPIC_API_KEY"]
    return []


def _clean_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text or None
