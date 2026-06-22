from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import Field

from .common import MimicModel


class ContextEvent(MimicModel):
    id: str
    timestamp_ms: int = Field(ge=0)
    source: str
    summary: str
    payload: dict[str, Any] = Field(default_factory=dict)
    sensitivity: Literal["normal", "sensitive", "secret"] = "normal"


class VideoAnalysisInput(MimicModel):
    session_id: str
    video_path: str
    video_source_kind: Literal["recording", "upload"] = "recording"
    runtime_mode: Literal["agent", "deepagent", "deterministic-preview"] = "agent"
    goal_description: str = ""
    frame_sample_rate: float = Field(default=0.2, gt=0)
    max_video_seconds: int = Field(default=300, ge=1)
    allow_video_upload: bool = True
    allow_context_upload: bool = True
    context_events: list[ContextEvent] = Field(default_factory=list)
    ocr_items: list["OcrItem"] = Field(default_factory=list)
    llm_config: dict[str, Any] = Field(default_factory=dict, alias="modelConfig")
    agent_timeout_seconds: float | None = Field(default=None, gt=0, le=3600)


class KeyframeArtifact(MimicModel):
    id: str
    timestamp_ms: int = Field(ge=0)
    path: str
    summary: str


class OcrItem(MimicModel):
    id: str
    timestamp_ms: int = Field(ge=0)
    frame_id: str | None = None
    frame_path: str | None = None
    text: str
    confidence: float | None = None
    evidence_summary: str | None = None


class OcrReport(MimicModel):
    status: Literal["succeeded", "degraded"]
    adapter: str = "tesseract"
    items: list[OcrItem] = Field(default_factory=list)
    reason: str | None = None
    degradations: list[str] = Field(default_factory=list)


class TraceEvidence(MimicModel):
    source: str
    event_id: str | None = None
    frame_path: str | None = None
    summary: str


class TraceEvent(MimicModel):
    id: str
    timestamp_ms: int = Field(ge=0)
    kind: str
    summary: str
    evidence: list[TraceEvidence] = Field(default_factory=list)
    sensitivity: Literal["normal", "sensitive", "secret"] = "normal"


class WorkflowStep(MimicModel):
    step_id: str
    title: str
    intent: str
    evidence_refs: list[str] = Field(default_factory=list)
    candidate_automation_surface: str = "unknown"
    requires_user_confirmation: bool = False


class TaskModel(MimicModel):
    id: str
    goal: str
    inputs: list[str] = Field(default_factory=list)
    outputs: list[str] = Field(default_factory=list)
    preconditions: list[str] = Field(default_factory=list)
    key_actions: list[str] = Field(default_factory=list)
    workflow: list[WorkflowStep] = Field(default_factory=list)
    ignored_actions: list[str] = Field(default_factory=list)
    risks: list[str] = Field(default_factory=list)
    evidence: list[str] = Field(default_factory=list)
    confidence: float = Field(default=0.5, ge=0, le=1)


class VideoAnalysisReport(MimicModel):
    status: Literal["succeeded", "failed"]
    failure_stage: Literal["input", "tools", "agent", "write"] | None = None
    error_message: str | None = None
    artifacts: dict[str, str] = Field(default_factory=dict)
    degradations: list[str] = Field(default_factory=list)
    suggestions: list[str] = Field(default_factory=list)
    agent_mode: Literal["deterministic-preview", "deepagent"] = "deterministic-preview"
    tools_invoked: list[str] = Field(default_factory=list)
    stdout_summary: str | None = None
    stderr_summary: str | None = None
    task_model: TaskModel | None = None
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
