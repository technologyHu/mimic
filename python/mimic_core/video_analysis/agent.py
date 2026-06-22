from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Callable, Sequence

from pydantic import BaseModel

from mimic_core.schemas import (
    TaskModel,
    TraceEvent,
    VideoAnalysisInput,
    VideoAnalysisReport,
    WorkflowStep,
)
from mimic_core.task_understanding import (
    TaskUnderstandingError,
    create_video_analysis_agent,
    invoke_video_analysis_agent,
)
from mimic_core.timeouts import MimicTimeoutError, coerce_timeout_seconds, run_with_timeout
from mimic_core.video_analysis.tools import (
    VideoToolError,
    build_trace,
    dump_json,
    extract_keyframes,
    read_context_events,
    resolve_session_path,
    run_ocr,
    understand_video,
)


DEFAULT_GOAL = "未命名任务"
VIDEO_ANALYSIS_TOOLS = ["extract_keyframes", "run_ocr", "read_context_events", "understand_video", "build_trace"]


def _dump_json(path: Path, value: BaseModel | dict[str, Any] | list[Any]) -> None:
    dump_json(path, value)


def _load_config(config_or_path: VideoAnalysisInput | dict[str, Any] | str | Path) -> VideoAnalysisInput:
    if isinstance(config_or_path, VideoAnalysisInput):
        return config_or_path
    if isinstance(config_or_path, dict):
        return VideoAnalysisInput.model_validate(_normalize_config(config_or_path))
    config_path = Path(config_or_path)
    return VideoAnalysisInput.model_validate(_normalize_config(json.loads(config_path.read_text(encoding="utf-8"))))


def _normalize_config(raw: dict[str, Any]) -> dict[str, Any]:
    config = dict(raw)
    model_config = config.get("modelConfig")
    if isinstance(model_config, dict):
        for source_key, target_key in [
            ("frameSampleRate", "frameSampleRate"),
            ("maxVideoSeconds", "maxVideoSeconds"),
            ("allowVideoUpload", "allowVideoUpload"),
            ("allowContextUpload", "allowContextUpload"),
        ]:
            if source_key in model_config and target_key not in config:
                config[target_key] = model_config[source_key]
        nested_context = model_config.get("contextEvents")
        if "contextEvents" not in config and isinstance(nested_context, list):
            config["contextEvents"] = nested_context
        if "agentTimeoutSeconds" in model_config and "agentTimeoutSeconds" not in config:
            config["agentTimeoutSeconds"] = model_config["agentTimeoutSeconds"]
        runtime_config = model_config.get("runtimeConfig")
        if (
            isinstance(runtime_config, dict)
            and "agentTimeoutSeconds" in runtime_config
            and "agentTimeoutSeconds" not in config
        ):
            config["agentTimeoutSeconds"] = runtime_config["agentTimeoutSeconds"]
        config["modelConfig"] = model_config
    return config


def _workflow_surface(kind: str, summary: str) -> str:
    lower = summary.lower()
    if kind == "url" or "浏览器" in summary or "url" in lower:
        return "browser"
    if kind == "command" or "命令" in summary:
        return "cli"
    if kind == "file":
        return "filesystem"
    if kind == "clipboard":
        return "clipboard"
    return "desktop-context"


