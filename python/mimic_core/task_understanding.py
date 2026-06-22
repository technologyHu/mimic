from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from mimic_core.schemas import TaskModel, TraceEvent, VideoAnalysisInput
from mimic_core.video_analysis.tools import VIDEO_TOOL_REGISTRY, get_video_analysis_tools


VIDEO_ANALYSIS_TOOL_NAMES = [
    "extract_keyframes",
    "run_ocr",
    "read_context_events",
    "understand_video",
    "build_trace",
]


class TaskUnderstandingError(RuntimeError):
    pass


def create_video_analysis_agent(input_model: VideoAnalysisInput):
    model_config = _model_config_summary(input_model)
    try:
        from openjiuwen.harness import create_deep_agent  # type: ignore[import-not-found]
    except ImportError as exc:
        raise TaskUnderstandingError("openjiuwen.harness.create_deep_agent is unavailable") from exc

    instructions = build_video_analysis_instructions(input_model)
    return create_deep_agent(
        name="video-analysis",
        tools=get_video_analysis_tools(),
        instructions=instructions,
        model_config=model_config,
        evidence_summary={
            "traceEventCount": 0,
            "allowVideoUpload": input_model.allow_video_upload,
            "allowContextUpload": input_model.allow_context_upload,
        },
    )


def build_video_analysis_request(
    input_model: VideoAnalysisInput,
    trace: list[TraceEvent] | None = None,
    session_dir: str | Path | None = None,
    report_path: str | Path | None = None,
) -> dict[str, Any]:
    trace_events = trace or []
    session_dir_text = str(Path(session_dir).resolve()) if session_dir is not None else None
    request = {
        "sessionDir": session_dir_text,
        "goalDescription": input_model.goal_description,
        "videoSourceKind": input_model.video_source_kind,
        "allowVideoUpload": input_model.allow_video_upload,
        "allowContextUpload": input_model.allow_context_upload,
        "videoPath": input_model.video_path,
        "config": _video_analysis_request_config(input_model),
        "tools": VIDEO_ANALYSIS_TOOL_NAMES,
        "toolRegistry": VIDEO_TOOL_REGISTRY,
        "toolInputs": {
            "extract_keyframes": {"sessionDir": session_dir_text, "config": "config"},
            "run_ocr": {"sessionDir": session_dir_text, "keyframes": "extract_keyframes.keyframes", "config": "config"},
            "read_context_events": {"sessionDir": session_dir_text, "config": "config"},
            "understand_video": {"sessionDir": session_dir_text, "config": "config", "keyframes": "extract_keyframes.keyframes"},
            "build_trace": {
                "sessionDir": session_dir_text,
                "config": "config",
                "keyframes": "extract_keyframes.keyframes",
                "ocrReport": "run_ocr.ocrReport",
                "contextEvents": "read_context_events.contextEvents",
            },
        },
        "outputSchema": "TaskModel",
        "privacyRules": [
            "Do not copy secrets, API keys, passwords, or unauthorized context into the task model.",
            "Use evidenceRefs that point to trace event ids.",
            "Return strict JSON matching the TaskModel schema.",
        ],
    }
    if report_path is not None:
        request["reportPath"] = str(Path(report_path).resolve())
    if trace_events:
        request["traceEvents"] = [
            event.model_dump(mode="json", by_alias=True) for event in trace_events
        ]
    return request


def build_video_analysis_instructions(input_model: VideoAnalysisInput) -> str:
    goal = input_model.goal_description.strip() or "未命名任务"
    return "\n".join(
        [
            "You are Mimic's video-analysis Agent.",
            f"User goal: {goal}",
            "Call the provided tools only; do not read files directly.",
            "Identify the user's real workflow, key actions, ignored actions, risks, and automation surface.",
            "Return a JSON object matching the TaskModel schema.",
            "Do not include secrets or unauthorized context text.",
        ]
    )


def invoke_task_understanding_agent(
    deep_agent: Any,
    input_model: VideoAnalysisInput,
    trace: list[TraceEvent],
) -> TaskModel:
    request = build_video_analysis_request(input_model, trace)
    if hasattr(deep_agent, "invoke"):
        raw = deep_agent.invoke(request)
    elif callable(deep_agent):
        raw = deep_agent(request)
    else:
        raise TaskUnderstandingError("DeepAgent must be callable or expose invoke(request)")
    return parse_task_model_output(raw)


def invoke_video_analysis_agent(
    deep_agent: Any,
    input_model: VideoAnalysisInput,
    session_dir: Path | str,
    report_path: Path | str,
) -> dict[str, Any]:
    request = build_video_analysis_request(
        input_model,
        session_dir=session_dir,
        report_path=report_path,
    )
    if hasattr(deep_agent, "invoke"):
        raw = deep_agent.invoke(request)
    elif callable(deep_agent):
        raw = deep_agent(request)
    else:
        raise TaskUnderstandingError("DeepAgent must be callable or expose invoke(request)")
    return parse_video_analysis_agent_output(raw)


def parse_task_model_output(raw: Any) -> TaskModel:
    if isinstance(raw, TaskModel):
        return raw
    if isinstance(raw, str):
        raw = _extract_json(raw)
    if isinstance(raw, dict) and "taskModel" in raw:
        raw = raw["taskModel"]
    if not isinstance(raw, dict):
        raise TaskUnderstandingError("DeepAgent returned unsupported task model output")
    try:
        return TaskModel.model_validate(raw)
    except ValidationError as exc:
        raise TaskUnderstandingError(f"invalid-agent-output: {exc}") from exc


