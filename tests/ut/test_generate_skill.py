import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from mimic_core.context import build_skill_generation_context
from mimic_core.request import build_skill_creator_agent_request
from mimic_core.runner import (
    AgentRuntimeConfig,
    AgentRuntimeError,
    DeterministicLocalRunner,
    ExternalAgentRuntimeRunner,
)
from mimic_core.validate import validate_skill_package


def write_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def run_generate_skill(
    args: list[str],
    extra_python_path: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    python_path = str(Path(__file__).parents[2] / "python")
    python_paths = [python_path]
    if extra_python_path:
        python_paths.append(str(extra_python_path))
    if env.get("PYTHONPATH"):
        python_paths.append(env["PYTHONPATH"])
    env["PYTHONPATH"] = os.pathsep.join(python_paths)
    return subprocess.run(
        [sys.executable, "-m", "mimic_core.generate_skill", *args],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )


def run_generate_skill_package_cli(args: list[str]) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    python_path = str(Path(__file__).parents[2] / "python")
    env["PYTHONPATH"] = (
        python_path
        if not env.get("PYTHONPATH")
        else os.pathsep.join([python_path, env["PYTHONPATH"]])
    )
    return subprocess.run(
        [sys.executable, "-m", "mimic_core", "generate-skill", *args],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )


@pytest.fixture()
def session_dir(tmp_path: Path) -> Path:
    root = tmp_path / "session"
    root.mkdir()
    write_json(
        root / "task-model.json",
        {
            "id": "task-001",
            "goal": "Archive browser research into a weekly brief",
            "keyActions": ["Open browser history", "Collect useful links"],
            "evidence": ["frame contains private token SECRET_TOKEN"],
        },
    )
    write_json(
        root / "capability-plan.json",
        {
            "id": "plan-001",
            "selectedCandidateId": "candidate-001",
            "authorizationState": "not_required",
            "notes": "Bearer ghp_should_not_leak_token_value and api_key=abc123456",
            "candidates": [
                {
                    "id": "candidate-001",
                    "title": "Use local browser export CLI",
                    "kind": "generate",
                    "reason": "repeatable and local",
                }
            ],
        },
    )
    write_json(
        root / "authorization-summary.json",
        {
            "status": "granted",
            "apiKey": "sk-should-not-leak",
            "notes": "User allowed local files only.",
        },
    )
    write_json(
        root / "trace-summary.json",
        {
            "keyActions": ["Copy final URL list"],
            "keyframes": ["/tmp/keyframe-001.png"],
            "ocrSnippets": ["Visible title, password=SECRET_VALUE"],
            "contextEventSummaries": ["Browser URL captured"],
        },
    )
    return root


def test_context_uses_required_inputs_and_redacts_sensitive_values(session_dir: Path) -> None:
    context = build_skill_generation_context(session_dir)

    assert context.task_model["goal"] == "Archive browser research into a weekly brief"
    assert context.capability_plan["selectedCandidateId"] == "candidate-001"
    assert context.authorization_summary["status"] == "granted"
    assert context.verification_strategy["status"] == "not_provided"
    serialized = context.model_dump_json()
    assert "task-001" in serialized
    assert "authorizationState" in serialized
    assert "not_required" in serialized
    assert "sk-should-not-leak" not in serialized
    assert "ghp_should_not_leak_token_value" not in serialized
    assert "api_key=abc123456" not in serialized
    assert "SECRET_VALUE" not in serialized
    assert "[REDACTED]" in serialized
    assert "authorization-summary.json:apiKey" in context.sensitivity_policy.redacted_fields


def test_agent_request_hard_requires_anthropic_skill_creator(session_dir: Path) -> None:
    request = build_skill_creator_agent_request(build_skill_generation_context(session_dir))

    assert "使用 skill-creator 技能创建/更新技能" in request.prompt
    assert "Anthropic skill-creator" in request.prompt
    assert "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md" in request.prompt
    assert "SKILL.md frontmatter" in request.prompt
    assert "references/task-model.json" in request.prompt
    assert "references/capability-plan.json" in request.prompt
    assert "scripts/" in request.prompt
    assert "assets/" in request.prompt
    assert "不要生成 README" in request.prompt


def test_agent_request_includes_redacted_skill_generation_model_config(session_dir: Path) -> None:
    write_json(
        session_dir / "agent-model-config.json",
        {
            "provider": "anthropic",
            "model": "claude-skill-writer",
            "endpoint": "https://api.anthropic.com/v1/messages",
            "apiKey": "anthropic-direct-key",
            "temperature": 0.2,
            "rawSecret": "sk-should-not-leak",
        },
    )

    context = build_skill_generation_context(session_dir)
    request = build_skill_creator_agent_request(context)
    serialized = request.model_dump_json()

    assert context.agent_model_config["provider"] == "anthropic"
    assert context.agent_model_config["model"] == "claude-skill-writer"
    assert "claude-skill-writer" in request.prompt
    assert "anthropic-direct-key" not in serialized
    assert "sk-should-not-leak" not in serialized
    assert "agent-model-config.json:apiKey" in context.sensitivity_policy.redacted_fields
    assert "agent-model-config.json:rawSecret" in context.sensitivity_policy.redacted_fields
    assert request.runtime_note.startswith("MVP deterministic local runner")


def test_deterministic_runner_outputs_valid_skill_package(session_dir: Path, tmp_path: Path) -> None:
    output_dir = tmp_path / "out"
    context = build_skill_generation_context(session_dir)
    request = build_skill_creator_agent_request(context)

    summary = DeterministicLocalRunner().run(context, request, output_dir)
    checks = validate_skill_package(Path(summary.root_path))

    assert summary.name == "archive-browser-research-into-a-weekly-brief"
    assert "SKILL.md" in [file.path for file in summary.files]
    assert (Path(summary.root_path) / "references" / "task-model.json").exists()
    assert (Path(summary.root_path) / "references" / "capability-plan.json").exists()
    assert not (Path(summary.root_path) / "README.md").exists()
    assert all(check.status == "passed" for check in checks)
    skill_md = (Path(summary.root_path) / "SKILL.md").read_text(encoding="utf-8")
    assert skill_md.startswith("---\nname: archive-browser-research-into-a-weekly-brief")
    assert "description:" in skill_md


def test_validate_rejects_bad_frontmatter_and_extra_docs(tmp_path: Path) -> None:
    package_dir = tmp_path / "bad-skill"
    package_dir.mkdir()
    (package_dir / "SKILL.md").write_text("# Missing frontmatter\n", encoding="utf-8")
    (package_dir / "README.md").write_text("extra", encoding="utf-8")

    checks = validate_skill_package(package_dir)

    failed = {check.name for check in checks if check.status == "failed"}
    assert "skill_frontmatter" in failed
    assert "required_references" in failed
    assert "no_auxiliary_docs" in failed


def test_validate_rejects_nested_auxiliary_docs_and_name_mismatch(tmp_path: Path) -> None:
    package_dir = tmp_path / "folder-name"
    references = package_dir / "references"
    references.mkdir(parents=True)
    (package_dir / "SKILL.md").write_text(
        "---\nname: bad-\ndescription: Broken\n---\n",
        encoding="utf-8",
    )
    (references / "task-model.json").write_text("{}", encoding="utf-8")
    (references / "capability-plan.json").write_text("{}", encoding="utf-8")
    (references / "自述文件.md").write_text("extra", encoding="utf-8")

    checks = validate_skill_package(package_dir)

    failed = {check.name for check in checks if check.status == "failed"}
    assert "skill_frontmatter" in failed
    assert "no_auxiliary_docs" in failed


def test_cli_writes_failed_report_when_required_input_missing(tmp_path: Path) -> None:
    session = tmp_path / "session"
    session.mkdir()
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
        ],
    )

    assert result.returncode != 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "failed"
    assert report["failureStage"] == "context"
    assert "task-model.json" in report["errorMessage"]
    assert report["suggestions"]


