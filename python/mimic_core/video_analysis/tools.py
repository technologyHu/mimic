from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any, Iterable

from pydantic import BaseModel

from mimic_core.schemas import (
    ContextEvent,
    KeyframeArtifact,
    OcrItem,
    OcrReport,
    TraceEvent,
    TraceEvidence,
    VideoAnalysisInput,
)


VIDEO_TOOL_REGISTRY = {
    "extract_keyframes": "Extract stable video keyframe artifacts.",
    "run_ocr": "Run OCR over keyframes with permission-aware degradation.",
    "read_context_events": "Read authorized context events from the session.",
    "understand_video": "Prepare authorized video/keyframe observations for the Agent.",
    "build_trace": "Fuse goal, video, OCR, and context into trace events.",
}
ALLOWED_CONTEXT_SOURCES = {
    "browser-url",
    "file",
    "file-event",
    "clipboard",
    "terminal",
    "accessibility",
    "window-title",
    "screen",
}


class VideoToolError(RuntimeError):
    pass


def resolve_session_path(session_dir: Path | str, target: Path | str) -> Path:
    session = Path(session_dir).resolve()
    candidate = Path(target)
    if not candidate.is_absolute():
        candidate = session / candidate
    resolved = candidate.resolve()
    if resolved != session and session not in resolved.parents:
        raise VideoToolError(f"path outside managed session is not allowed: {target}")
    return resolved