def _build_task_model(input_model: VideoAnalysisInput, trace_events: list[TraceEvent], degradations: list[str]) -> TaskModel:
    actionable = [
        event
        for event in trace_events
        if event.kind not in {"user-note", "ocr", "context"} and not _is_mimic_boundary(event.summary)
    ]
    if not actionable:
        actionable = [event for event in trace_events if event.kind == "user-note"]

    workflow = [
        WorkflowStep(
            step_id=f"workflow-{index}",
            title=event.summary[:80] or f"Workflow step {index}",
            intent=event.summary,
            evidence_refs=[event.id],
            candidate_automation_surface=_workflow_surface(event.kind, event.summary),
            requires_user_confirmation=_requires_confirmation(event.summary),
        )
        for index, event in enumerate(actionable, start=1)
    ]

    risks: list[str] = []
    ignored_actions = ["开始录制", "停止录制", "返回 Mimic 查看结果"]
    if not input_model.allow_context_upload:
        risks.append("上下文上传未授权，任务模型仅基于视频和本地可审查摘要。")
    if not input_model.allow_video_upload:
        risks.append("视频上传未授权，视频理解工具只使用本地摘要。")
    risks.extend(f"分析降级：{item}" for item in degradations)

    confidence = 0.72
    goal = input_model.goal_description.strip() or DEFAULT_GOAL
    if goal == DEFAULT_GOAL:
        confidence = min(confidence, 0.5)
    if degradations:
        confidence = min(confidence, 0.62)

    return TaskModel(
        id=f"task-{input_model.session_id}",
        goal=goal,
        inputs=["录制或上传的视频", "用户目标描述"],
        outputs=["可复用工作流", "可生成技能的任务模型"],
        preconditions=["用户授权视频分析", "视频文件位于受管 session 目录内"],
        key_actions=[step.title for step in workflow] or ["根据视频时间线复核关键操作"],
        ignored_actions=ignored_actions,
        workflow=workflow,
        risks=risks,
        evidence=[event.id for event in trace_events],
        confidence=confidence,
    )


def analyze_video(
    session_dir: Path | str,
    config: VideoAnalysisInput | dict[str, Any] | str | Path,
    report_path: Path | str | None = None,
    deep_agent: Any | None = None,
    event_sink: Callable[[dict[str, Any]], None] | None = None,
) -> VideoAnalysisReport:
    session = Path(session_dir).resolve()
    output_report_path = session / "video-analysis-report.json"
    tools_invoked: list[str] = []
    degradations: list[str] = []
    agent_artifacts: dict[str, str] = {}
    agent_mode = "deepagent" if deep_agent is not None else "deterministic-preview"

    try:
        input_model = _load_config(config)
        resolve_session_path(session, input_model.video_path)
        output_report_path = (
            resolve_session_path(session, report_path)
            if report_path is not None
            else resolve_session_path(session, "video-analysis-report.json")
        )
        _emit_event(
            event_sink,
            "agent.started",
            "开始分析",
            f"视频分析 Agent 已接收任务：{input_model.goal_description.strip() or DEFAULT_GOAL}。",
            {
                "sessionId": input_model.session_id,
                "videoSourceKind": input_model.video_source_kind,
                "allowVideoUpload": input_model.allow_video_upload,
                "allowContextUpload": input_model.allow_context_upload,
            },
        )
        if deep_agent is None:
            if _uses_deterministic_preview(input_model):
                agent_mode = "deterministic-preview"
            else:
                agent_mode = "deepagent"
                deep_agent = create_video_analysis_agent(input_model)

        if deep_agent is None:
            trace, task_model, fallback_tools, fallback_degradations = _run_deterministic_pipeline(
                session,
                input_model,
                list(dict.fromkeys(degradations)),
            )
            tools_invoked.extend(fallback_tools)
            degradations.extend(fallback_degradations)
        else:
            _emit_event(
                event_sink,
                "agent.invoking",
                "调用 DeepAgent",
                "正在让 DeepAgent 调用受控工具并生成时间线与任务模型。",
                {"timeoutSeconds": _agent_timeout_seconds(input_model)},
            )
            trace, task_model, agent_tools, agent_degradations, agent_artifacts = _run_agent_first_analysis(
                deep_agent,
                session,
                input_model,
                output_report_path,
            )
            tools_invoked.extend(agent_tools)
            degradations.extend(agent_degradations)
            _emit_event(
                event_sink,
                "task.draft",
                "任务模型草稿",
                _task_draft_message(task_model),
                {
                    "goal": task_model.goal,
                    "keyActionCount": len(task_model.key_actions),
                    "workflowStepCount": len(task_model.workflow),
                    "confidence": task_model.confidence,
                },
            )

        trace_path = resolve_session_path(session, agent_artifacts.get("tracePath", "trace.json"))
        _dump_json(trace_path, trace)
        task_model_path = resolve_session_path(session, "task-model.json")
        _dump_json(task_model_path, task_model)
        tools_invoked.append("write_task_model")

        artifacts = {
            "keyframesDir": str(resolve_session_path(session, "keyframes")),
            "ocrReport": str(resolve_session_path(session, "ocr-report.json")),
            "trace": str(trace_path),
            "tracePath": str(trace_path),
            "taskModel": str(task_model_path),
            "taskModelPath": str(task_model_path),
            "videoAnalysisReport": str(output_report_path),
        }
        artifacts.update(agent_artifacts)
        artifacts["taskModel"] = str(task_model_path)
        artifacts["taskModelPath"] = str(task_model_path)
        artifacts["videoAnalysisReport"] = str(output_report_path)
        report = VideoAnalysisReport(
            status="succeeded",
            degradations=list(dict.fromkeys(degradations)),
            artifacts=artifacts,
            stdout_summary=f"Generated {len(trace)} trace events and {len(task_model.workflow)} workflow steps.",
            suggestions=_success_suggestions(degradations),
            agent_mode=agent_mode,
            tools_invoked=tools_invoked,
            task_model=task_model,
        )
        _dump_json(output_report_path, report)
        _emit_event(
            event_sink,
            "agent.finished",
            "分析完成",
            f"已生成任务模型和 {len(trace)} 条时间线事件，请检查后确认。",
            {
                "reportPath": str(output_report_path),
                "traceEventCount": len(trace),
                "taskModelPath": str(task_model_path),
            },
        )
        return report
    except Exception as exc:
        _emit_event(
            event_sink,
            "agent.failed",
            "分析失败",
            str(exc),
            {"failureStage": _failure_stage(exc)},
        )
        report = VideoAnalysisReport(
            status="failed",
            failure_stage=_failure_stage(exc),
            error_message=str(exc),
            degradations=list(dict.fromkeys(degradations)),
            suggestions=["确认视频文件位于受管 session 目录内，并确认 session 目录可写。"],
            agent_mode=agent_mode,
            tools_invoked=tools_invoked,
        )
        _dump_json(output_report_path, report)
        return report


