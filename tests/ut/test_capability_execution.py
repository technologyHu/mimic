from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path


def run_acquire(args: list[str]) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    python_path = str(Path(__file__).parents[2] / "python")
    env["PYTHONPATH"] = (
        python_path
        if not env.get("PYTHONPATH")
        else os.pathsep.join([python_path, env["PYTHONPATH"]])
    )
    return subprocess.run(
        [sys.executable, "-m", "mimic_core", "acquire-capability", *args],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )


def test_acquire_capability_validates_preview_report(tmp_path: Path) -> None:
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    plan_path = session_dir / "capability-acquisition-plan.json"
    report_path = session_dir / "capability-acquisition-report.json"
    plan_path.write_text(
        json.dumps(
            {
                "candidateId": "capability-1",
                "kind": "generate",
                "source": "skill-creator",
                "writeLocations": [str(session_dir / "capabilities" / "capability-1")],
                "rollback": ["delete generated files"],
                "requiresUserConfirmation": True,
            }
        ),
        encoding="utf-8",
    )

    result = run_acquire(
        [
            "--session-dir",
            str(session_dir),
            "--plan-path",
            str(plan_path),
            "--report-path",
            str(report_path),
        ]
    )

    assert result.returncode == 0, result.stderr
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "preview"
    assert report["candidateId"] == "capability-1"
    assert report["generatedPaths"]


def test_acquire_capability_rejects_shell_program(tmp_path: Path) -> None:
    session_dir = tmp_path / "session"
    session_dir.mkdir()
    plan_path = session_dir / "bad-plan.json"
    report_path = session_dir / "report.json"
    plan_path.write_text(
        json.dumps(
            {
                "candidateId": "capability-1",
                "kind": "install",
                "source": "web",
                "command": {"program": "sh -c", "args": ["echo nope"]},
                "writeLocations": [str(session_dir / "capabilities" / "capability-1")],
                "requiresUserConfirmation": True,
            }
        ),
        encoding="utf-8",
    )

    result = run_acquire(
        [
            "--session-dir",
            str(session_dir),
            "--plan-path",
            str(plan_path),
            "--report-path",
            str(report_path),
        ]
    )

    assert result.returncode == 1
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "failed"
