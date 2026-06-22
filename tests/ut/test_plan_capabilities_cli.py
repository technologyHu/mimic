import json
import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path


def run_plan_capabilities(args: list[str], extra_python_path: Path | None = None) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    python_path = str(Path(__file__).parents[2] / "python")
    path_entries = [python_path]
    if extra_python_path is not None:
        path_entries.insert(0, str(extra_python_path))
    env["PYTHONPATH"] = (
        os.pathsep.join(path_entries)
        if not env.get("PYTHONPATH")
        else os.pathsep.join([*path_entries, env["PYTHONPATH"]])
    )
    return subprocess.run(
        [sys.executable, "-m", "mimic_core", "plan-capabilities", *args],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )


def write_task_model(session_dir: Path) -> None:
    (session_dir / "task-model.json").write_text(
        json.dumps(
            {
                "id": "task-1",
                "goal": "Export a report from a web app",
                "inputs": ["web app"],
                "outputs": ["report"],
                "keyActions": ["Open the app", "Export report"],
                "workflow": [
                    {
                        "stepId": "step-1",
                        "title": "Export",
                        "intent": "Export report",
                        "evidenceRefs": [],
                    }
                ],
                "confidence": 0.8,
            }
        ),
        encoding="utf-8",
    )


def test_plan_capabilities_package_cli_writes_real_report_and_artifacts(tmp_path: Path) -> None:
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    write_task_model(session_dir)
    tool_dir = tmp_path / "bin"
    tool_dir.mkdir()
    tool = tool_dir / "git"
    tool.write_text("#!/bin/sh\n", encoding="utf-8")
    tool.chmod(0o755)
    options_path = session_dir / "capability-options.json"
    options_path.write_text(
        json.dumps({"allowedRoots": [str(tool_dir)], "toolNames": ["git"]}),
        encoding="utf-8",
    )
    report_path = session_dir / "capability-plan-report.json"

    result = run_plan_capabilities(
        [
            "--session-dir",
            str(session_dir),
            "--options-path",
            str(options_path),
            "--report-path",
            str(report_path),
        ],
    )

    assert result.returncode == 0, result.stderr
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "succeeded"
    assert report["agentMode"] == "deterministic-preview"
    assert Path(report["artifacts"]["capabilityPlanPath"]).exists()
    assert Path(report["artifacts"]["capabilityDiscoveryPath"]).exists()
    plan = json.loads((session_dir / "capability-plan.json").read_text(encoding="utf-8"))
    assert plan["requiredCapabilities"]
    assert plan["candidates"][0]["kind"] == "reuse"
    assert plan["selectedCandidateId"] == "capability-1"
    assert report["fallbackUsed"] is True
    assert report["fallbackReason"]
    assert report["degradationDetails"][0]["code"] == "agent_disabled"


def test_plan_capabilities_agent_failure_reports_machine_readable_fallback(tmp_path: Path) -> None:
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    write_task_model(session_dir)
    options_path = session_dir / "capability-options.json"
    options_path.write_text(
        json.dumps({"useAgent": True, "modelConfig": {"provider": "openai", "model": "gpt-test"}}),
        encoding="utf-8",
    )
    report_path = session_dir / "capability-plan-report.json"

    result = run_plan_capabilities(
        [
            "--session-dir",
            str(session_dir),
            "--options-path",
            str(options_path),
            "--report-path",
            str(report_path),
        ],
    )

    assert result.returncode == 0, result.stderr
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "succeeded"
    assert report["fallbackUsed"] is True
    assert "deterministic fallback" in report["fallbackReason"]
    assert report["degradationDetails"]
    assert report["degradationDetails"][0]["code"] == "agent_failed"


def test_plan_capabilities_agent_timeout_reports_machine_readable_fallback(tmp_path: Path) -> None:
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    write_task_model(session_dir)
    fake_package = tmp_path / "fake-openjiuwen"
    harness_dir = fake_package / "openjiuwen"
    harness_dir.mkdir(parents=True)
    (harness_dir / "__init__.py").write_text("", encoding="utf-8")
    (harness_dir / "harness.py").write_text(
        textwrap.dedent(
            """
            import time

            class SlowAgent:
                def invoke(self, request):
                    time.sleep(2.0)
                    return {}

            def create_deep_agent(**kwargs):
                return SlowAgent()
            """
        ),
        encoding="utf-8",
    )
    options_path = session_dir / "capability-options.json"
    options_path.write_text(
        json.dumps(
            {
                "useAgent": True,
                "modelConfig": {
                    "provider": "openai",
                    "model": "gpt-test",
                    "agentTimeoutSeconds": 0.05,
                },
            }
        ),
        encoding="utf-8",
    )
    report_path = session_dir / "capability-plan-report.json"

    started = time.monotonic()
    result = run_plan_capabilities(
        [
            "--session-dir",
            str(session_dir),
            "--options-path",
            str(options_path),
            "--report-path",
            str(report_path),
        ],
        extra_python_path=fake_package,
    )
    elapsed = time.monotonic() - started

    assert elapsed < 1.0
    assert result.returncode == 0, result.stderr
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "succeeded"
    assert report["fallbackUsed"] is True
    assert report["degradationDetails"][0]["code"] == "agent_timeout"
    assert "timed out after 0.05 seconds" in report["fallbackReason"]


def test_plan_capabilities_tool_timeout_reports_machine_readable_warning(
    tmp_path: Path, monkeypatch
) -> None:
    import mimic_core.plan_capabilities as plan_capabilities

    def slow_scan_project_manifests(_project_dir):
        time.sleep(1.0)
        return []

    monkeypatch.setattr(
        plan_capabilities,
        "scan_project_manifests",
        slow_scan_project_manifests,
    )

    started = time.monotonic()
    resources, warnings = plan_capabilities.discover_capabilities(
        {"projectDir": str(tmp_path), "toolTimeoutSeconds": 0.05}
    )
    elapsed = time.monotonic() - started

    assert elapsed < 0.8
    assert resources == []
    assert any("scan_project_manifests timed out after 0.05 seconds" in warning for warning in warnings)


def test_plan_capabilities_missing_task_model_writes_failed_report(tmp_path: Path) -> None:
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    report_path = session_dir / "capability-plan-report.json"

    result = run_plan_capabilities(
        [
            "--session-dir",
            str(session_dir),
            "--report-path",
            str(report_path),
        ],
    )

    assert result.returncode == 1
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "failed"
    assert report["failureStage"] == "capability-planning"
