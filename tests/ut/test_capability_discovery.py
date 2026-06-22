from __future__ import annotations

from mimic_core.capability_discovery import (
    CapabilityDiscoveryReport,
    parse_capability_discovery_report,
)


def test_parse_capability_discovery_report_normalizes_resources_without_side_effects(
    monkeypatch,
) -> None:
    side_effect_calls: list[str] = []

    def forbidden(*_args, **_kwargs):  # noqa: ANN002, ANN003
        side_effect_calls.append("called")
        raise AssertionError("parser must not perform installs, downloads, or execution")

    monkeypatch.setattr("subprocess.run", forbidden)

    report = parse_capability_discovery_report(
        {
            "resources": [
                {
                    "name": "npm",
                    "kind": "cli",
                    "source": "PATH:/opt/homebrew/bin/npm",
                    "version": "10.8.1",
                    "trustLevel": "high",
                    "permissionNeeds": [],
                    "risks": ["PATH binary trust depends on local machine integrity."],
                    "authorizationState": "not_required",
                    "verification": "npm --version completed within timeout",
                },
                {
                    "name": "ImageMagick",
                    "kind": "remote_suggestion",
                    "source": "suggestion:trusted-install:imagemagick",
                    "version": "suggestion",
                    "authorizationState": "required",
                    "verification": "authorize before install",
                },
            ],
            "warnings": ["discovery degraded"],
        }
    )

    assert isinstance(report, CapabilityDiscoveryReport)
    assert [resource.name for resource in report.resources] == ["npm", "ImageMagick"]
    assert report.resources[1].authorization_state == "required"
    assert report.warnings == ["discovery degraded"]
    assert side_effect_calls == []
