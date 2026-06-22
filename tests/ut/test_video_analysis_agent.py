import json
import os
import subprocess
import sys
import time
import types
from pathlib import Path

import pytest

from mimic_core.video_analysis import analyze_video
import mimic_core.video_analysis.agent as video_agent_module
from mimic_core.video_analysis.tools import get_video_analysis_tools


def write_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def make_session(tmp_path: Path) -> Path:
    session = tmp_path / "session"
    session.mkdir()
    (session / "source-video.mov").write_bytes(b"fixture video")
    return session


def make_config(session: Path, overrides: dict | None = None) -> dict:
    config = {
        "sessionId": "session-001",
        "videoPath": str(session / "source-video.mov"),
        "videoSourceKind": "upload",
        "goalDescription": "把浏览器资料整理成周报",
        "frameSampleRate": 0.2,
        "maxVideoSeconds": 120,
        "allowVideoUpload": True,
        "allowContextUpload": True,
        "contextEvents": [
            {
                "id": "ctx-1",
                "timestampMs": 100,
                "source": "browser-url",
                "summary": "URL：https://example.test/report",
                "payload": {"url": "https://example.test/report"},
                "sensitivity": "normal",
            },
            {
                "id": "ctx-2",
                "timestampMs": 200,
                "source": "terminal",
                "summary": "命令：python build_report.py",
                "payload": {"command": "python build_report.py"},
                "sensitivity": "normal",
            },
        ],
    }
    if overrides:
        config.update(overrides)
    return config


def make_preview_config(session: Path, overrides: dict | None = None) -> dict:
    return make_config(session, {"runtimeMode": "deterministic-preview", **(overrides or {})})


