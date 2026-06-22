from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from os.path import basename
from typing import Any, Literal

from pydantic import Field, field_validator, model_validator

from .schemas import MimicModel
from .schemas import SkillCreatorAgentRequest, SkillFileSummary, SkillGenerationContext, SkillPackageSummary


class AgentRuntimeError(RuntimeError):
    pass


class AgentConfigError(AgentRuntimeError):
    pass


class AgentRuntimeConfig(MimicModel):
    mode: Literal["agent", "deepagent", "deterministic-preview"] = "agent"
    command: list[str] | None = None
    deepagent_model_config: dict[str, Any] = Field(default_factory=dict, alias="modelConfig")
    workspace: str | None = None
    skills: list[str] = Field(default_factory=list)
    skill_roots: list[str] = Field(default_factory=list)
    required_skill: str = Field(default="skill-creator")
    timeout_seconds: int = Field(default=300)

    @model_validator(mode="before")
    @classmethod
    def reject_shell_string_command(cls, value: Any) -> Any:
        if isinstance(value, dict) and isinstance(value.get("command"), str):
            raise ValueError("command must be a structured argv list, not a shell string")
        return value

    @field_validator("timeout_seconds", mode="before")
    @classmethod
    def clamp_timeout(cls, value: Any) -> int:
        try:
            seconds = int(value)
        except (TypeError, ValueError):
            seconds = 300
        return min(1800, max(5, seconds))

    @field_validator("command")
    @classmethod
    def validate_command(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        if not value:
            raise ValueError("command must not be empty")
        for item in value:
            if not isinstance(item, str) or not item.strip():
                raise ValueError("command argv entries must not be empty")
            if "\x00" in item or "\n" in item or "\r" in item:
                raise ValueError("command argv entries must not contain control characters")
        executable = Path(value[0]).expanduser()
        if not executable.is_absolute():
            raise ValueError("executable must be an absolute path")
        return [str(executable), *value[1:]]

    @model_validator(mode="after")
    def validate_mode_command(self) -> "AgentRuntimeConfig":
        if self.mode == "agent" and not self.command:
            raise ValueError("agent mode requires a structured command argv")
        if self.mode == "deepagent" and self.required_skill != "skill-creator":
            raise ValueError("deepagent skill generation requires requiredSkill=skill-creator")
        return self

    @classmethod
    def from_file(cls, path: Path | str) -> "AgentRuntimeConfig":
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls.model_validate(data)

    def report(self) -> dict[str, Any]:
        if self.mode == "deterministic-preview":
            return {
                "mode": self.mode,
                "label": "本地预览/非真实 Agent runtime",
                "timeoutSeconds": self.timeout_seconds,
            }
        if self.mode == "deepagent":
            return {
                "mode": self.mode,
                "label": "openjiuwen DeepAgent runtime",
                "configured": True,
                "timeoutSeconds": self.timeout_seconds,
                "requiredSkill": self.required_skill,
                "requiredSkillReference": SKILL_CREATOR_REFERENCE_URL,
                "model": _safe_model_config(self.deepagent_model_config),
                "modelConfig": _redact_object(self.deepagent_model_config),
                "skillCreatorFound": _has_skill_creator_path(self),
                "skillRootCount": len(self.skill_roots),
                "skillRootsConfigured": len(self.skill_roots),
                "skillCount": len(self.skills),
                "workspace": basename(self.workspace) if self.workspace else None,
            }
        command = self.command or []
        return {
            "mode": self.mode,
            "label": "真实 Agent runtime",
            "executable": basename(command[0]) if command else None,
            "argv": _redact_argv(command[1:]),
            "timeoutSeconds": self.timeout_seconds,
            "requiredSkill": "skill-creator",
        }


class DeepAgentSkillCreatorRunner:
    """Runs openjiuwen DeepAgent with the Anthropic skill-creator skill."""

    def __init__(self, config: AgentRuntimeConfig):
        self.config = config
        self.runtime_info = config.report()
        self.stdout_summary = ""
        self.stderr_summary = ""

    def run(
        self,
        context: SkillGenerationContext,
        request: SkillCreatorAgentRequest,
        output_dir: Path | str,
    ) -> SkillPackageSummary:
        output_root = Path(output_dir).resolve()
        output_root.mkdir(parents=True, exist_ok=True)
        request_path = output_root / "agent-request.json"
        request_path.write_text(
            request.model_dump_json(by_alias=True, exclude_none=True, indent=2) + "\n",
            encoding="utf-8",
        )
        skill_creator_path = resolve_skill_creator_path(self.config)
        self.runtime_info = {**self.config.report(), "skillCreator": "skill-creator"}
        try:
            from openjiuwen.harness import create_deep_agent  # type: ignore[import-not-found]
        except Exception as exc:  # pragma: no cover - covered by integration failure reports
            raise AgentConfigError("openjiuwen.harness.create_deep_agent is unavailable") from exc

        workspace = _resolve_workspace(self.config, output_root)
        payload = build_deepagent_request(context, request, output_root, skill_creator_path)
        system_prompt = build_deepagent_skill_instructions(output_root)
        agent = create_deep_agent(
            name="skill-generation",
            instructions=system_prompt,
            system_prompt=system_prompt,
            skills=[
                {
                    "name": "skill-creator",
                    "path": str(skill_creator_path),
                    "required": True,
                    "referenceUrl": SKILL_CREATOR_REFERENCE_URL,
                }
            ],
            required_skill="skill-creator",
            requiredSkill="skill-creator",
            request=payload,
            model_config=_safe_model_config(self.config.deepagent_model_config),
            workspace=str(workspace),
            language="cn",
            rails={
                "allowedOutputRoot": str(output_root),
                "mustUseSkill": "skill-creator",
                "skillCreatorReference": SKILL_CREATOR_REFERENCE_URL,
            },
        )
        try:
            raw = _invoke_agent(agent, payload)
        except Exception as exc:
            raise AgentRuntimeError(f"DeepAgent skill generation failed: {_redact(str(exc))}") from exc
        if isinstance(raw, dict):
            self.stdout_summary = summarize_stdio(str(raw.get("stdout") or ""))
            self.stderr_summary = summarize_stdio(str(raw.get("stderr") or ""))
        else:
            self.stdout_summary = summarize_stdio(_result_to_text(raw))

        package_dir = _deepagent_package_dir(raw, output_root, context)
        return _summarize_package(
            package_dir=package_dir,
            context=context,
            generated_by={
                "agent": "openjiuwen-deepagent",
                "orchestrator": "python",
                "usedSkill": request.required_skill,
                "requiredSkillReference": SKILL_CREATOR_REFERENCE_URL,
                "runtimeMode": "deepagent",
                "generatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )


class ExternalAgentRuntimeRunner:
    """Runs the configured Agent runtime that is expected to use skill-creator."""

    def __init__(self, config: AgentRuntimeConfig):
        self.config = config
        self.runtime_info = config.report()
        self.stdout_summary = ""
        self.stderr_summary = ""

    def run(
        self,
        context: SkillGenerationContext,
        request: SkillCreatorAgentRequest,
        output_dir: Path | str,
    ) -> SkillPackageSummary:
        if not self.config.command:
            raise AgentRuntimeError(
                "Agent runtime config is missing a structured command argv; cannot invoke Anthropic skill-creator"
            )

        output_root = Path(output_dir)
        output_root.mkdir(parents=True, exist_ok=True)
        request_path = output_root / "agent-request.json"
        request_path.write_text(
            request.model_dump_json(by_alias=True, exclude_none=True, indent=2) + "\n",
            encoding="utf-8",
        )
        try:
            process = subprocess.run(
                [
                    *self.config.command,
                    "--request-path",
                    str(request_path),
                    "--output-dir",
                    str(output_root),
                ],
                check=False,
                capture_output=True,
                text=True,
                timeout=self.config.timeout_seconds,
            )
        except subprocess.TimeoutExpired as exc:
            self.stdout_summary = summarize_stdio(_timeout_output_to_text(exc.stdout))
            self.stderr_summary = summarize_stdio(_timeout_output_to_text(exc.stderr))
            raise AgentRuntimeError(
                f"Agent runtime timed out after {self.config.timeout_seconds} seconds"
            ) from exc
        self.stdout_summary = summarize_stdio(process.stdout)
        self.stderr_summary = summarize_stdio(process.stderr)
        if process.returncode != 0:
            detail = self.stderr_summary or self.stdout_summary or f"exit code {process.returncode}"
            raise AgentRuntimeError(f"Agent runtime failed: {detail}")

        package_dir = _find_generated_package_dir(output_root, context)
        return _summarize_package(
            package_dir=package_dir,
            context=context,
            generated_by={
                "agent": "external-agent-runtime",
                "orchestrator": "python",
                "usedSkill": request.required_skill,
                "generatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )


class DeterministicLocalRunner:
    """Test-only preview runner. Production uses ExternalAgentRuntimeRunner."""

    def __init__(self):
        self.runtime_info = AgentRuntimeConfig(mode="deterministic-preview").report()
        self.stdout_summary = ""
        self.stderr_summary = ""

    def run(
        self,
        context: SkillGenerationContext,
        request: SkillCreatorAgentRequest,
        output_dir: Path | str,
    ) -> SkillPackageSummary:
        output_root = Path(output_dir)
        output_root.mkdir(parents=True, exist_ok=True)
        skill_name = normalize_skill_name(str(context.task_model.get("goal") or "mimic-generated-skill"))
        package_dir = output_root / skill_name
        if package_dir.exists():
            shutil.rmtree(package_dir)

        references_dir = package_dir / "references"
        scripts_dir = package_dir / "scripts"
        assets_dir = package_dir / "assets"
        tests_dir = package_dir / "tests"
        for directory in [references_dir, scripts_dir, assets_dir, tests_dir]:
            directory.mkdir(parents=True, exist_ok=True)

        _write_text(package_dir / "SKILL.md", _skill_md(context, skill_name))
        _write_json(references_dir / "task-model.json", context.task_model)
        _write_json(references_dir / "capability-plan.json", context.capability_plan)
        _write_json(references_dir / "authorization-summary.json", context.authorization_summary)
        _write_json(references_dir / "verification-strategy.json", context.verification_strategy)
        if context.agent_model_config:
            _write_json(references_dir / "agent-model-config.json", context.agent_model_config)
        _write_json(
            references_dir / "agent-request-summary.json",
            {
                "agent": request.agent,
                "requiredSkill": request.required_skill,
                "runtimeNote": request.runtime_note,
                "summary": request.summary,
                "promptPreview": request.prompt[:2000],
            },
        )
        _write_text(scripts_dir / "run.py", _script_py())
        _write_json(tests_dir / "fixture.json", {"taskGoal": context.task_model.get("goal", "")})
        _write_text(assets_dir / ".gitkeep", "")

        files = [
            SkillFileSummary(
                path=path.relative_to(package_dir).as_posix(),
                bytes=path.stat().st_size,
                content_preview=_preview(path),
            )
            for path in sorted(package_dir.rglob("*"))
            if path.is_file()
        ]
        return SkillPackageSummary(
            id=f"skill-{skill_name}",
            name=skill_name,
            root_path=str(package_dir),
            files=files,
            generated_by={
                "agent": "deterministic-local-runner",
                "orchestrator": "python",
                "usedSkill": "skill-creator",
                "requestedAgent": "Anthropic skill-creator",
                "runtimeMode": "deterministic-preview",
                "runtimeLabel": "本地预览/非真实 Agent runtime",
                "generatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )


def normalize_skill_name(title: str) -> str:
    words = re.findall(r"[a-z0-9]+", title.lower())
    if not words:
        words = ["mimic", "generated", "skill"]
    name = "-".join(words)
    name = name[:63].strip("-")
    return name or "mimic-generated-skill"


def summarize_stdio(value: str, limit: int = 4000) -> str:
    normalized = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    redacted = _redact(normalized)
    if len(redacted) <= limit:
        return redacted
    return redacted[:limit] + "...[truncated]"


def _redact(value: str) -> str:
    patterns = [
        r"sk-[A-Za-z0-9_-]{8,}",
        r"ghp_[A-Za-z0-9_]{8,}",
        r"(?i)(api[_-]?key\s*=\s*)[^\s]+",
        r"(?i)(password\s*=\s*)[^\s]+",
        r"(?i)(token\s+)[A-Za-z0-9._-]{8,}",
        r"(?i)(bearer\s+)[A-Za-z0-9._-]{8,}",
    ]
    redacted = value
    for pattern in patterns:
        if "(" in pattern and not pattern.startswith("sk-") and not pattern.startswith("ghp_"):
            redacted = re.sub(pattern, lambda match: match.group(1) + "[REDACTED]", redacted)
        else:
            redacted = re.sub(pattern, "[REDACTED]", redacted)
    return redacted


SKILL_CREATOR_REFERENCE_URL = "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md"


def resolve_skill_creator_path(config: AgentRuntimeConfig) -> Path:
    candidates: list[Path] = []
    for item in [*config.skills, *config.skill_roots]:
        path = Path(item).expanduser()
        candidates.extend(_skill_creator_candidates(path))
    for candidate in candidates:
        if candidate.is_dir() and (candidate / "SKILL.md").is_file() and candidate.name == "skill-creator":
            return (candidate / "SKILL.md").resolve()
    raise AgentConfigError(
        "skill-creator skill is required for DeepAgent skill generation; configure skills or skillRoots with skill-creator/SKILL.md"
    )


def build_deepagent_skill_instructions(output_root: Path) -> str:
    return "\n".join(
        [
            "You are Mimic's skill-generation Agent.",
            "You must use the Anthropic skill-creator skill before writing the package.",
            f"Skill creator reference: {SKILL_CREATOR_REFERENCE_URL}",
            f"Write the complete skill package under this output root only: {output_root}",
            "The generated package must contain SKILL.md, references/task-model.json, references/capability-plan.json, and scripts/ when deterministic helpers are useful.",
            "Do not create README, INSTALLATION_GUIDE.md, QUICK_REFERENCE.md, CHANGELOG.md, or other auxiliary docs.",
            "Return concise structured status; Mimic will inspect files on disk for the authoritative result.",
        ]
    )


def build_deepagent_request(
    context: SkillGenerationContext,
    request: SkillCreatorAgentRequest,
    output_root: Path,
    skill_creator_path: Path,
) -> dict[str, Any]:
    return {
        "task": "generate_mimic_skill_package",
        "requiredSkill": request.required_skill,
        "requiredSkillReference": SKILL_CREATOR_REFERENCE_URL,
        "skillCreatorSkillPath": str(skill_creator_path),
        "outputDir": str(output_root),
        "expectedPackageName": normalize_skill_name(str(context.task_model.get("goal") or "mimic-generated-skill")),
        "prompt": request.prompt,
        "summary": request.summary,
        "context": context.model_dump(by_alias=True, exclude_none=True),
        "constraints": [
            "Invoke/use skill-creator before writing files.",
            "Keep generated files inside outputDir.",
            "Do not include secrets, API keys, passwords, or raw sensitive data.",
            "Write references/task-model.json and references/capability-plan.json.",
            "Write SKILL.md with required name and description frontmatter.",
        ],
    }


def _invoke_agent(agent: Any, payload: dict[str, Any]) -> Any:
    if hasattr(agent, "run"):
        return agent.run(payload)
    if hasattr(agent, "invoke"):
        return agent.invoke(payload)
    if callable(agent):
        return agent(payload)
    raise AgentRuntimeError("DeepAgent must be callable or expose run(request) or invoke(request)")


def _skill_creator_candidates(path: Path) -> list[Path]:
    if path.name == "SKILL.md":
        path = path.parent
    return [path, path / "skill-creator"]


def _resolve_workspace(config: AgentRuntimeConfig, output_root: Path) -> Path:
    workspace = Path(config.workspace).expanduser() if config.workspace else output_root / ".deepagent-workspace"
    if not workspace.is_absolute():
        workspace = output_root / workspace
    workspace = workspace.resolve()
    try:
        workspace.relative_to(output_root)
    except ValueError as exc:
        raise AgentConfigError("DeepAgent workspace must be inside the managed output directory") from exc
    workspace.mkdir(parents=True, exist_ok=True)
    return workspace


def _safe_model_config(config: dict[str, Any]) -> dict[str, Any]:
    safe: dict[str, Any] = {}
    for key in ("provider", "model", "endpoint", "apiBase", "apiKeyRef", "temperature", "maxTokens", "maxOutputTokens"):
        if key in config and config[key] not in (None, ""):
            safe[key] = config[key]
    return safe


def _has_skill_creator_path(config: AgentRuntimeConfig) -> bool:
    try:
        resolve_skill_creator_path(config)
    except AgentConfigError:
        return False
    return True


def _redact_object(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): _redact_object(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_redact_object(item) for item in value]
    if isinstance(value, str):
        return _redact(value)
    return value


def _result_to_text(raw: Any) -> str:
    if raw is None:
        return ""
    if isinstance(raw, str):
        return raw
    try:
        return json.dumps(raw, ensure_ascii=False)
    except TypeError:
        return repr(raw)


def _find_generated_package_dir(output_root: Path, context: SkillGenerationContext) -> Path:
    skill_name = normalize_skill_name(str(context.task_model.get("goal") or "mimic-generated-skill"))
    expected = output_root / skill_name
    if (expected / "SKILL.md").is_file():
        return expected
    packages = [
        path
        for path in sorted(output_root.iterdir())
        if path.is_dir() and path.name != ".deepagent-workspace" and (path / "SKILL.md").is_file()
    ]
    if len(packages) == 1:
        return packages[0]
    return expected


def _deepagent_package_dir(raw: Any, output_root: Path, context: SkillGenerationContext) -> Path:
    if isinstance(raw, dict):
        for key in ("skillPackageDir", "skill_package_dir", "rootPath", "root_path"):
            value = raw.get(key)
            if isinstance(value, str) and value:
                path = Path(value)
                return path if path.is_absolute() else output_root / path
    return _find_generated_package_dir(output_root, context)


def _summarize_package(
    *,
    package_dir: Path,
    context: SkillGenerationContext,
    generated_by: dict[str, str],
) -> SkillPackageSummary:
    skill_name = package_dir.name or normalize_skill_name(str(context.task_model.get("goal") or "mimic-generated-skill"))
    files = [
        SkillFileSummary(
            path=path.relative_to(package_dir).as_posix(),
            bytes=path.stat().st_size,
            content_preview=_preview(path),
        )
        for path in sorted(package_dir.rglob("*"))
        if path.is_file()
    ]
    return SkillPackageSummary(
        id=f"skill-{skill_name}",
        name=skill_name,
        root_path=str(package_dir),
        files=files,
        generated_by=generated_by,
    )


def _redact_argv(argv: list[str]) -> list[str]:
    redacted: list[str] = []
    redact_next = False
    secret_flags = {"--api-key", "--apikey", "--token", "--password", "--secret"}
    for item in argv:
        if redact_next:
            redacted.append("[REDACTED]")
            redact_next = False
            continue
        lowered = item.lower()
        if lowered in secret_flags:
            redacted.append(item)
            redact_next = True
            continue
        if any(lowered.startswith(f"{flag}=") for flag in secret_flags):
            flag, _, _value = item.partition("=")
            redacted.append(f"{flag}=[REDACTED]")
            continue
        redacted.append(_redact(item))
    return redacted


def _timeout_output_to_text(value: str | bytes | None) -> str:
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return value


def _skill_md(context: SkillGenerationContext, skill_name: str) -> str:
    goal = str(context.task_model.get("goal") or "a reviewed Mimic task")
    selected = str(context.capability_plan.get("selectedCandidateId") or "the selected capability")
    key_actions = context.evidence_summary.key_actions[:5]
    action_lines = "\n".join(f"{index}. {action}" for index, action in enumerate(key_actions, 1))
    if not action_lines:
        action_lines = "1. Read references/task-model.json and references/capability-plan.json."

    description = json.dumps(
        f"Use when repeating the Mimic-reviewed workflow for {goal}.",
        ensure_ascii=False,
    )

    return f"""---
name: {skill_name}
description: {description}
---

# {skill_name}

Use this skill for tasks matching the reviewed Mimic workflow: {goal}.

## Workflow

{action_lines}
{len(key_actions) + 1}. Check references/capability-plan.json for the selected capability path: {selected}.
{len(key_actions) + 2}. Run deterministic helper scripts from scripts/ only when they match the current environment.

## References

- Read references/task-model.json for the task model, inputs, outputs, risks, and evidence summary.
- Read references/capability-plan.json for reusable capability choices and verification notes.
- Read references/authorization-summary.json before using private resources or credentials.
- Read references/verification-strategy.json before claiming the workflow works.
"""


def _script_py() -> str:
    return """#!/usr/bin/env python3
import json
import sys


def main() -> int:
    payload = json.load(sys.stdin) if not sys.stdin.isatty() else {}
    print(json.dumps({"status": "ok", "received": sorted(payload.keys())}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
"""


def _write_json(path: Path, value: object) -> None:
    _write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def _write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _preview(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")[:4000]
    except UnicodeDecodeError:
        return ""