def _emit_event(
    event_sink: Callable[[dict[str, Any]], None] | None,
    event_type: str,
    label: str,
    message: str,
    detail: dict[str, Any] | None = None,
) -> None:
    if event_sink is None:
        return
    event_sink(
        {
            "type": event_type,
            "label": label,
            "message": message,
            "detail": detail or {},
        }
    )


def _task_draft_message(task_model: TaskModel) -> str:
    return (
        f"识别到 {len(task_model.key_actions)} 个关键动作，"
        f"当前置信度 {task_model.confidence:.2f}。"
    )


def _uses_deterministic_preview(input_model: VideoAnalysisInput) -> bool:
    return input_model.runtime_mode == "deterministic-preview"


def _success_suggestions(degradations: list[str]) -> list[str]:
    if not degradations:
        return ["Review the task model and workflow before capability planning."]
    return [
        "分析已完成但存在降级；可安装 ffmpeg/tesseract 或开启上下文授权后重试。",
        "Review the task model and workflow before capability planning.",
    ]


def _is_mimic_boundary(summary: str) -> bool:
    return any(word in summary for word in ["开始录制", "停止录制", "结束录制", "生成技能包"])


def _requires_confirmation(summary: str) -> bool:
    lower = summary.lower()
    return any(word in lower or word in summary for word in ["删除", "安装", "凭据", "api key", "token", "密码"])


