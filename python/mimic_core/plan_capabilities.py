from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

from mimic_core.capability_planner import build_capability_plan
from mimic_core.capability_planning import (
    CapabilityPlanningError,
    create_capability_planning_agent,
    invoke_capability_planning_agent,
)
from mimic_core.capability_planning.tools import (
    scan_local_cli_tools,
    scan_mcp_configs,
    scan_project_manifests,
    scan_skill_roots,
)
from mimic_core.schemas import (
    CapabilityAcquisitionPlan,
    CapabilityAdapterDraft,
    CapabilityCommand,
    CapabilityDiscoveryReport,
    CapabilityPlan,
    DiscoveredCapabilityResource,
    TaskModel,
)
from mimic_core.timeouts import MimicTimeoutError, coerce_timeout_seconds, run_with_timeout


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Plan Mimic capabilities from a reviewed task model."
    )
    parser.add_argument("--session-dir", required=True)
    parser.add_argument("--options-path")
    parser.add_argument("--report-path", required=True)
    args = parser.parse_args(argv)

    session_dir = Path(args.session_dir)
    report_path = Path(args.report_path)
    try:
        options = _read_options(Path(args.options_path) if args.options_path else None)
        task_model = _read_task_model(session_dir)
        trace = _read_optional_json(session_dir / "trace.json", default=[])
        resources, warnings = discover_capabilities(options)
        discovery = CapabilityDiscoveryReport(resources=resources, warnings=warnings)
        _write_json(session_dir / "capability-discovery.json", discovery.model_dump(by_alias=True))

        agent_mode = "deterministic-preview"
        degradations: list[str] = []
        degradation_details: list[dict[str, Any]] = []
        fallback_used = False
        fallback_reason: str | None = None
        agent_plan: CapabilityPlan | None = None
        if _agent_enabled(options):
            try:
                agent = create_capability_planning_agent(
                    options.get("modelConfig") or {},
                    tool_timeout_seconds=_tool_timeout_seconds(options),
                )
                request = _build_agent_request(task_model, trace, discovery, options)
                agent_plan = run_with_timeout(
                    lambda: invoke_capability_planning_agent(agent, request),
                    timeout_seconds=_agent_timeout_seconds(options),
                    label="capability-planning-agent",
                )
                agent_mode = "deepagent"
            except MimicTimeoutError as exc:
                fallback_used = True
                fallback_reason = f"capability-planning Agent timed out; used deterministic fallback: {exc}"
                degradations.append(str(exc))
                degradation_details.append(
                    {
                        "code": "agent_timeout",
                        "stage": "capability-planning",
                        "message": str(exc),
                        "fallback": "deterministic",
                    }
                )
            except CapabilityPlanningError as exc:
                fallback_used = True
                fallback_reason = f"capability-planning Agent failed; used deterministic fallback: {exc}"
                degradations.append(str(exc))
                degradation_details.append(
                    {
                        "code": "agent_failed",
                        "stage": "capability-planning",
                        "message": str(exc),
                        "fallback": "deterministic",
                    }
                )
            except Exception as exc:  # pragma: no cover - protects product fallback
                fallback_used = True
                fallback_reason = f"capability-planning Agent failed; used deterministic fallback: {exc}"
                degradations.append(f"capability-planning Agent failed: {exc}")
                degradation_details.append(
                    {
                        "code": "agent_failed",
                        "stage": "capability-planning",
                        "message": str(exc),
                        "fallback": "deterministic",
                    }
                )
        else:
            fallback_used = True
            fallback_reason = "capability-planning Agent disabled or unavailable; used deterministic fallback"
            degradations.append(fallback_reason)
            degradation_details.append(
                {
                    "code": "agent_disabled",
                    "stage": "capability-planning",
                    "message": fallback_reason,
                    "fallback": "deterministic",
                }
            )

        plan = build_capability_plan(
            task_model=task_model,
            resources=resources,
            options=options,
            agent_plan=agent_plan,
        )
        acquisition_refs = write_acquisition_plans(session_dir, plan)
        plan.acquisition_plan_refs = acquisition_refs
        _write_json(session_dir / "capability-plan.json", plan.model_dump(by_alias=True))

        report = _report(
            status="succeeded",
            artifacts={
                "capabilityDiscoveryPath": str(session_dir / "capability-discovery.json"),
                "capabilityPlanPath": str(session_dir / "capability-plan.json"),
                "capabilityAcquisitionPlanRefs": acquisition_refs,
            },
            agent_mode=agent_mode,
            degradations=degradations,
            fallback_used=fallback_used,
            fallback_reason=fallback_reason,
            degradation_details=degradation_details,
        )
        _write_json(report_path, report)
        print(plan.summary)
        return 0
    except Exception as exc:
        report = _report(
            status="failed",
            failure_stage="capability-planning",
            error_message=str(exc),
            artifacts={},
            suggestions=[
                "Confirm task-model.json exists in the managed session directory.",
                "Confirm capability options paths are inside allowed roots.",
            ],
        )
        _write_json(report_path, report)
        print(str(exc), file=sys.stderr)
        return 1