def test_cli_requires_agent_runtime_by_default(session_dir: Path, tmp_path: Path) -> None:
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
        ],
    )

    assert result.returncode != 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "failed"
    assert report["failureStage"] == "agent-config"
    assert "Agent runtime config" in report["errorMessage"]
    assert report["agentRequest"]["requiredSkill"] == "skill-creator"
    assert "Task model:" in " ".join(report["inputSummary"])


def test_agent_runtime_config_rejects_shell_string_and_clamps_timeout(tmp_path: Path) -> None:
    config = AgentRuntimeConfig.model_validate(
        {
            "mode": "agent",
            "command": [str(tmp_path / "agent-runtime"), "--profile", "skill-creator"],
            "timeoutSeconds": 99999,
        }
    )

    assert config.command == [str(tmp_path / "agent-runtime"), "--profile", "skill-creator"]
    assert config.timeout_seconds == 1800

    with pytest.raises(ValueError, match="command must be a structured argv"):
        AgentRuntimeConfig.model_validate({"mode": "agent", "command": "agent --bad"})

    with pytest.raises(ValueError, match="executable must be an absolute path"):
        AgentRuntimeConfig.model_validate({"mode": "agent", "command": ["agent"]})


def test_agent_runtime_report_redacts_command_argv_secrets(tmp_path: Path) -> None:
    config = AgentRuntimeConfig.model_validate(
        {
            "mode": "agent",
            "command": [
                str(tmp_path / "agent-runtime"),
                "--api-key",
                "sk-secret-value-123456",
                "--header",
                "Authorization: Bearer bearer-secret-123456",
            ],
            "timeoutSeconds": 60,
        }
    )

    report = config.report()
    serialized = json.dumps(report)

    assert report["executable"] == "agent-runtime"
    assert str(tmp_path) not in serialized
    assert "sk-secret-value-123456" not in serialized
    assert "bearer-secret-123456" not in serialized
    assert "[REDACTED]" in serialized