def test_analyze_video_writes_trace_task_model_workflow_and_report(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    report_path = session / "video-analysis-report.json"

    report = analyze_video(session, make_preview_config(session), report_path)

    assert report.status == "succeeded"
    assert report.agent_mode == "deterministic-preview"
    assert "extract_keyframes" in report.tools_invoked
    assert "write_task_model" in report.tools_invoked
    assert (session / "ocr-report.json").exists()
    assert (session / "trace.json").exists()
    assert (session / "task-model.json").exists()
    assert report_path.exists()
    assert report.artifacts["tracePath"].endswith("trace.json")
    assert report.artifacts["taskModelPath"].endswith("task-model.json")

    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert task["goal"] == "把浏览器资料整理成周报"
    assert task["workflow"]
    assert task["workflow"][0]["stepId"].startswith("workflow-")
    assert task["workflow"][0]["evidenceRefs"]

    trace = json.loads((session / "trace.json").read_text(encoding="utf-8"))
    assert [event["id"] for event in trace] == [f"trace-{index + 1}" for index in range(len(trace))]
    assert any(event["kind"] == "url" for event in trace)
    assert any(event["kind"] == "command" for event in trace)


def test_analyze_video_requires_agent_unless_preview_is_explicit(tmp_path: Path) -> None:
    session = make_session(tmp_path)

    report = analyze_video(session, make_config(session))

    assert report.status == "failed"
    assert report.failure_stage == "agent"
    assert "model provider is not configured" in (report.error_message or "")
    assert not (session / "task-model.json").exists()


def test_context_upload_disabled_hides_context_events(tmp_path: Path) -> None:
    session = make_session(tmp_path)

    analyze_video(session, make_preview_config(session, {"allowContextUpload": False}))

    trace = json.loads((session / "trace.json").read_text(encoding="utf-8"))
    summaries = " ".join(event["summary"] for event in trace)
    assert "https://example.test/report" not in summaries
    assert "python build_report.py" not in summaries
    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert any("上下文上传未授权" in risk for risk in task["risks"])


def test_sensitive_context_is_redacted_in_trace(tmp_path: Path) -> None:
    session = make_session(tmp_path)

    analyze_video(
        session,
        make_preview_config(
            session,
            {
                "contextEvents": [
                    {
                        "id": "secret-ctx",
                        "timestampMs": 10,
                        "source": "clipboard",
                        "summary": "剪贴板复制 token=SECRET_VALUE",
                        "payload": {"text": "token=SECRET_VALUE"},
                        "sensitivity": "secret",
                    }
                ]
            },
        ),
    )

    trace_text = (session / "trace.json").read_text(encoding="utf-8")
    assert "SECRET_VALUE" not in trace_text
    assert "敏感上下文摘要已裁剪" in trace_text


def test_fake_deep_agent_output_is_used_and_validated(tmp_path: Path) -> None:
    session = make_session(tmp_path)

    class FakeDeepAgent:
        def __init__(self) -> None:
            self.request = None

        def invoke(self, request):
            self.request = request
            assert "traceEvents" not in request
            return {
                "traceEvents": [
                    {
                        "id": "trace-1",
                        "timestampMs": 1,
                        "kind": "url",
                        "summary": "Agent observed browser workflow",
                        "evidence": [
                            {
                                "source": "browser-url",
                                "summary": "Agent tool trace",
                            }
                        ],
                    }
                ],
                "taskModel": {
                    "id": "task-from-agent",
                    "goal": "Agent 生成任务模型",
                    "inputs": ["video"],
                    "outputs": ["workflow"],
                    "preconditions": ["authorized"],
                    "keyActions": ["调用工具识别动作"],
                    "workflow": [
                        {
                            "stepId": "workflow-agent-1",
                            "title": "调用工具识别动作",
                            "intent": "extract action",
                            "evidenceRefs": ["trace-1"],
                            "candidateAutomationSurface": "browser",
                            "requiresUserConfirmation": False,
                        }
                    ],
                    "ignoredActions": [],
                    "risks": [],
                    "evidence": ["trace-1"],
                    "confidence": 0.9,
                },
                "toolsInvoked": ["extract_keyframes", "build_trace"],
                "artifacts": {"tracePath": str(session / "trace.json")},
            }

    fake = FakeDeepAgent()
    report = analyze_video(session, make_config(session), deep_agent=fake)

    assert report.status == "succeeded"
    assert report.agent_mode == "deepagent"
    assert fake.request["tools"] == [
        "extract_keyframes",
        "run_ocr",
        "read_context_events",
        "understand_video",
        "build_trace",
    ]
    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert task["id"] == "task-from-agent"
    assert task["workflow"][0]["stepId"] == "workflow-agent-1"


def test_deep_agent_primary_path_does_not_eagerly_run_pipeline_tools(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = make_session(tmp_path)

    def fail_if_eagerly_invoked(*_args, **_kwargs):
        raise AssertionError("pipeline tool was invoked before the Agent")

    monkeypatch.setattr(
        "mimic_core.video_analysis.agent.extract_keyframes",
        fail_if_eagerly_invoked,
    )

    class AgentFirstFake:
        def invoke(self, request):
            return {
                "toolsInvoked": ["extract_keyframes", "build_trace"],
                "traceEvents": [
                    {
                        "id": "trace-agent-1",
                        "timestampMs": 0,
                        "kind": "video-frame",
                        "summary": "Agent called tools and built trace",
                        "evidence": [
                            {
                                "source": "video",
                                "summary": "Agent-owned trace evidence",
                            }
                        ],
                    }
                ],
                "taskModel": {
                    "id": "task-agent-first",
                    "goal": request["goalDescription"],
                    "inputs": ["video"],
                    "outputs": ["workflow"],
                    "preconditions": ["authorized"],
                    "keyActions": ["Agent called tools"],
                    "workflow": [
                        {
                            "stepId": "workflow-agent-first-1",
                            "title": "Agent called tools",
                            "intent": "orchestrate video-analysis tools",
                            "evidenceRefs": ["trace-agent-1"],
                            "candidateAutomationSurface": "desktop-context",
                            "requiresUserConfirmation": False,
                        }
                    ],
                    "ignoredActions": [],
                    "risks": [],
                    "evidence": ["trace-agent-1"],
                    "confidence": 0.91,
                },
            }

    report = analyze_video(session, make_config(session), deep_agent=AgentFirstFake())

    assert report.status == "succeeded"
    assert report.agent_mode == "deepagent"
    assert report.tools_invoked == ["extract_keyframes", "build_trace", "write_task_model"]
    trace = json.loads((session / "trace.json").read_text(encoding="utf-8"))
    assert trace[0]["id"] == "trace-agent-1"
    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert task["id"] == "task-agent-first"


def test_analyze_video_creates_openjiuwen_deep_agent_when_enabled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = make_session(tmp_path)
    calls = {}
    monkeypatch.setenv("MIMIC_MODEL_CONFIG_API_KEY", "resolved-secret")

    class FakeOpenJiuwenAgent:
        def invoke(self, request):
            calls["request"] = request
            return {
                "traceEvents": [
                    {
                        "id": "trace-1",
                        "timestampMs": 1,
                        "kind": "url",
                        "summary": "OpenJiuwen observed browser workflow",
                        "evidence": [
                            {
                                "source": "browser-url",
                                "summary": "OpenJiuwen tool trace",
                            }
                        ],
                    }
                ],
                "taskModel": {
                    "id": "task-openjiuwen",
                    "goal": "OpenJiuwen 理解任务",
                    "inputs": ["trace"],
                    "outputs": ["workflow"],
                    "preconditions": ["authorized"],
                    "keyActions": ["整理资料"],
                    "workflow": [
                        {
                            "stepId": "workflow-1",
                            "title": "整理资料",
                            "intent": "summarize report",
                            "evidenceRefs": ["trace-1"],
                            "candidateAutomationSurface": "browser",
                            "requiresUserConfirmation": False,
                        }
                    ],
                    "ignoredActions": ["停止录制"],
                    "risks": [],
                    "evidence": ["trace-1"],
                    "confidence": 0.88,
                },
                "toolsInvoked": ["extract_keyframes", "build_trace"],
                "artifacts": {"tracePath": str(session / "trace.json")},
            }

    def fake_create_deep_agent(**kwargs):
        calls["kwargs"] = kwargs
        return FakeOpenJiuwenAgent()

    monkeypatch.setitem(sys.modules, "openjiuwen", types.ModuleType("openjiuwen"))
    harness = types.ModuleType("openjiuwen.harness")
    harness.create_deep_agent = fake_create_deep_agent
    monkeypatch.setitem(sys.modules, "openjiuwen.harness", harness)

    report = analyze_video(
        session,
        make_config(
            session,
            {
                "modelConfig": {
                    "provider": "gemini",
                    "model": "gemini-2.5-flash",
                    "apiKeyRef": "mimic://model-config/api-key",
                    "allowVideoUpload": True,
                    "allowContextUpload": True,
                }
            },
        ),
    )

    assert report.status == "succeeded"
    assert report.agent_mode == "deepagent"
    assert calls["kwargs"]["name"] == "video-analysis"
    assert set(calls["kwargs"]["tools"]) == {
        "extract_keyframes",
        "run_ocr",
        "read_context_events",
        "understand_video",
        "build_trace",
    }
    assert calls["kwargs"]["model_config"]["provider"] == "gemini"
    assert calls["kwargs"]["model_config"]["model"] == "gemini-2.5-flash"
    assert calls["kwargs"]["model_config"]["apiKeyRef"] == "mimic://model-config/api-key"
    assert calls["kwargs"]["model_config"]["apiKeyEnv"] == "MIMIC_MODEL_CONFIG_API_KEY"
    assert "apiKey" not in calls["kwargs"]["model_config"]
    assert "resolved-secret" not in json.dumps(calls["kwargs"]["model_config"])
    assert "resolved-secret" not in report.model_dump_json()
    assert calls["request"]["goalDescription"] == "把浏览器资料整理成周报"
    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert task["id"] == "task-openjiuwen"


def test_deep_agent_model_config_direct_api_key_is_env_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = make_session(tmp_path)
    calls = {}
    monkeypatch.delenv("MIMIC_MODEL_CONFIG_API_KEY", raising=False)

    class FakeOpenJiuwenAgent:
        def invoke(self, request):
            calls["request"] = request
            return {
                "taskModel": {
                    "id": "task-openjiuwen-direct-key",
                    "goal": "OpenJiuwen 理解任务",
                    "inputs": [],
                    "outputs": [],
                    "preconditions": [],
                    "privacyNeeds": [],
                    "permissions": [],
                    "workflow": [],
                    "ignoredActions": [],
                    "risks": [],
                    "evidence": [],
                    "confidence": 0.8,
                },
                "traceEvents": [],
                "toolsInvoked": [],
            }

    def fake_create_deep_agent(**kwargs):
        calls["kwargs"] = kwargs
        return FakeOpenJiuwenAgent()

    monkeypatch.setitem(sys.modules, "openjiuwen", types.ModuleType("openjiuwen"))
    harness = types.ModuleType("openjiuwen.harness")
    harness.create_deep_agent = fake_create_deep_agent
    monkeypatch.setitem(sys.modules, "openjiuwen.harness", harness)

    report = analyze_video(
        session,
        make_config(
            session,
            {
                "modelConfig": {
                    "provider": "gemini",
                    "model": "gemini-2.5-flash",
                    "apiKey": "direct-video-secret",
                    "allowVideoUpload": True,
                    "allowContextUpload": True,
                }
            },
        ),
    )

    assert report.status == "succeeded"
    assert calls["kwargs"]["model_config"]["apiKeyRef"] == "mimic://model-config/api-key"
    assert calls["kwargs"]["model_config"]["apiKeyEnv"] == "MIMIC_MODEL_CONFIG_API_KEY"
    assert "apiKey" not in calls["kwargs"]["model_config"]
    assert "direct-video-secret" not in json.dumps(calls["kwargs"]["model_config"])
    assert "direct-video-secret" not in report.model_dump_json()
    assert os.environ["MIMIC_MODEL_CONFIG_API_KEY"] == "direct-video-secret"


def test_deep_agent_path_orchestrates_registered_video_tools(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = make_session(tmp_path)
    tool_calls: list[str] = []
    calls = {}
    monkeypatch.setenv("MIMIC_MODEL_CONFIG_API_KEY", "resolved-secret")

    def fail_if_python_pipeline_runs(*_args, **_kwargs):
        raise AssertionError("DeepAgent path must not run the deterministic video pipeline first")

    monkeypatch.setattr(video_agent_module, "extract_keyframes", fail_if_python_pipeline_runs)
    monkeypatch.setattr(video_agent_module, "understand_video", fail_if_python_pipeline_runs)
    monkeypatch.setattr(video_agent_module, "run_ocr", fail_if_python_pipeline_runs)
    monkeypatch.setattr(video_agent_module, "read_context_events", fail_if_python_pipeline_runs)
    monkeypatch.setattr(video_agent_module, "build_trace", fail_if_python_pipeline_runs)

    def make_tool(name):
        def tool(*_args, **_kwargs):
            tool_calls.append(name)
            return {"tool": name}

        return tool

    fake_registry = {
        "extract_keyframes": make_tool("extract_keyframes"),
        "run_ocr": make_tool("run_ocr"),
        "read_context_events": make_tool("read_context_events"),
        "understand_video": make_tool("understand_video"),
        "build_trace": make_tool("build_trace"),
    }

    class FakeOpenJiuwenAgent:
        def __init__(self, tools):
            self.tools = tools

        def invoke(self, request):
            calls["request"] = request
            assert "traceEvents" not in request
            assert request["sessionDir"] == str(session.resolve())
            assert request["tools"] == list(fake_registry)
            for name in request["tools"]:
                self.tools[name]()
            return {
                "traceEvents": [
                    {
                        "id": "trace-agent-1",
                        "timestampMs": 10,
                        "kind": "url",
                        "summary": "Agent tool observed browser report",
                        "evidence": [
                            {
                                "source": "browser-url",
                                "summary": "Tool-produced trace",
                            }
                        ],
                    }
                ],
                "taskModel": {
                    "id": "task-agent-tools",
                    "goal": "Agent orchestrated tools",
                    "inputs": ["video"],
                    "outputs": ["workflow"],
                    "preconditions": ["authorized"],
                    "keyActions": ["Use video-analysis tools"],
                    "workflow": [
                        {
                            "stepId": "workflow-agent-tools-1",
                            "title": "Use video-analysis tools",
                            "intent": "orchestrate registered video tools",
                            "evidenceRefs": ["trace-agent-1"],
                            "candidateAutomationSurface": "browser",
                            "requiresUserConfirmation": False,
                        }
                    ],
                    "ignoredActions": [],
                    "risks": [],
                    "evidence": ["trace-agent-1"],
                    "confidence": 0.91,
                },
                "artifacts": {
                    "tracePath": str(session / "trace.json"),
                    "ocrReport": str(session / "ocr-report.json"),
                },
                "toolsInvoked": tool_calls,
            }

    def fake_create_deep_agent(**kwargs):
        calls["kwargs"] = kwargs
        return FakeOpenJiuwenAgent(kwargs["tools"])

    monkeypatch.setattr("mimic_core.task_understanding.get_video_analysis_tools", lambda: fake_registry)
    monkeypatch.setitem(sys.modules, "openjiuwen", types.ModuleType("openjiuwen"))
    harness = types.ModuleType("openjiuwen.harness")
    harness.create_deep_agent = fake_create_deep_agent
    monkeypatch.setitem(sys.modules, "openjiuwen.harness", harness)

    report = analyze_video(
        session,
        make_config(
            session,
            {
                "modelConfig": {
                    "provider": "gemini",
                    "model": "gemini-2.5-flash",
                    "apiKeyRef": "mimic://model-config/api-key",
                    "allowVideoUpload": True,
                    "allowContextUpload": True,
                }
            },
        ),
    )

    assert report.status == "succeeded"
    assert report.agent_mode == "deepagent"
    assert list(calls["kwargs"]["tools"]) == list(fake_registry)
    assert tool_calls == [
        "extract_keyframes",
        "run_ocr",
        "read_context_events",
        "understand_video",
        "build_trace",
    ]
    assert report.tools_invoked[:5] == tool_calls
    trace = json.loads((session / "trace.json").read_text(encoding="utf-8"))
    assert trace[0]["id"] == "trace-agent-1"
    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert task["id"] == "task-agent-tools"


def test_missing_openjiuwen_api_key_ref_fails_without_deterministic_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = make_session(tmp_path)
    calls = {"create_deep_agent": 0}
    monkeypatch.delenv("MIMIC_API_KEY_REF_MIMIC_MISSING_KEY", raising=False)

    def fake_create_deep_agent(**_kwargs):
        calls["create_deep_agent"] += 1
        raise AssertionError("create_deep_agent should not be called without credentials")

    monkeypatch.setitem(sys.modules, "openjiuwen", types.ModuleType("openjiuwen"))
    harness = types.ModuleType("openjiuwen.harness")
    harness.create_deep_agent = fake_create_deep_agent
    monkeypatch.setitem(sys.modules, "openjiuwen.harness", harness)

    report = analyze_video(
        session,
        make_config(
            session,
            {
                "modelConfig": {
                    "provider": "gemini",
                    "model": "gemini-2.5-flash",
                    "apiKeyRef": "MIMIC_MISSING_KEY",
                    "allowVideoUpload": True,
                    "allowContextUpload": True,
                }
            },
        ),
    )

    assert report.status == "failed"
    assert report.agent_mode == "deepagent"
    assert report.failure_stage == "agent"
    assert calls["create_deep_agent"] == 0
    assert "MIMIC_API_KEY_REF_MIMIC_MISSING_KEY" in (report.error_message or "")
    assert not (session / "task-model.json").exists()


def test_invalid_agent_output_degrades_to_deterministic_preview(tmp_path: Path) -> None:
    session = make_session(tmp_path)

    class InvalidAgent:
        def invoke(self, _request):
            return "自然语言总结，不是 JSON"

    report = analyze_video(session, make_config(session), deep_agent=InvalidAgent())

    assert report.status == "failed"
    assert report.agent_mode == "deepagent"
    assert report.failure_stage == "agent"
    assert "unsupported task model output" in (report.error_message or "")
    assert not (session / "task-model.json").exists()


def test_deep_agent_timeout_degrades_to_deterministic_preview(tmp_path: Path) -> None:
    session = make_session(tmp_path)

    class SlowAgent:
        def invoke(self, _request):
            time.sleep(1.0)
            raise AssertionError("timed-out Agent result should not be used")

    started = time.monotonic()
    report = analyze_video(
        session,
        make_config(session, {"modelConfig": {"agentTimeoutSeconds": 0.05}}),
        deep_agent=SlowAgent(),
    )
    elapsed = time.monotonic() - started

    assert elapsed < 0.8
    assert report.status == "failed"
    assert report.agent_mode == "deepagent"
    assert report.failure_stage == "agent"
    assert "timed out after 0.05 seconds" in (report.error_message or "")
    assert not (session / "task-model.json").exists()


def test_deep_agent_analysis_emits_readable_progress_events(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    events: list[dict] = []

    class AgentFirstFake:
        def invoke(self, _request):
            return {
                "traceEvents": [
                    {
                        "id": "trace-agent-1",
                        "timestampMs": 100,
                        "kind": "video-frame",
                        "summary": "打开网页并收集资料",
                        "evidence": [{"source": "video", "summary": "frame"}],
                        "sensitivity": "normal",
                    }
                ],
                "toolsInvoked": ["extract_keyframes", "build_trace"],
                "degradations": [],
                "artifacts": {"tracePath": "trace.json"},
                "taskModel": {
                    "id": "task-streamed",
                    "goal": "把浏览器资料整理成周报",
                    "inputs": ["video"],
                    "outputs": ["workflow"],
                    "preconditions": ["authorized"],
                    "keyActions": ["打开网页并收集资料"],
                    "workflow": [
                        {
                            "stepId": "workflow-1",
                            "title": "打开网页并收集资料",
                            "intent": "理解演示动作",
                            "evidenceRefs": ["trace-agent-1"],
                        }
                    ],
                    "ignoredActions": [],
                    "risks": [],
                    "evidence": ["trace-agent-1"],
                    "confidence": 0.83,
                },
            }

    report = analyze_video(
        session,
        make_config(session),
        deep_agent=AgentFirstFake(),
        event_sink=events.append,
    )

    assert report.status == "succeeded"
    assert [event["type"] for event in events] == [
        "agent.started",
        "agent.invoking",
        "task.draft",
        "agent.finished",
    ]
    assert events[0]["label"] == "开始分析"
    assert events[2]["message"] == "识别到 1 个关键动作，当前置信度 0.83。"


def test_video_path_must_stay_inside_session(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    outside = tmp_path / "outside.mov"
    outside.write_bytes(b"outside")

    report = analyze_video(session, make_config(session, {"videoPath": str(outside)}))

    assert report.status == "failed"
    assert report.failure_stage == "tools"
    assert "managed session" in (report.error_message or "")


def test_missing_ffmpeg_or_ocr_degrades_without_blocking(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    session = make_session(tmp_path)
    monkeypatch.setenv("PATH", "")

    report = analyze_video(session, make_preview_config(session))

    assert report.status == "succeeded"
    assert report.degradations
    ocr = json.loads((session / "ocr-report.json").read_text(encoding="utf-8"))
    assert ocr["status"] == "degraded"
    assert "tesseract unavailable" in ocr["reason"]


def test_tool_registry_exposes_callable_agent_tools() -> None:
    tools = get_video_analysis_tools()

    assert set(tools) == {
        "extract_keyframes",
        "run_ocr",
        "read_context_events",
        "understand_video",
        "build_trace",
    }
    assert all(callable(tool) for tool in tools.values())


def test_fake_ocr_adapter_writes_succeeded_report_and_trace_evidence(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    keyframes = session / "keyframes"
    keyframes.mkdir()
    (keyframes / "frame-000001.png").write_bytes(b"png")

    report = analyze_video(
        session,
        make_preview_config(
            session,
            {
                "ocrItems": [
                    {
                        "id": "ocr-1",
                        "timestampMs": 0,
                        "frameId": "kf-000001",
                        "text": "Visible report title",
                        "confidence": 0.91,
                    }
                ]
            },
        ),
    )

    assert report.status == "succeeded"
    ocr = json.loads((session / "ocr-report.json").read_text(encoding="utf-8"))
    assert ocr["status"] == "succeeded"
    assert ocr["items"][0]["text"] == "Visible report title"
    trace_text = (session / "trace.json").read_text(encoding="utf-8")
    assert "Visible report title" in trace_text


def test_cli_writes_failed_report_for_path_violation(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    outside = tmp_path / "outside.mov"
    outside.write_bytes(b"outside")
    config_path = session / "analysis-config.json"
    report_path = session / "video-analysis-report.json"
    write_json(config_path, make_config(session, {"videoPath": str(outside)}))

    env = os.environ.copy()
    python_path = str(Path(__file__).parents[2] / "python")
    env["PYTHONPATH"] = (
        python_path
        if not env.get("PYTHONPATH")
        else os.pathsep.join([python_path, env["PYTHONPATH"]])
    )
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "mimic_core.video_analysis.agent",
            "--session-dir",
            str(session),
            "--config-path",
            str(config_path),
            "--report-path",
            str(report_path),
        ],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )

    assert result.returncode != 0
    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["status"] == "failed"
    assert report["failureStage"] == "tools"


def test_package_cli_dispatches_analyze_video(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    config_path = session / "analysis-config.json"
    report_path = session / "video-analysis-report.json"
    write_json(
        config_path,
        {
            "sessionId": "session-001",
            "videoPath": str(session / "source-video.mov"),
            "videoSourceKind": "recording",
            "runtimeMode": "deterministic-preview",
            "goalDescription": "通过 package cli 分析视频",
            "modelConfig": {
                "allowVideoUpload": True,
                "allowContextUpload": False,
                "frameSampleRate": 1,
                "maxVideoSeconds": 10,
                "contextEvents": [
                    {
                        "id": "ctx-hidden",
                        "timestampMs": 2,
                        "source": "browser-url",
                        "summary": "URL：https://hidden.example",
                        "payload": {},
                        "sensitivity": "normal",
                    }
                ],
            },
        },
    )

    env = os.environ.copy()
    python_path = str(Path(__file__).parents[2] / "python")
    env["PYTHONPATH"] = (
        python_path
        if not env.get("PYTHONPATH")
        else os.pathsep.join([python_path, env["PYTHONPATH"]])
    )
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "mimic_core",
            "analyze-video",
            "--session-dir",
            str(session),
            "--config-path",
            str(config_path),
            "--report-path",
            str(report_path),
        ],
        check=False,
        capture_output=True,
        text=True,
        env=env,
    )

    assert result.returncode == 0
    task = json.loads((session / "task-model.json").read_text(encoding="utf-8"))
    assert task["goal"] == "通过 package cli 分析视频"
    trace_text = (session / "trace.json").read_text(encoding="utf-8")
    assert "hidden.example" not in trace_text