def discover_capabilities(options: dict[str, Any]) -> tuple[list[DiscoveredCapabilityResource], list[str]]:
    raw_resources: list[dict[str, Any]] = []
    warnings: list[str] = []
    tool_timeout = _tool_timeout_seconds(options)
    try:
        raw_resources.extend(
            _run_discovery_step(
                "scan_local_cli_tools",
                lambda: scan_local_cli_tools(
                    allowed_path_entries=options.get("allowedPathEntries")
                    or options.get("allowedRoots")
                    or [],
                    tool_names=options.get("toolNames"),
                ),
                tool_timeout,
                warnings,
            )
        )
        raw_resources.extend(
            _run_discovery_step(
                "scan_project_manifests",
                lambda: scan_project_manifests(options.get("projectDir")),
                tool_timeout,
                warnings,
            )
        )
        raw_resources.extend(
            _run_discovery_step(
                "scan_skill_roots",
                lambda: scan_skill_roots(options.get("skillRoots") or []),
                tool_timeout,
                warnings,
            )
        )
        raw_resources.extend(
            _run_discovery_step(
                "scan_mcp_configs",
                lambda: scan_mcp_configs(options.get("mcpConfigRoots") or []),
                tool_timeout,
                warnings,
            )
        )
        for suggestion in options.get("remoteSuggestions") or []:
            if isinstance(suggestion, dict):
                raw_resources.append(suggestion)
    except Exception as exc:
        warnings.append(f"capability discovery degraded: {exc}")

    resources: list[DiscoveredCapabilityResource] = []
    for raw in raw_resources:
        try:
            resources.append(DiscoveredCapabilityResource.model_validate(raw))
        except Exception as exc:
            warnings.append(f"ignored invalid capability resource: {exc}")
    return resources, warnings


def _run_discovery_step(
    name: str,
    callback: Any,
    timeout_seconds: float | None,
    warnings: list[str],
) -> list[dict[str, Any]]:
    try:
        return run_with_timeout(callback, timeout_seconds=timeout_seconds, label=name)
    except MimicTimeoutError as exc:
        warnings.append(str(exc))
    except Exception as exc:
        warnings.append(f"{name} degraded: {exc}")
    return []


def write_acquisition_plans(session_dir: Path, plan: CapabilityPlan) -> list[str]:
    refs: list[str] = []
    output_dir = session_dir / "capability-acquisition-plans"
    for candidate in plan.candidates:
        if candidate.kind not in {"install", "generate"}:
            continue
        acquisition = _acquisition_plan_for_candidate(session_dir, candidate.id, candidate.kind, candidate.source)
        path = output_dir / f"{candidate.id}.json"
        _write_json(path, acquisition.model_dump(by_alias=True))
        candidate.acquisition_plan_ref = str(path)
        refs.append(str(path))
    return refs


def _acquisition_plan_for_candidate(
    session_dir: Path,
    candidate_id: str,
    kind: str,
    source: str,
) -> CapabilityAcquisitionPlan:
    write_dir = session_dir / "capabilities" / candidate_id
    if kind == "generate":
        return CapabilityAcquisitionPlan(
            candidate_id=candidate_id,
            kind="generate",
            source=source,
            version="generated-draft-v1",
            checksum_description="generated content; review required before execution",
            write_locations=[str(write_dir)],
            uninstall="Delete the generated managed capability directory.",
            rollback=["Delete generated capability files.", "Regenerate capability plan."],
            adapter=CapabilityAdapterDraft(
                relative_path=f"tool-adapters/{candidate_id}.md",
                content="# Generated capability draft\n\nReview before use.\n",
            ),
        )
    return CapabilityAcquisitionPlan(
        candidate_id=candidate_id,
        kind="install",
        source=source,
        version="suggestion",
        checksum_description="verify source, version, and checksum before install",
        command=CapabilityCommand(program="uv", args=["tool", "install", candidate_id]),
        write_locations=[str(write_dir)],
        uninstall="Remove the managed capability directory and related package metadata.",
        rollback=["Delete installed files.", "Restore previous capability registry."],
    )


