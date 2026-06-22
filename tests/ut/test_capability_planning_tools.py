from __future__ import annotations

import io
import time

import pytest

from mimic_core.timeouts import MimicTimeoutError
from mimic_core.capability_planning import tools


class FakeResponse:
    def __init__(
        self,
        body: bytes,
        *,
        url: str = "https://example.com/tool",
        headers: dict[str, str] | None = None,
        status: int = 200,
    ) -> None:
        self._body = io.BytesIO(body)
        self.url = url
        self.headers = headers or {}
        self.status = status

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *args: object) -> None:
        return None

    def read(self, size: int = -1) -> bytes:
        return self._body.read(size)


def test_fetch_capability_page_requires_authorization() -> None:
    result = tools.fetch_capability_page("https://example.com/tool")

    assert result["status"] == "not_authorized"
    assert result["url"] == "https://example.com/tool"


def test_web_search_capabilities_parses_authorized_results(monkeypatch) -> None:
    html = (
        b'<a class="result__a" href="https://example.com/tool">Useful Tool</a>'
        b'<a class="result__a" href="https://example.com/other">Other Tool</a>'
    )

    def fake_urlopen(request, timeout):
        assert request.full_url.startswith("https://html.duckduckgo.com/html/?q=browser+tool")
        return FakeResponse(html, url=request.full_url, headers={"content-type": "text/html"})

    monkeypatch.setattr(tools.urllib.request, "urlopen", fake_urlopen)

    result = tools.web_search_capabilities("browser tool", authorized=True, limit=1)

    assert result["status"] == "ok"
    assert result["results"] == [{"title": "Useful Tool", "url": "https://example.com/tool"}]


def test_web_search_capabilities_accepts_scoped_authorization_env(monkeypatch) -> None:
    html = b'<a class="result__a" href="https://example.com/tool">Useful Tool</a>'

    def fake_urlopen(request, timeout):
        assert request.full_url.startswith("https://html.duckduckgo.com/html/?q=browser+tool")
        return FakeResponse(html, url=request.full_url, headers={"content-type": "text/html"})

    monkeypatch.setenv("MIMIC_CAPABILITY_NETWORK_AUTHORIZED", "1")
    monkeypatch.setattr(tools.urllib.request, "urlopen", fake_urlopen)

    result = tools.web_search_capabilities("browser tool", limit=1)

    assert result["status"] == "ok"
    assert result["results"] == [{"title": "Useful Tool", "url": "https://example.com/tool"}]


def test_fetch_capability_page_rejects_unsafe_url() -> None:
    result = tools.fetch_capability_page("file:///etc/passwd", authorized=True)

    assert result["status"] == "rejected"
    assert "http/https" in result["reason"]


def test_fetch_capability_page_respects_allowed_domains() -> None:
    result = tools.fetch_capability_page(
        "https://untrusted.example/tool",
        authorized=True,
        allowed_domains=["trusted.example"],
    )

    assert result["status"] == "rejected"
    assert "allowed domains" in result["reason"]


def test_fetch_capability_page_returns_sanitized_bounded_preview(monkeypatch) -> None:
    html = (
        b"<html><head><title>Useful Tool</title>"
        b"<meta name='description' content='Install docs'></head>"
        b"<body>token=SECRET123 " + (b"A" * 80) + b"</body></html>"
    )

    def fake_urlopen(request, timeout):
        assert timeout == 3.0
        assert request.full_url == "https://example.com/tool"
        return FakeResponse(
            html,
            headers={"content-type": "text/html; charset=utf-8"},
        )

    monkeypatch.setattr(tools.urllib.request, "urlopen", fake_urlopen)

    result = tools.fetch_capability_page(
        "https://example.com/tool",
        authorized=True,
        max_bytes=128,
        timeout_seconds=3.0,
    )

    assert result["status"] == "ok"
    assert result["title"] == "Useful Tool"
    assert result["truncated"] is True
    assert "SECRET123" not in result["textPreview"]
    assert "[REDACTED]" in result["textPreview"]


def test_fetch_capability_page_rejects_large_content_length(monkeypatch) -> None:
    def fake_urlopen(request, timeout):
        return FakeResponse(
            b"",
            headers={"content-length": str(tools.MAX_FETCH_BYTES + 1)},
        )

    monkeypatch.setattr(tools.urllib.request, "urlopen", fake_urlopen)

    result = tools.fetch_capability_page("https://example.com/huge", authorized=True)

    assert result["status"] == "rejected"
    assert "too large" in result["reason"]


def test_github_download_metadata_requires_authorization() -> None:
    result = tools.github_download_metadata("openai/codex")

    assert result["status"] == "not_authorized"
    assert result["repo"] == "openai/codex"


def test_github_download_metadata_fetches_minimal_public_metadata(monkeypatch) -> None:
    payload = (
        b'{"full_name":"owner/repo","html_url":"https://github.com/owner/repo",'
        b'"description":"token=SECRET123","stargazers_count":42,'
        b'"forks_count":7,"default_branch":"main","license":{"spdx_id":"MIT"},'
        b'"updated_at":"2026-01-01T00:00:00Z"}'
    )

    def fake_urlopen(request, timeout):
        assert request.full_url == "https://api.github.com/repos/owner/repo"
        assert timeout == 2.5
        return FakeResponse(payload, headers={"content-type": "application/json"})

    monkeypatch.setattr(tools.urllib.request, "urlopen", fake_urlopen)

    result = tools.github_download_metadata(
        "https://github.com/owner/repo",
        authorized=True,
        timeout_seconds=2.5,
    )

    assert result["status"] == "ok"
    assert result["metadata"] == {
        "fullName": "owner/repo",
        "htmlUrl": "https://github.com/owner/repo",
        "description": "token=[REDACTED]",
        "stars": 42,
        "forks": 7,
        "defaultBranch": "main",
        "license": "MIT",
        "updatedAt": "2026-01-01T00:00:00Z",
    }


def test_browser_inspect_url_reports_unavailable_without_bridge() -> None:
    result = tools.browser_inspect_url("https://example.com", authorized=True)

    assert result["status"] == "unavailable"
    assert "browser bridge" in result["reason"]


def test_registered_capability_tool_timeout_returns_to_caller(monkeypatch) -> None:
    def slow_reference():
        time.sleep(1.0)
        return {}

    monkeypatch.setattr(tools, "load_skill_creator_reference", slow_reference)

    registry = tools.get_capability_planning_tools(default_timeout_seconds=0.05)
    started = time.monotonic()
    with pytest.raises(MimicTimeoutError, match="capability-tool-slow_reference timed out after 0.05 seconds"):
        registry["load_skill_creator_reference"]()
    elapsed = time.monotonic() - started

    assert elapsed < 0.8