def dump_json(path: Path, value: BaseModel | list[BaseModel] | dict[str, Any] | list[Any]) -> None:
    if path.exists() and path.is_symlink():
        raise VideoToolError(f"refuse to write through symlink: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(value, BaseModel):
        payload = value.model_dump(mode="json", by_alias=True, exclude_none=True)
    elif isinstance(value, list):
        payload = [
            item.model_dump(mode="json", by_alias=True, exclude_none=True)
            if isinstance(item, BaseModel)
            else item
            for item in value
        ]
    else:
        payload = value
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def extract_keyframes(
    session_dir: Path | str, config: VideoAnalysisInput | dict[str, Any]
) -> tuple[list[KeyframeArtifact], list[str]]:
    session = Path(session_dir).resolve()
    input_model = _as_input(config)
    video_path = resolve_session_path(session, input_model.video_path)
    if not video_path.exists():
        raise VideoToolError(f"video path does not exist: {video_path}")

    keyframes_dir = resolve_session_path(session, "keyframes")
    keyframes_dir.mkdir(parents=True, exist_ok=True)
    degradations: list[str] = []

    ffmpeg_path = shutil.which("ffmpeg")
    if ffmpeg_path is None:
        degradations.append("ffmpeg unavailable; skipped keyframe extraction")
    else:
        output_pattern = keyframes_dir / "frame-%06d.png"
        command = [
            ffmpeg_path,
            "-hide_banner",
            "-loglevel",
            "error",
            "-t",
            str(max(input_model.max_video_seconds, 1)),
            "-i",
            str(video_path),
            "-vf",
            f"fps={max(input_model.frame_sample_rate, 0.001)}",
            "-y",
            str(output_pattern),
        ]
        try:
            result = subprocess.run(command, check=False, capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.TimeoutExpired) as exc:
            degradations.append(f"ffmpeg extraction failed: {exc}")
        else:
            if result.returncode != 0:
                stderr = result.stderr.strip()
                degradations.append(
                    "ffmpeg extraction failed"
                    + (f": {stderr[:240]}" if stderr else "")
                )

    frames = []
    for path in sorted(keyframes_dir.glob("frame-*.png")):
        if path.is_file():
            resolved = resolve_session_path(session, path)
            if keyframes_dir.resolve() not in resolved.parents:
                raise VideoToolError(f"keyframe path outside keyframes directory is not allowed: {path}")
            frames.append(resolved)
    if not frames:
        degradations.append(f"no keyframes extracted from {video_path.name}")

    fps = max(input_model.frame_sample_rate, 0.001)
    keyframes = [
        KeyframeArtifact(
            id=f"kf-{index + 1:06}",
            timestamp_ms=round(index / fps * 1000),
            path=str(frame),
            summary=f"关键帧 {index + 1} @ {format_timestamp(round(index / fps * 1000))}",
        )
        for index, frame in enumerate(frames)
    ]
    dump_json(
        resolve_session_path(session, "keyframes/manifest.json"),
        [keyframe.model_dump(by_alias=True) for keyframe in keyframes],
    )
    return keyframes, degradations


def get_video_analysis_tools() -> dict[str, Any]:
    return {
        "extract_keyframes": extract_keyframes,
        "run_ocr": run_ocr,
        "read_context_events": read_context_events,
        "understand_video": understand_video,
        "build_trace": build_trace,
    }


def run_ocr(
    session_dir: Path | str,
    keyframes: list[KeyframeArtifact],
    config: VideoAnalysisInput | dict[str, Any],
) -> tuple[OcrReport, list[str]]:
    session = Path(session_dir).resolve()
    input_model = _as_input(config)
    degradations: list[str] = []

    if input_model.ocr_items:
        report = OcrReport(
            status="succeeded",
            adapter="fake-config",
            items=input_model.ocr_items,
        )
    elif not input_model.allow_context_upload:
        reason = "context upload disabled; OCR text hidden from Agent"
        degradations.append(reason)
        report = OcrReport(status="degraded", adapter="none", reason=reason, degradations=degradations)
    elif shutil.which("tesseract") is None:
        reason = "tesseract unavailable; OCR skipped"
        degradations.append(reason)
        report = OcrReport(status="degraded", adapter="none", reason=reason, degradations=degradations)
    elif not keyframes:
        reason = "no keyframes available for OCR"
        degradations.append(reason)
        report = OcrReport(status="degraded", adapter="tesseract", reason=reason, degradations=degradations)
    else:
        reason = "tesseract adapter not wired in Python core preview"
        degradations.append(reason)
        report = OcrReport(status="degraded", adapter="tesseract", reason=reason, degradations=degradations)

    dump_json(resolve_session_path(session, "ocr-report.json"), report)
    return report, degradations


def understand_video(
    _session_dir: Path | str,
    config: VideoAnalysisInput | dict[str, Any],
    keyframes: list[KeyframeArtifact],
) -> dict[str, Any]:
    input_model = _as_input(config)
    if not input_model.allow_video_upload:
        return {
            "status": "degraded",
            "summary": "video upload disabled; Agent may only use local trace summaries",
            "keyframeCount": 0,
        }
    return {
        "status": "succeeded" if keyframes else "degraded",
        "summary": f"{len(keyframes)} keyframes available for video understanding",
        "keyframeCount": len(keyframes),
        "keyframeIds": [keyframe.id for keyframe in keyframes],
    }


def read_context_events(
    session_dir: Path | str, config: VideoAnalysisInput | dict[str, Any]
) -> tuple[list[ContextEvent], list[str]]:
    session = Path(session_dir).resolve()
    input_model = _as_input(config)
    if not input_model.allow_context_upload:
        return [], ["context upload disabled; context events hidden from Agent"]

    if input_model.context_events:
        return _filter_context_events(
            [ContextEvent.model_validate(event) for event in input_model.context_events]
        )

    events_path = resolve_session_path(session, "context-events.jsonl")
    if not events_path.exists():
        return [], []

    events: list[ContextEvent] = []
    for line in events_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            events.append(ContextEvent.model_validate(json.loads(line)))
    return _filter_context_events(events)


def build_trace(
    session_dir: Path | str,
    config: VideoAnalysisInput | dict[str, Any],
    keyframes: list[KeyframeArtifact],
    ocr_report: OcrReport,
    context_events: list[ContextEvent],
    degradations: Iterable[str] = (),
) -> list[TraceEvent]:
    session = Path(session_dir).resolve()
    input_model = _as_input(config)
    events: list[TraceEvent] = []

    if keyframes:
        for keyframe in keyframes:
            events.append(
                TraceEvent(
                    id="pending",
                    timestamp_ms=keyframe.timestamp_ms,
                    kind="video-frame",
                    summary=keyframe.summary,
                    evidence=[
                        TraceEvidence(source="video", frame_path=keyframe.path, summary=keyframe.summary)
                    ],
                )
            )
    else:
        events.append(
            TraceEvent(
                id="pending",
                timestamp_ms=0,
                kind="video-frame",
                summary="视频已进入 Python video-analysis Agent，但关键帧抽取降级。",
                evidence=[
                    TraceEvidence(
                        source="video",
                        frame_path=input_model.video_path,
                        summary="受管 session 视频",
                    )
                ],
            )
        )

    if input_model.goal_description.strip():
        events.append(
            TraceEvent(
                id="pending",
                timestamp_ms=1,
                kind="user-note",
                summary=f"用户目标描述：{input_model.goal_description.strip()}",
                evidence=[TraceEvidence(source="user", summary="目标描述文本")],
            )
        )

    for context in context_events:
        summary = context.summary
        evidence_summary = context.summary
        if context.sensitivity != "normal":
            summary = f"{context.source} 事件已脱敏：{context.sensitivity}"
            evidence_summary = "敏感上下文摘要已裁剪"
        events.append(
            TraceEvent(
                id="pending",
                timestamp_ms=context.timestamp_ms,
                kind=infer_trace_kind(context.source, summary),
                summary=summary,
                evidence=[
                    TraceEvidence(
                        source=context.source,
                        event_id=context.id,
                        summary=evidence_summary,
                    )
                ],
                sensitivity=context.sensitivity,
            )
        )

    if ocr_report.status == "degraded":
        events.append(
            TraceEvent(
                id="pending",
                timestamp_ms=max([event.timestamp_ms for event in events], default=0) + 1,
                kind="ocr",
                summary=f"OCR 降级：{ocr_report.reason or '未配置可用 OCR adapter'}",
                evidence=[TraceEvidence(source="video", summary="OCR report")],
            )
        )
    else:
        for item in ocr_report.items:
            events.append(
                TraceEvent(
                    id="pending",
                    timestamp_ms=item.timestamp_ms,
                    kind="ocr",
                    summary=f"OCR：{_redact_ocr_text(item.text)}",
                    evidence=[
                        TraceEvidence(
                            source="ocr",
                            event_id=item.id,
                            frame_path=item.frame_path,
                            summary=item.evidence_summary or "OCR text",
                        )
                    ],
                )
            )

    for degradation in degradations:
        if "context upload disabled" in degradation:
            continue
        events.append(
            TraceEvent(
                id="pending",
                timestamp_ms=max([event.timestamp_ms for event in events], default=0) + 1,
                kind="context",
                summary=f"分析降级：{degradation}",
                evidence=[TraceEvidence(source="video", summary=degradation)],
            )
        )

    events.sort(key=lambda event: event.timestamp_ms)
    for index, event in enumerate(events, start=1):
        event.id = f"trace-{index}"
    dump_json(resolve_session_path(session, "trace.json"), events)
    return events


def infer_trace_kind(source: str, summary: str) -> str:
    lower = summary.lower()
    if source == "terminal" or "命令" in summary or "command" in lower:
        return "command"
    if source == "browser-url" or "url" in lower or "网址" in summary:
        return "url"
    if source in {"file", "file-event"} or "文件" in summary:
        return "file"
    if source == "clipboard" or "剪贴板" in summary:
        return "clipboard"
    if source in {"accessibility", "screen"} or "输入" in summary or "点击" in summary:
        return "input"
    if source == "window-title" or "窗口" in summary:
        return "window"
    return "context"


def format_timestamp(timestamp_ms: int) -> str:
    seconds = max(0, timestamp_ms // 1000)
    return f"{seconds // 60:02}:{seconds % 60:02}"


def _as_input(config: VideoAnalysisInput | dict[str, Any]) -> VideoAnalysisInput:
    if isinstance(config, VideoAnalysisInput):
        return config
    return VideoAnalysisInput.model_validate(config)


def _filter_context_events(events: list[ContextEvent]) -> tuple[list[ContextEvent], list[str]]:
    allowed: list[ContextEvent] = []
    skipped = 0
    for event in events:
        if event.source in ALLOWED_CONTEXT_SOURCES:
            allowed.append(event)
        else:
            skipped += 1
    degradations = []
    if skipped:
        degradations.append(f"skipped {skipped} unsupported context events")
    return allowed, degradations


def _redact_ocr_text(text: str) -> str:
    redacted = text
    for marker in ["token=", "password=", "api_key=", "apiKey="]:
        while marker in redacted:
            before, after = redacted.split(marker, 1)
            tail = after.split(maxsplit=1)
            rest = "" if len(tail) == 1 else f" {tail[1]}"
            redacted = f"{before}{marker}[REDACTED]{rest}"
    return redacted
