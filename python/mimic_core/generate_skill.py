from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .context import ContextBuildError, build_skill_generation_context, input_summary
from .schemas import SkillGenerationReport
from .request import build_skill_creator_agent_request
from .runner import (
    AgentConfigError,
    AgentRuntimeConfig,
    AgentRuntimeError,
    DeepAgentSkillCreatorRunner,
    DeterministicLocalRunner,
    ExternalAgentRuntimeRunner,
)
from .validate import validate_skill_package


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate a Mimic skill package preview.")
    parser.add_argument("--session-dir", "--context-dir", dest="session_dir", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--report-path", required=True)
    parser.add_argument(
        "--runtime",
        choices=["agent", "deepagent", "deterministic-preview"],
        default="agent",
        help="Agent runtime to use; deterministic-preview is for tests and local UI fixtures only.",
    )
    parser.add_argument(
        "--runtime-config",
        help="Path to a managed JSON Agent runtime config with structured argv and timeout.",
    )
    args = parser.parse_args(argv)

    session_dir = Path(args.session_dir)
    output_dir = Path(args.output_dir)
    report_path = Path(args.report_path)
    runner = None
    context = None
    request = None

    try:
        context = build_skill_generation_context(session_dir)
        request = build_skill_creator_agent_request(context)
        runtime_config = _load_runtime_config(args.runtime, args.runtime_config)
        runner = _runner_for_config(runtime_config)
        summary = runner.run(context, request, output_dir)
        checks = validate_skill_package(Path(summary.root_path))
        failed_checks = [check for check in checks if check.status == "failed"]
        if failed_checks:
            report = SkillGenerationReport(
                status="failed",
                skill_package_dir=summary.root_path,
                files=summary.files,
                checks=checks,
                input_summary=input_summary(context),
                agent_request=_agent_request_report(request),
                runtime=runner.runtime_info,
                stdout_summary=runner.stdout_summary,
                stderr_summary=runner.stderr_summary,
                failure_stage="validation",
                error_message="generated skill package did not pass validation",
                suggestions=[check.message for check in failed_checks],
            )
            _write_report(report_path, report)
            print(report.error_message, file=sys.stderr)
            return 2

        report = SkillGenerationReport(
            status="succeeded",
            skill_package_dir=summary.root_path,
            files=summary.files,
            checks=checks,
            input_summary=input_summary(context),
            agent_request=_agent_request_report(request),
            runtime=runner.runtime_info,
            stdout_summary=runner.stdout_summary,
            stderr_summary=runner.stderr_summary,
            suggestions=_success_suggestions(runtime_config),
        )
        _write_report(report_path, report)
        print(json.dumps({"status": report.status, "skillPackageDir": summary.root_path}))
        return 0
    except ContextBuildError as exc:
        _write_failed_report(
            report_path,
            failure_stage="context",
            error_message=str(exc),
            suggestions=[
                "Ensure task-model.json and capability-plan.json exist in the session directory.",
                "Regenerate the reviewed task model and capability plan before skill generation.",
            ],
        )
        print(str(exc), file=sys.stderr)
        return 1
    except OSError as exc:
        _write_failed_report(
            report_path,
            failure_stage="write",
            error_message=str(exc),
            suggestions=["Check that the session output directory is writable."],
            input_summary=input_summary(context) if context else None,
            agent_request=_agent_request_report(request) if request else None,
        )
        print(str(exc), file=sys.stderr)
        return 1
    except AgentConfigError as exc:
        _write_failed_report(
            report_path,
            failure_stage="agent-config",
            error_message=str(exc),
            suggestions=[
                "Configure DeepAgent runtime JSON with mode=deepagent, skillRoots/skills containing skill-creator/SKILL.md, and requiredSkill=skill-creator.",
                "Use the Anthropic skill-creator skill reference before retrying generation.",
            ],
            runtime=runner.runtime_info if runner else _failed_runtime_report(args.runtime, args.runtime_config),
            stdout_summary=runner.stdout_summary if runner else None,
            stderr_summary=runner.stderr_summary if runner else None,
            input_summary=input_summary(context) if context else None,
            agent_request=_agent_request_report(request) if request else None,
        )
        print(str(exc), file=sys.stderr)
        return 1
    except AgentRuntimeError as exc:
        _write_failed_report(
            report_path,
            failure_stage="agent",
            error_message=str(exc),
            suggestions=[
                "Configure the managed Agent runtime JSON with mode=deepagent and a reachable openjiuwen DeepAgent runtime, or a structured external command argv.",
                "Use --runtime deterministic-preview only for local tests and UI previews.",
            ],
            runtime=runner.runtime_info if runner else _failed_runtime_report(args.runtime, args.runtime_config),
            stdout_summary=runner.stdout_summary if runner else None,
            stderr_summary=runner.stderr_summary if runner else None,
            input_summary=input_summary(context) if context else None,
            agent_request=_agent_request_report(request) if request else None,
        )
        print(str(exc), file=sys.stderr)
        return 1
    except (json.JSONDecodeError, ValueError) as exc:
        _write_failed_report(
            report_path,
            failure_stage="agent",
            error_message=f"Invalid Agent runtime config: {exc}",
            suggestions=[
                "Use a JSON object with mode, command argv, and timeoutSeconds.",
                "Command must be a structured argv array with an absolute executable path.",
            ],
            runtime=_failed_runtime_report(args.runtime, args.runtime_config),
            input_summary=input_summary(context) if context else None,
            agent_request=_agent_request_report(request) if request else None,
        )
        print(str(exc), file=sys.stderr)
        return 1


def _load_runtime_config(runtime: str, runtime_config_path: str | None) -> AgentRuntimeConfig:
    if runtime == "deterministic-preview":
        return AgentRuntimeConfig(mode="deterministic-preview")
    if not runtime_config_path:
        raise AgentConfigError(
            "Agent runtime config is required in production mode; deterministic-preview is only a local preview fallback."
        )
    config = AgentRuntimeConfig.from_file(runtime_config_path)
    if config.mode != runtime:
        raise AgentConfigError(f"Agent runtime config mode {config.mode} does not match --runtime {runtime}.")
    if config.mode not in {"agent", "deepagent"}:
        raise AgentRuntimeError("Production generation requires an Agent runtime config.")
    return config


def _runner_for_config(runtime_config: AgentRuntimeConfig):
    if runtime_config.mode == "deterministic-preview":
        return DeterministicLocalRunner()
    if runtime_config.mode == "deepagent":
        return DeepAgentSkillCreatorRunner(runtime_config)
    return ExternalAgentRuntimeRunner(runtime_config)


def _success_suggestions(runtime_config: AgentRuntimeConfig) -> list[str]:
    if runtime_config.mode == "deterministic-preview":
        return [
            "本地预览/非真实 Agent runtime；请配置真实 Agent runtime 后再用于生产安装。",
            "Preview the generated package before validating or installing.",
        ]
    if runtime_config.mode == "deepagent":
        return ["Preview the DeepAgent-generated package before validating or installing."]
    return ["Preview the generated package before validating or installing."]


def _failed_runtime_report(runtime: str, runtime_config_path: str | None) -> dict[str, object]:
    if runtime == "deterministic-preview":
        return AgentRuntimeConfig(mode="deterministic-preview").report()
    if runtime_config_path:
        try:
            return AgentRuntimeConfig.from_file(runtime_config_path).report()
        except Exception:
            pass
    return {
        "mode": runtime if runtime in {"agent", "deepagent"} else "agent",
        "label": "openjiuwen DeepAgent runtime" if runtime == "deepagent" else "真实 Agent runtime",
        "configured": False,
        "requiredSkill": "skill-creator",
    }


def _agent_request_report(request) -> dict[str, object]:
    return {
        "agent": request.agent,
        "requiredSkill": request.required_skill,
        "skillReferenceUrl": request.skill_reference_url,
        "runtimeNote": request.runtime_note,
        "summary": request.summary,
        "prompt": request.prompt,
    }


def _write_failed_report(
    path: Path,
    *,
    failure_stage: str,
    error_message: str,
    suggestions: list[str],
    runtime: dict[str, object] | None = None,
    stdout_summary: str | None = None,
    stderr_summary: str | None = None,
    input_summary: list[str] | None = None,
    agent_request: dict[str, object] | None = None,
) -> None:
    _write_report(
        path,
        SkillGenerationReport(
            status="failed",
            failure_stage=failure_stage,  # type: ignore[arg-type]
            error_message=error_message,
            suggestions=suggestions,
            runtime=runtime,
            stdout_summary=stdout_summary,
            stderr_summary=stderr_summary,
            input_summary=input_summary or [],
            agent_request=agent_request,
        ),
    )


def _write_report(path: Path, report: SkillGenerationReport) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        report.model_dump_json(by_alias=True, exclude_none=True, indent=2) + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    raise SystemExit(main())