def test_deepagent_runtime_config_report_redacts_skill_roots(tmp_path: Path) -> None:
    skill_root = tmp_path / "private" / "skills"
    (skill_root / "skill-creator").mkdir(parents=True)
    (skill_root / "skill-creator" / "SKILL.md").write_text("---\nname: skill-creator\n---\n")
    config = AgentRuntimeConfig.model_validate(
        {
            "mode": "deepagent",
            "skillRoots": [str(skill_root)],
            "timeoutSeconds": 60,
            "modelConfig": {
                "apiKey": "sk-deepagent-secret-123456",
                "model": "claude-skill-writer",
            },
        }
    )

    report = config.report()
    serialized = json.dumps(report)

    assert report["mode"] == "deepagent"
    assert report["requiredSkill"] == "skill-creator"
    assert report["skillCreatorFound"] is True
    assert str(skill_root) not in serialized
    assert "sk-deepagent-secret-123456" not in serialized
    assert "claude-skill-writer" in serialized
    assert "[REDACTED]" in serialized


def test_cli_deepagent_runtime_uses_skill_creator_and_writes_success_report(
    session_dir: Path, tmp_path: Path
) -> None:
    fake_modules = tmp_path / "fake-modules"
    harness_dir = fake_modules / "openjiuwen"
    harness_dir.mkdir(parents=True)
    (harness_dir / "__init__.py").write_text("", encoding="utf-8")
    (harness_dir / "harness.py").write_text(
        """import json
from pathlib import Path

def create_deep_agent(**kwargs):
    class FakeDeepAgent:
        def run(self, request):
            assert kwargs["requiredSkill"] == "skill-creator"
            assert any(skill.get("name") == "skill-creator" for skill in kwargs["skills"])
            assert "skill-creator" in kwargs["system_prompt"]
            assert "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md" in kwargs["system_prompt"]
            assert "skill-creator" in request["prompt"]
            assert "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md" in request["prompt"]
            output_dir = Path(request["outputDir"])
            package = output_dir / "archive-browser-research-into-a-weekly-brief"
            (package / "references").mkdir(parents=True)
            (package / "scripts").mkdir()
            (package / "SKILL.md").write_text("---\\nname: archive-browser-research-into-a-weekly-brief\\ndescription: Demo\\n---\\n", encoding="utf-8")
            (package / "references" / "task-model.json").write_text("{}", encoding="utf-8")
            (package / "references" / "capability-plan.json").write_text("{}", encoding="utf-8")
            (package / "scripts" / "run.py").write_text("print('ok')\\n", encoding="utf-8")
            return {
                "skillPackageDir": str(package),
                "stdout": "deepagent stdout token sk-live-1234567890",
                "stderr": "deepagent stderr password=secret-value",
            }
    return FakeDeepAgent()
""",
        encoding="utf-8",
    )
    skill_root = tmp_path / "skills"
    (skill_root / "skill-creator").mkdir(parents=True)
    (skill_root / "skill-creator" / "SKILL.md").write_text(
        "---\nname: skill-creator\ndescription: Create agent skills\n---\n",
        encoding="utf-8",
    )
    config_path = tmp_path / "runtime-config.json"
    write_json(
        config_path,
        {
            "mode": "deepagent",
            "skillRoots": [str(skill_root)],
            "timeoutSeconds": 60,
            "modelConfig": {
                "apiKey": "sk-deepagent-secret-123456",
                "model": "claude-skill-writer",
            },
        },
    )
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime",
            "deepagent",
            "--runtime-config",
            str(config_path),
        ],
        extra_python_path=fake_modules,
    )

    assert result.returncode == 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    serialized = json.dumps(report)
    assert report["status"] == "succeeded"
    assert report["runtime"]["mode"] == "deepagent"
    assert report["runtime"]["skillCreatorFound"] is True
    assert report["stdoutSummary"].startswith("deepagent stdout token [REDACTED]")
    assert report["stderrSummary"] == "deepagent stderr password=[REDACTED]"
    assert "sk-live-1234567890" not in serialized
    assert "sk-deepagent-secret-123456" not in serialized
    assert str(skill_root) not in serialized


