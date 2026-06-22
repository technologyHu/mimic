from __future__ import annotations

import sys
import types
import json
import os

from mimic_core.capability_planning import (
    create_capability_planning_agent,
    get_capability_planning_tools,
    parse_capability_plan_output,
)


def minimal_plan() -> dict:
    return {
        "id": "capability-plan-task-1",
        "taskModelId": "task-1",
        "taskGoal": "Export report",
        "summary": "ok",
        "requiredCapabilities": [
            {
                "id": "required-1",
                "type": "skill",
                "name": "browser-control",
                "purpose": "Inspect web UI",
                "source": {"kind": "known-skill-source", "url": "https://example.test"},
                "status": "reuse",
                "permissionNeeds": ["browser"],
                "verification": ["smoke"],
            }
        ],
        "candidates": [
            {
                "id": "capability-1",
                "kind": "reuse",
                "type": "skill",
                "title": "Reuse browser skill",
                "source": "skill:browser",
                "trustLevel": "high",
                "version": "local",
                "permissionNeeds": [],
                "risks": [],
                "authorizationState": "not_required",
                "verification": "smoke",
                "reason": "available",
                "selected": True,
            }
        ],
        "selectedCandidateId": "capability-1",
    }


def test_create_capability_planning_agent_uses_openjiuwen_create_deep_agent(monkeypatch) -> None:
    captured = {}
    monkeypatch.setenv("MIMIC_AGENT_MODEL_CONFIG_API_KEY", "resolved-agent-secret")

    def fake_create_deep_agent(**kwargs):
        captured.update(kwargs)
        return object()

    monkeypatch.setitem(sys.modules, "openjiuwen", types.ModuleType("openjiuwen"))
    harness = types.ModuleType("openjiuwen.harness")
    harness.create_deep_agent = fake_create_deep_agent
    monkeypatch.setitem(sys.modules, "openjiuwen.harness", harness)

    agent = create_capability_planning_agent({
        "provider": "openai",
        "model": "gpt-test",
        "apiKeyRef": "mimic://agent-model-config/api-key",
    })

    assert agent is not None
    assert captured["name"] == "capability-planning"
    assert set(captured["tools"]) == set(get_capability_planning_tools())
    assert captured["model_config"]["provider"] == "openai"
    assert captured["model_config"]["apiKeyRef"] == "mimic://agent-model-config/api-key"
    assert captured["model_config"]["apiKeyEnv"] == "MIMIC_AGENT_MODEL_CONFIG_API_KEY"
    assert "apiKey" not in captured["model_config"]
    assert "resolved-agent-secret" not in json.dumps(captured["model_config"])


def test_create_capability_planning_agent_direct_api_key_is_env_only(monkeypatch) -> None:
    captured = {}
    monkeypatch.delenv("MIMIC_AGENT_MODEL_CONFIG_API_KEY", raising=False)

    def fake_create_deep_agent(**kwargs):
        captured.update(kwargs)
        return object()

    monkeypatch.setitem(sys.modules, "openjiuwen", types.ModuleType("openjiuwen"))
    harness = types.ModuleType("openjiuwen.harness")
    harness.create_deep_agent = fake_create_deep_agent
    monkeypatch.setitem(sys.modules, "openjiuwen.harness", harness)

    create_capability_planning_agent({
        "provider": "openai",
        "model": "gpt-test",
        "apiKey": "direct-agent-secret",
    })

    assert captured["model_config"]["apiKeyRef"] == "mimic://agent-model-config/api-key"
    assert captured["model_config"]["apiKeyEnv"] == "MIMIC_AGENT_MODEL_CONFIG_API_KEY"
    assert "apiKey" not in captured["model_config"]
    assert "direct-agent-secret" not in json.dumps(captured["model_config"])
    assert os.environ["MIMIC_AGENT_MODEL_CONFIG_API_KEY"] == "direct-agent-secret"


def test_parse_capability_plan_output_repairs_markdown_json() -> None:
    plan = parse_capability_plan_output(f"```json\n{json.dumps(minimal_plan())}\n```")

    assert plan.id == "capability-plan-task-1"
    assert plan.selected_candidate_id == "capability-1"