def _build_agent_request(
    task_model: TaskModel,
    trace: Any,
    discovery: CapabilityDiscoveryReport,
    options: dict[str, Any],
) -> dict[str, Any]:
    return {
        "taskModel": task_model.model_dump(by_alias=True),
        "traceEvents": trace if isinstance(trace, list) else [],
        "discovery": discovery.model_dump(by_alias=True),
        "options": _safe_options(options),
        "schema": {
            "required": ["requiredCapabilities", "candidates", "selectedCandidateId", "summary"],
            "candidateKinds": ["reuse", "install", "generate", "authorize", "reject"],
        },
    }


def _read_task_model(session_dir: Path) -> TaskModel:
    path = session_dir / "task-model.json"
    return TaskModel.model_validate(json.loads(path.read_text(encoding="utf-8")))


def _read_options(path: Path | None) -> dict[str, Any]:
    if path is None:
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def _read_optional_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def _agent_enabled(options: dict[str, Any]) -> bool:
    model = options.get("modelConfig") or {}
    if not isinstance(model, dict):
        model = {}
    return bool(options.get("useAgent") or model.get("provider") not in (None, "", "local"))


def _agent_timeout_seconds(options: dict[str, Any]) -> float | None:
    model = options.get("modelConfig") or {}
    if not isinstance(model, dict):
        model = {}
    runtime = options.get("runtimeConfig") or {}
    if not isinstance(runtime, dict):
        runtime = {}
    model_runtime = model.get("runtimeConfig") if isinstance(model, dict) else {}
    return coerce_timeout_seconds(
        options.get("agentTimeoutSeconds") or runtime.get("agentTimeoutSeconds"),
        default=coerce_timeout_seconds(
            model.get("agentTimeoutSeconds")
            or model.get("timeoutSeconds")
            or (model_runtime.get("agentTimeoutSeconds") if isinstance(model_runtime, dict) else None)
            or (model_runtime.get("timeoutSeconds") if isinstance(model_runtime, dict) else None)
        ),
    )


def _tool_timeout_seconds(options: dict[str, Any]) -> float | None:
    model = options.get("modelConfig") or {}
    if not isinstance(model, dict):
        model = {}
    runtime = options.get("runtimeConfig") or {}
    if not isinstance(runtime, dict):
        runtime = {}
    model_runtime = model.get("runtimeConfig") if isinstance(model, dict) else {}
    return coerce_timeout_seconds(
        options.get("toolTimeoutSeconds") or runtime.get("toolTimeoutSeconds"),
        default=coerce_timeout_seconds(
            model.get("toolTimeoutSeconds")
            or (model_runtime.get("toolTimeoutSeconds") if isinstance(model_runtime, dict) else None)
        ),
    )


def _safe_options(options: dict[str, Any]) -> dict[str, Any]:
    safe = dict(options)
    model = dict(safe.get("modelConfig") or {})
    if "apiKey" in model:
        model["apiKey"] = "[redacted]"
    safe["modelConfig"] = model
    return safe


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _report(
    *,
    status: str,
    artifacts: dict[str, Any],
    failure_stage: str | None = None,
    error_message: str | None = None,
    suggestions: list[str] | None = None,
    agent_mode: str = "deterministic-preview",
    degradations: list[str] | None = None,
    fallback_used: bool = False,
    fallback_reason: str | None = None,
    degradation_details: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "status": status,
        "failureStage": failure_stage,
        "errorMessage": error_message,
        "artifacts": artifacts,
        "agentMode": agent_mode,
        "degradations": degradations or [],
        "fallbackUsed": fallback_used,
        "fallbackReason": fallback_reason,
        "degradationDetails": degradation_details or [],
        "suggestions": suggestions or [],
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }


if __name__ == "__main__":
    raise SystemExit(main())