def test_cli_deepagent_runtime_fails_when_skill_creator_missing(
    session_dir: Path, tmp_path: Path
) -> None:
    fake_modules = tmp_path / "fake-modules"
    harness_dir = fake_modules / "openjiuwen"
    harness_dir.mkdir(parents=True)
    (harness_dir / "__init__.py").write_text("", encoding="utf-8")
    (harness_dir / "harness.py").write_text(
        "def create_deep_agent(**kwargs):\n    raise AssertionError('should not create deep agent')\n",
        encoding="utf-8",
    )
    skill_root = tmp_path / "skills"
    skill_root.mkdir()
    config_path = tmp_path / "runtime-config.json"
    write_json(
        config_path,
        {
            "mode": "deepagent",
            "skillRoots": [str(skill_root)],
            "timeoutSeconds": 60,
        },
    )
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime",
            "deepagent",
            "--runtime-config",
            str(config_path),
        ],
        extra_python_path=fake_modules,
    )

    assert result.returncode != 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    serialized = json.dumps(report)
    assert report["status"] == "failed"
    assert report["failureStage"] == "agent-config"
    assert "skill-creator/SKILL.md" in report["errorMessage"]
    assert report["runtime"]["mode"] == "deepagent"
    assert report["runtime"]["skillCreatorFound"] is False
    assert str(skill_root) not in serialized


def test_cli_deterministic_preview_runtime_writes_success_report(session_dir: Path, tmp_path: Path) -> None:
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime",
            "deterministic-preview",
        ],
    )

    assert result.returncode == 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "succeeded"
    assert report["agentRequest"]["requiredSkill"] == "skill-creator"
    assert report["runtime"]["mode"] == "deterministic-preview"
    assert "本地预览" in report["runtime"]["label"]
    assert "非真实 Agent runtime" in report["suggestions"][0]


def test_package_cli_dispatches_generate_skill(session_dir: Path, tmp_path: Path) -> None:
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill_package_cli(
        [
            "--session-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime",
            "deterministic-preview",
        ],
    )

    assert result.returncode == 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "succeeded"
    assert report["agentRequest"]["requiredSkill"] == "skill-creator"


def test_cli_external_runtime_writes_runtime_stdio_and_file_report(session_dir: Path, tmp_path: Path) -> None:
    runtime = tmp_path / "fake-runtime.py"
    runtime.write_text(
        """#!/usr/bin/env python3
import json
import pathlib
import sys

request_path = pathlib.Path(sys.argv[sys.argv.index("--request-path") + 1])
output_dir = pathlib.Path(sys.argv[sys.argv.index("--output-dir") + 1])
request = json.loads(request_path.read_text(encoding="utf-8"))
assert request["requiredSkill"] == "skill-creator"
assert "Anthropic skill-creator" in request["prompt"]
package = output_dir / "archive-browser-research-into-a-weekly-brief"
(package / "references").mkdir(parents=True)
(package / "scripts").mkdir()
(package / "SKILL.md").write_text("---\\nname: archive-browser-research-into-a-weekly-brief\\ndescription: Demo\\n---\\n", encoding="utf-8")
(package / "references" / "task-model.json").write_text("{}", encoding="utf-8")
(package / "references" / "capability-plan.json").write_text("{}", encoding="utf-8")
(package / "scripts" / "run.py").write_text("print('ok')\\n", encoding="utf-8")
print("runtime stdout token sk-live-1234567890")
print("runtime stderr password=secret-value", file=sys.stderr)
""",
        encoding="utf-8",
    )
    runtime.chmod(0o755)
    config_path = tmp_path / "runtime-config.json"
    write_json(
        config_path,
        {
            "mode": "agent",
            "command": [str(runtime)],
            "timeoutSeconds": 60,
        },
    )
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime-config",
            str(config_path),
        ],
    )

    assert result.returncode == 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "succeeded"
    assert report["runtime"]["mode"] == "agent"
    assert report["runtime"]["executable"] == "fake-runtime.py"
    assert str(runtime) not in json.dumps(report)
    assert report["stdoutSummary"].startswith("runtime stdout token [REDACTED]")
    assert report["stderrSummary"] == "runtime stderr password=[REDACTED]"
    assert "sk-live-1234567890" not in json.dumps(report)
    assert sorted(file["path"] for file in report["files"]) == [
        "SKILL.md",
        "references/capability-plan.json",
        "references/task-model.json",
        "scripts/run.py",
    ]


