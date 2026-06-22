from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import Field

from .common import MimicModel


class EvidenceSummary(MimicModel):
    key_actions: list[str] = Field(default_factory=list)
    keyframes: list[str] = Field(default_factory=list)
    ocr_snippets: list[str] = Field(default_factory=list)
    context_event_summaries: list[str] = Field(default_factory=list)


class SensitivityPolicy(MimicModel):
    include_raw_sensitive_data: bool = False
    redacted_fields: list[str] = Field(default_factory=list)


class SkillGenerationContext(MimicModel):
    task_model: dict[str, Any]
    capability_plan: dict[str, Any]
    authorization_summary: dict[str, Any]
    verification_strategy: dict[str, Any]
    evidence_summary: EvidenceSummary
    sensitivity_policy: SensitivityPolicy
    agent_model_config: dict[str, Any] = Field(default_factory=dict)


class SkillCreatorAgentRequest(MimicModel):
    agent: str = "anthropic"
    required_skill: str = "skill-creator"
    skill_reference_url: str = "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md"
    prompt: str
    context: SkillGenerationContext
    runtime_note: str
    summary: list[str] = Field(default_factory=list)


class SkillFileSummary(MimicModel):
    path: str
    bytes: int | None = None
    content_preview: str | None = None


class SkillPackageSummary(MimicModel):
    id: str
    name: str
    root_path: str
    files: list[SkillFileSummary]
    generated_by: dict[str, str]
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class ValidationCheck(MimicModel):
    name: str
    status: Literal["passed", "failed"]
    message: str


class SkillGenerationReport(MimicModel):
    status: Literal["succeeded", "failed"]
    skill_package_dir: str | None = None
    files: list[SkillFileSummary] = Field(default_factory=list)
    checks: list[ValidationCheck] = Field(default_factory=list)
    input_summary: list[str] = Field(default_factory=list)
    agent_request: dict[str, Any] | None = None
    runtime: dict[str, Any] | None = None
    stdout_summary: str | None = None
    stderr_summary: str | None = None
    failure_stage: Literal["context", "agent-config", "agent", "validation", "write"] | None = None
    error_message: str | None = None
    suggestions: list[str] = Field(default_factory=list)
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
