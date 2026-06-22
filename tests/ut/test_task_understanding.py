import json

import pytest

from mimic_core.task_understanding import (
    TaskUnderstandingError,
    build_video_analysis_request,
    parse_task_model_output,
)
from mimic_core.schemas import TraceEvent, VideoAnalysisInput
from mimic_core.video_analysis.agent import analyze_video


def make_session(tmp_path):
    session = tmp_path / "session"
    session.mkdir()
    (session / "source-video.mov").write_bytes(b"fixture video")
    return session


def make_config(session, overrides=None):
    config = {
        "sessionId": "session-001",
        "videoPath": str(session / "source-video.mov"),
        "videoSourceKind": "upload",
        "goalDescription": "整理资料",
        "allowVideoUpload": True,
        "allowContextUpload": True,
        "contextEvents": [],
    }
    if overrides:
        config.update(overrides)
    return config


def test_parse_task_model_output_repairs_markdown_json(tmp_path):
    raw = """```json
{"id":"task-1","goal":"整理资料","inputs":["trace"],"outputs":["workflow"],"preconditions":["authorized"],"keyActions":["整理"],"workflow":[{"stepId":"workflow-1","title":"整理","intent":"summarize","evidenceRefs":["trace-1"],"candidateAutomationSurface":"browser","requiresUserConfirmation":false}],"ignoredActions":[],"risks":[],"evidence":["trace-1"],"confidence":0.8}
```"""

    task = parse_task_model_output(raw)

    assert task.id == "task-1"
    assert task.workflow[0].step_id == "workflow-1"


def test_parse_task_model_output_rejects_missing_required_fields():
    with pytest.raises(TaskUnderstandingError, match="invalid-agent-output"):
        parse_task_model_output({"goal": "missing fields"})


def test_task_understanding_request_redacts_unauthorized_context(tmp_path):
    session = make_session(tmp_path)
    report = analyze_video(
        session,
        make_config(
            session,
            {
                "runtimeMode": "deterministic-preview",
                "allowContextUpload": False,
                "contextEvents": [
                    {
                        "id": "secret",
                        "timestampMs": 1,
                        "source": "clipboard",
                        "summary": "token=SECRET_VALUE",
                        "payload": {"text": "token=SECRET_VALUE"},
                        "sensitivity": "secret",
                    }
                ],
            },
        ),
    )
    assert report.status == "succeeded"

    input_model = VideoAnalysisInput.model_validate(
        make_config(session, {"allowContextUpload": False})
    )
    trace = [
        TraceEvent.model_validate(event)
        for event in json.loads((session / "trace.json").read_text(encoding="utf-8"))
    ]
    request = build_video_analysis_request(input_model, trace)

    serialized = json.dumps(request, ensure_ascii=False)
    assert "SECRET_VALUE" not in serialized
    assert "token=SECRET_VALUE" not in serialized