def parse_video_analysis_agent_output(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        raw = _extract_json(raw)
    if not isinstance(raw, dict):
        raise TaskUnderstandingError("DeepAgent returned unsupported video-analysis output")
    if "taskModel" not in raw:
        raise TaskUnderstandingError("DeepAgent video-analysis output missing taskModel")
    if "traceEvents" not in raw:
        raise TaskUnderstandingError("DeepAgent video-analysis output missing traceEvents")

    trace_raw = raw["traceEvents"]
    if not isinstance(trace_raw, list):
        raise TaskUnderstandingError("DeepAgent video-analysis traceEvents must be a list")
    try:
        trace_events = [TraceEvent.model_validate(event) for event in trace_raw]
    except ValidationError as exc:
        raise TaskUnderstandingError(f"invalid-agent-output: {exc}") from exc

    artifacts = raw.get("artifacts") or {}
    tools_invoked = raw.get("toolsInvoked") or raw.get("tools_invoked") or []
    degradations = raw.get("degradations") or []
    if not isinstance(artifacts, dict):
        raise TaskUnderstandingError("DeepAgent video-analysis artifacts must be an object")
    if not isinstance(tools_invoked, list) or not all(isinstance(item, str) for item in tools_invoked):
        raise TaskUnderstandingError("DeepAgent video-analysis toolsInvoked must be a list of strings")
    if not isinstance(degradations, list) or not all(isinstance(item, str) for item in degradations):
        raise TaskUnderstandingError("DeepAgent video-analysis degradations must be a list of strings")

    return {
        "task_model": parse_task_model_output(raw["taskModel"]),
        "trace": trace_events,
        "artifacts": artifacts,
        "tools_invoked": tools_invoked,
        "degradations": degradations,
    }


def _extract_json(value: str) -> Any:
    text = value.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.startswith("json"):
            text = text[4:].strip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end < start:
        raise TaskUnderstandingError("DeepAgent returned unsupported task model output")
    try:
        return json.loads(text[start : end + 1])
    except json.JSONDecodeError as exc:
        raise TaskUnderstandingError("invalid-agent-output: response is not valid JSON") from exc


def _video_analysis_request_config(input_model: VideoAnalysisInput) -> dict[str, Any]:
    config = input_model.model_dump(
        mode="json",
        by_alias=True,
        exclude={"llm_config"},
        exclude_none=True,
    )
    config.pop("modelConfig", None)
    if not input_model.allow_context_upload:
        config["contextEvents"] = []
    return config


def _model_config_summary(input_model: VideoAnalysisInput) -> dict[str, Any]:
    raw = input_model.llm_config or {}
    provider = _clean_string(raw.get("provider"))
    model = _clean_string(raw.get("model"))
    if not provider:
        raise TaskUnderstandingError("DeepAgent model provider is not configured")
    if not model:
        raise TaskUnderstandingError("DeepAgent model name is not configured")
    api_key_ref, api_key_env = _resolve_api_key_ref(raw, provider)

    config = {
        "provider": raw.get("provider"),
        "model": raw.get("model"),
        "apiBase": raw.get("endpoint") or raw.get("apiBase"),
        "apiKeyRef": api_key_ref,
        "apiKeyEnv": api_key_env,
        "temperature": raw.get("temperature"),
        "maxTokens": raw.get("maxTokens") or raw.get("maxOutputTokens"),
        "allowVideoUpload": input_model.allow_video_upload,
        "allowContextUpload": input_model.allow_context_upload,
    }
    return {key: value for key, value in config.items() if value is not None}


def _resolve_api_key_ref(raw: dict[str, Any], provider: str | None) -> tuple[str, str]:
    direct_api_key = _clean_string(raw.get("apiKey"))
    if direct_api_key:
        api_key_ref = _clean_string(raw.get("apiKeyRef")) or "mimic://model-config/api-key"
        env_ref = _api_key_ref_env_name(api_key_ref)
        os.environ[env_ref] = direct_api_key
        return api_key_ref, env_ref

    api_key_ref = _clean_string(raw.get("apiKeyRef"))
    if api_key_ref:
        env_ref = _api_key_ref_env_name(api_key_ref)
        resolved = _clean_string(os.environ.get(env_ref))
        if resolved:
            return api_key_ref, env_ref
        raise TaskUnderstandingError(
            f"DeepAgent API key environment variable {env_ref} for {api_key_ref} is not set"
        )

    fallback_refs = _provider_api_key_env_refs(provider)
    for fallback_ref in fallback_refs:
        resolved = _clean_string(os.environ.get(fallback_ref))
        if resolved:
            return fallback_ref, fallback_ref

    expected = ", ".join(fallback_refs) if fallback_refs else "apiKey or apiKeyRef"
    raise TaskUnderstandingError(f"DeepAgent API key is not configured; expected {expected}")


def _api_key_ref_env_name(api_key_ref: str) -> str:
    if api_key_ref == "mimic://model-config/api-key":
        return "MIMIC_MODEL_CONFIG_API_KEY"
    if api_key_ref == "mimic://agent-model-config/api-key":
        return "MIMIC_AGENT_MODEL_CONFIG_API_KEY"
    suffix = "".join(
        character.upper() if character.isalnum() else "_" for character in api_key_ref
    ).strip("_")
    return f"MIMIC_API_KEY_REF_{suffix}" if suffix else "MIMIC_API_KEY"


def _provider_api_key_env_refs(provider: str | None) -> list[str]:
    provider_key = (provider or "").lower().replace("-", "").replace("_", "")
    if provider_key in {"openai"}:
        return ["OPENAI_API_KEY"]
    if provider_key in {"gemini", "google", "googleai", "googlevertex"}:
        return ["GEMINI_API_KEY", "GOOGLE_API_KEY"]
    if provider_key in {"anthropic", "claude"}:
        return ["ANTHROPIC_API_KEY"]
    return []


def _clean_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text or None