def _failure_stage(exc: Exception) -> str:
    if isinstance(exc, VideoToolError):
        return "tools"
    if isinstance(exc, (TaskUnderstandingError, MimicTimeoutError)):
        return "agent"
    return "input"


def _run_deterministic_pipeline(
    session: Path,
    input_model: VideoAnalysisInput,
    degradations: list[str],
) -> tuple[list[TraceEvent], TaskModel, list[str], list[str]]:
    tools_invoked: list[str] = []
    pipeline_degradations: list[str] = []

    keyframes, keyframe_degradations = extract_keyframes(session, input_model)
    tools_invoked.append("extract_keyframes")
    pipeline_degradations.extend(keyframe_degradations)

    video_observation = understand_video(session, input_model, keyframes)
    tools_invoked.append("understand_video")
    if video_observation.get("status") == "degraded":
        pipeline_degradations.append(str(video_observation.get("summary")))

    ocr_report, ocr_degradations = run_ocr(session, keyframes, input_model)
    tools_invoked.append("run_ocr")
    pipeline_degradations.extend(ocr_degradations)

    context_events, context_degradations = read_context_events(session, input_model)
    tools_invoked.append("read_context_events")
    pipeline_degradations.extend(context_degradations)

    trace = build_trace(
        session,
        input_model,
        keyframes,
        ocr_report,
        context_events,
        [*degradations, *pipeline_degradations],
    )
    tools_invoked.append("build_trace")
    all_degradations = list(dict.fromkeys([*degradations, *pipeline_degradations]))
    return trace, _build_task_model(input_model, trace, all_degradations), tools_invoked, pipeline_degradations


def _run_agent_first_analysis(
    deep_agent: Any,
    session: Path,
    input_model: VideoAnalysisInput,
    report_path: Path,
) -> tuple[list[TraceEvent], TaskModel, list[str], list[str], dict[str, str]]:
    timeout_seconds = _agent_timeout_seconds(input_model)
    result = run_with_timeout(
        lambda: invoke_video_analysis_agent(deep_agent, input_model, session, report_path),
        timeout_seconds=timeout_seconds,
        label="video-analysis-agent",
    )
    artifacts = _validated_agent_artifacts(session, result["artifacts"])
    return (
        result["trace"],
        result["task_model"],
        result["tools_invoked"],
        result["degradations"],
        artifacts,
    )


def _agent_timeout_seconds(input_model: VideoAnalysisInput) -> float | None:
    config_timeout = input_model.agent_timeout_seconds
    model_config = input_model.llm_config or {}
    runtime_config = model_config.get("runtimeConfig")
    runtime_timeout = (
        runtime_config.get("agentTimeoutSeconds") or runtime_config.get("timeoutSeconds")
        if isinstance(runtime_config, dict)
        else None
    )
    model_timeout = model_config.get("agentTimeoutSeconds") or model_config.get("timeoutSeconds") or runtime_timeout
    return coerce_timeout_seconds(config_timeout, default=coerce_timeout_seconds(model_timeout))


def _validated_agent_artifacts(session: Path, artifacts: dict[str, Any]) -> dict[str, str]:
    safe_artifacts: dict[str, str] = {}
    for key, value in artifacts.items():
        if isinstance(value, str):
            safe_artifacts[key] = str(resolve_session_path(session, value))
    return safe_artifacts


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Mimic video-analysis Agent.")
    parser.add_argument("--session-dir", required=True)
    parser.add_argument("--config-path", required=True)
    parser.add_argument("--report-path", required=True)
    args = parser.parse_args(argv)

    def emit_stdout_event(event: dict[str, Any]) -> None:
        print(json.dumps(event, ensure_ascii=False), flush=True)

    report = analyze_video(
        args.session_dir,
        args.config_path,
        args.report_path,
        event_sink=emit_stdout_event,
    )
    print(json.dumps({"status": report.status}, ensure_ascii=False))
    if report.status == "failed":
        print(report.error_message or "video analysis failed", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
