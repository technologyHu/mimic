from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Sequence

from mimic_core.schemas import CapabilityAcquisitionPlan, CapabilityAcquisitionReport


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Preview a confirmed Mimic capability acquisition plan.")
    parser.add_argument("--session-dir", required=True)
    parser.add_argument("--plan-path", required=True)
    parser.add_argument("--report-path", required=True)
    args = parser.parse_args(argv)

    session_dir = Path(args.session_dir)
    report_path = Path(args.report_path)
    try:
        plan = CapabilityAcquisitionPlan.model_validate(
            json.loads(Path(args.plan_path).read_text(encoding="utf-8"))
        )
        report = preview_acquisition_plan(session_dir, plan)
        _write_json(report_path, report.model_dump(by_alias=True))
        return 0 if report.status == "preview" else 1
    except Exception as exc:
        report = CapabilityAcquisitionReport(
            status="failed",
            candidate_id="unknown",
            stderr=str(exc),
            failure_reason=str(exc),
            rollback=[],
        )
        _write_json(report_path, report.model_dump(by_alias=True))
        return 1


def preview_acquisition_plan(
    session_dir: Path,
    plan: CapabilityAcquisitionPlan,
) -> CapabilityAcquisitionReport:
    if plan.kind not in {"install", "generate"}:
        raise ValueError("acquire-capability only accepts install or generate plans")
    if not plan.requires_user_confirmation:
        raise ValueError("capability acquisition requires user confirmation")
    if plan.command is not None:
        program = plan.command.program
        if any(token in program for token in [";", "&", "|", "/", "\\"]) or any(char.isspace() for char in program):
            raise ValueError("command program must be a structured allowlist name")
    for location in plan.write_locations:
        _ensure_managed_location(session_dir, Path(location))
    generated_paths = plan.write_locations if plan.kind == "generate" else []
    installed_paths = plan.write_locations if plan.kind == "install" else []
    return CapabilityAcquisitionReport(
        status="preview",
        candidate_id=plan.candidate_id,
        stdout="acquisition plan validated; Rust allowlist execution is required for real install or write",
        stderr="",
        installed_paths=installed_paths,
        generated_paths=generated_paths,
        rollback=plan.rollback,
    )


def _ensure_managed_location(session_dir: Path, location: Path) -> None:
    base = session_dir.resolve()
    target = location if location.is_absolute() else session_dir / location
    resolved_parent = target.parent.resolve() if target.parent.exists() else target.parent
    if not str(resolved_parent).startswith(str(base)):
        raise ValueError(f"write location escapes managed session directory: {location}")


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    raise SystemExit(main())