def test_cli_external_runtime_failure_report_includes_stage_and_suggestions(
    session_dir: Path, tmp_path: Path
) -> None:
    runtime = tmp_path / "failing-runtime.py"
    runtime.write_text(
        """#!/usr/bin/env python3
import sys
print("partial stdout")
print("agent failed with api_key=abc123456", file=sys.stderr)
raise SystemExit(9)
""",
        encoding="utf-8",
    )
    runtime.chmod(0o755)
    config_path = tmp_path / "runtime-config.json"
    write_json(config_path, {"mode": "agent", "command": [str(runtime)], "timeoutSeconds": 60})
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime-config",
            str(config_path),
        ],
    )

    assert result.returncode != 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "failed"
    assert report["failureStage"] == "agent"
    assert report["runtime"]["mode"] == "agent"
    assert report["agentRequest"]["requiredSkill"] == "skill-creator"
    assert "Task model:" in " ".join(report["inputSummary"])
    assert report["stdoutSummary"] == "partial stdout"
    assert report["stderrSummary"] == "agent failed with api_key=[REDACTED]"
    assert report["suggestions"]


def test_cli_invalid_runtime_config_preserves_request_and_input_summary(
    session_dir: Path, tmp_path: Path
) -> None:
    config_path = tmp_path / "runtime-config.json"
    write_json(
        config_path,
        {
            "mode": "agent",
            "command": "agent --api-key sk-secret-value-123456",
            "timeoutSeconds": 60,
        },
    )
    report_path = tmp_path / "generation-report.json"

    result = run_generate_skill(
        [
            "--context-dir",
            str(session_dir),
            "--output-dir",
            str(tmp_path / "out"),
            "--report-path",
            str(report_path),
            "--runtime-config",
            str(config_path),
        ],
    )

    assert result.returncode != 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    serialized = json.dumps(report)
    assert report["status"] == "failed"
    assert report["failureStage"] == "agent"
    assert report["agentRequest"]["requiredSkill"] == "skill-creator"
    assert "Task model:" in " ".join(report["inputSummary"])
    assert report["runtime"]["mode"] == "agent"
    assert report["runtime"]["configured"] is False
    assert "sk-secret-value-123456" not in serialized


def test_external_runtime_timeout_preserves_partial_output(
    session_dir: Path, tmp_path: Path
) -> None:
    runtime = tmp_path / "timeout-runtime.py"
    runtime.write_text(
        """#!/usr/bin/env python3
import sys
import time
print("before timeout sk-timeout-secret-123456", flush=True)
print("stderr password=timeout-secret", file=sys.stderr, flush=True)
time.sleep(3)
""",
        encoding="utf-8",
    )
    runtime.chmod(0o755)
    config = AgentRuntimeConfig.model_validate(
        {"mode": "agent", "command": [str(runtime)], "timeoutSeconds": 60}
    )
    config.timeout_seconds = 1
    context = build_skill_generation_context(session_dir)
    request = build_skill_creator_agent_request(context)
    runner = ExternalAgentRuntimeRunner(config)

    with pytest.raises(AgentRuntimeError, match="timed out"):
        runner.run(context, request, tmp_path / "out")

    assert runner.stdout_summary == "before timeout [REDACTED]"
    assert runner.stderr_summary == "stderr password=[REDACTED]"
