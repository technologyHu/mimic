from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import Field

from .common import MimicModel

CapabilityResourceKind = Literal[
    "cli",
    "sdk",
    "mcp",
    "skill",
    "tool",
    "remote_suggestion",
    "generated-skill",
    "generated-tool",
]
CapabilityCandidateKind = Literal["reuse", "install", "generate", "authorize", "reject"]
TrustLevel = Literal["high", "medium", "low"]
AuthorizationState = Literal["not_required", "required", "granted", "denied"]


class DiscoveredCapabilityResource(MimicModel):
    name: str
    kind: CapabilityResourceKind
    source: str
    version: str | None = "unknown"
    trust_level: TrustLevel = "medium"
    permission_needs: list[str] = Field(default_factory=list)
    risks: list[str] = Field(default_factory=list)
    authorization_state: AuthorizationState = "not_required"
    verification: str


class CapabilityDiscoveryReport(MimicModel):
    resources: list[DiscoveredCapabilityResource] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class CapabilitySource(MimicModel):
    kind: str
    url: str | None = None
    path: str | None = None
    description: str | None = None


class RequiredCapability(MimicModel):
    id: str
    type: CapabilityResourceKind
    name: str
    purpose: str
    source: CapabilitySource
    status: Literal["reuse", "install", "generate", "authorize", "reject"]
    permission_needs: list[str] = Field(default_factory=list)
    verification: list[str] = Field(default_factory=list)


class CapabilityCandidate(MimicModel):
    id: str
    kind: CapabilityCandidateKind
    type: CapabilityResourceKind | None = None
    title: str
    source: str
    trust_level: TrustLevel = "medium"
    version: str = "unknown"
    permission_needs: list[str] = Field(default_factory=list)
    risks: list[str] = Field(default_factory=list)
    authorization_state: AuthorizationState = "not_required"
    verification: str
    reason: str
    selected: bool = False
    acquisition_plan_ref: str | None = None
    skill_creator_input: dict[str, Any] | None = None


class CapabilityPlan(MimicModel):
    id: str
    task_model_id: str
    task_goal: str
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    required_capabilities: list[RequiredCapability] = Field(default_factory=list)
    candidates: list[CapabilityCandidate] = Field(default_factory=list)
    selected_candidate_id: str | None = None
    summary: str
    acquisition_plan_refs: list[str] = Field(default_factory=list)


class CapabilityCommand(MimicModel):
    program: str
    args: list[str] = Field(default_factory=list)


class CapabilityAdapterDraft(MimicModel):
    relative_path: str
    content: str


class CapabilityAcquisitionPlan(MimicModel):
    candidate_id: str
    kind: CapabilityCandidateKind
    source: str
    version: str = "unknown"
    checksum_description: str = "not verified yet; user confirmation required"
    command: CapabilityCommand | None = None
    write_locations: list[str] = Field(default_factory=list)
    uninstall: str = "Remove the managed capability directory."
    rollback: list[str] = Field(default_factory=list)
    requires_user_confirmation: bool = True
    adapter: CapabilityAdapterDraft | None = None


class CapabilityAcquisitionReport(MimicModel):
    status: Literal["succeeded", "failed", "preview"]
    candidate_id: str
    stdout: str = ""
    stderr: str = ""
    exit_code: int | None = None
    installed_paths: list[str] = Field(default_factory=list)
    generated_paths: list[str] = Field(default_factory=list)
    failure_reason: str | None = None
    rollback: list[str] = Field(default_factory=list)
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


def parse_capability_discovery_report(raw: dict[str, Any]) -> CapabilityDiscoveryReport:
    """Validate the Tauri discovery payload without executing or installing anything."""

    return CapabilityDiscoveryReport.model_validate(raw)
