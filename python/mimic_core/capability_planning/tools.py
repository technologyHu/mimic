from __future__ import annotations

import json
import os
import re
import shutil
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from ipaddress import ip_address
from pathlib import Path
from typing import Any, Callable

from mimic_core.schemas import DiscoveredCapabilityResource
from mimic_core.timeouts import run_with_timeout

MAX_SUMMARY_BYTES = 4096
MAX_MANIFEST_BYTES = 64 * 1024
MAX_FETCH_BYTES = 128 * 1024
DEFAULT_TIMEOUT_SECONDS = 5.0
NETWORK_AUTH_ENV = "MIMIC_CAPABILITY_NETWORK_AUTHORIZED"


def get_capability_planning_tools(
    *,
    default_timeout_seconds: float | None = None,
) -> dict[str, Callable[..., Any]]:
    return {
        "scan_local_cli_tools": _with_default_timeout(scan_local_cli_tools, default_timeout_seconds),
        "scan_project_manifests": _with_default_timeout(scan_project_manifests, default_timeout_seconds),
        "scan_skill_roots": _with_default_timeout(scan_skill_roots, default_timeout_seconds),
        "scan_mcp_configs": _with_default_timeout(scan_mcp_configs, default_timeout_seconds),
        "web_search_capabilities": _with_default_timeout(web_search_capabilities, default_timeout_seconds),
        "fetch_capability_page": _with_default_timeout(fetch_capability_page, default_timeout_seconds),
        "github_search_repositories": _with_default_timeout(github_search_repositories, default_timeout_seconds),
        "github_download_metadata": _with_default_timeout(github_download_metadata, default_timeout_seconds),
        "browser_inspect_url": _with_default_timeout(browser_inspect_url, default_timeout_seconds),
        "load_skill_creator_reference": _with_default_timeout(load_skill_creator_reference, default_timeout_seconds),
    }


def _with_default_timeout(
    callback: Callable[..., Any],
    timeout_seconds: float | None,
) -> Callable[..., Any]:
    if timeout_seconds is None:
        return callback

    def wrapped(*args: Any, **kwargs: Any) -> Any:
        if callback in {
            web_search_capabilities,
            fetch_capability_page,
            github_search_repositories,
            github_download_metadata,
        }:
            kwargs.setdefault("timeout_seconds", timeout_seconds)
        return run_with_timeout(
            lambda: callback(*args, **kwargs),
            timeout_seconds=timeout_seconds,
            label=f"capability-tool-{callback.__name__}",
        )

    return wrapped


def scan_local_cli_tools(
    allowed_path_entries: list[str] | None = None,
    tool_names: list[str] | None = None,
) -> list[dict[str, Any]]:
    names = tool_names or ["python", "python3", "node", "npm", "git", "uv", "cargo"]
    entries = [Path(entry).expanduser() for entry in allowed_path_entries or []]
    resources: list[dict[str, Any]] = []
    for name in names:
        found = _which_in_entries(name, entries)
        if found is None:
            continue
        resources.append(
            _resource(
                name=name,
                kind="cli",
                source=f"PATH:{found}",
                version="unknown",
                trust_level="high",
                verification=f"{name} exists in an allowed PATH entry.",
                risks=["Local binary trust depends on the managed machine state."],
            )
        )
    return resources


def scan_project_manifests(project_dir: str | None = None) -> list[dict[str, Any]]:
    if not project_dir:
        return []
    root = Path(project_dir).expanduser()
    if not _safe_existing_dir(root):
        return []
    manifest_names = ["pyproject.toml", "package.json", "Cargo.toml"]
    resources: list[dict[str, Any]] = []
    for name in manifest_names:
        path = root / name
        if not _safe_small_file(path, MAX_MANIFEST_BYTES):
            continue
        summary = _read_preview(path)
        resources.append(
            _resource(
                name=name,
                kind="sdk",
                source=f"manifest:{path}",
                version="project",
                trust_level="medium",
                verification=f"Read project manifest {name} within size and symlink limits.",
                risks=["Project dependencies still require verification before execution."],
                summary=summary,
            )
        )
    return resources


def scan_skill_roots(skill_roots: list[str] | None = None) -> list[dict[str, Any]]:
    resources: list[dict[str, Any]] = []
    for root_text in skill_roots or []:
        root = Path(root_text).expanduser()
        if not _safe_existing_dir(root):
            continue
        for skill_md in sorted(root.glob("*/SKILL.md"))[:50]:
            if not _safe_small_file(skill_md, MAX_SUMMARY_BYTES):
                continue
            name = skill_md.parent.name
            summary = _read_preview(skill_md)
            resources.append(
                _resource(
                    name=name,
                    kind="skill",
                    source=f"skill:{skill_md.parent}",
                    version="local",
                    trust_level="high",
                    verification="SKILL.md exists and was read within size and symlink limits.",
                    risks=["Skill behavior should be reviewed before installation or execution."],
                    summary=summary,
                )
            )
    return resources


def scan_mcp_configs(mcp_config_roots: list[str] | None = None) -> list[dict[str, Any]]:
    resources: list[dict[str, Any]] = []
    for root_text in mcp_config_roots or []:
        root = Path(root_text).expanduser()
        if not _safe_existing_dir(root):
            continue
        for config_path in sorted(root.glob("*.json"))[:50]:
            if not _safe_small_file(config_path, MAX_MANIFEST_BYTES):
                continue
            resources.append(
                _resource(
                    name=config_path.stem,
                    kind="mcp",
                    source=f"mcp:{config_path}",
                    version="config",
                    trust_level="medium",
                    verification="MCP config was discovered inside an allowed root.",
                    risks=["MCP server permissions must be reviewed before use."],
                    summary=_read_preview(config_path),
                )
            )
    return resources


def web_search_capabilities(
    query: str,
    limit: int = 5,
    *,
    authorized: bool = False,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_FETCH_BYTES,
) -> dict[str, Any]:
    if not _network_authorized(authorized):
        return _not_authorized("web search", query=query, limit=limit)
    bounded_limit = max(1, min(limit, 10))
    search_url = "https://html.duckduckgo.com/html/?" + urllib.parse.urlencode({"q": query})
    validation = _validate_http_url(search_url, allowed_domains=["html.duckduckgo.com"])
    if validation is not None:
        return {"status": "rejected", "query": query, "limit": bounded_limit, "reason": validation}
    try:
        body, headers, final_url, status = _read_url(
            search_url,
            timeout_seconds=timeout_seconds,
            max_bytes=max_bytes,
        )
    except ValueError as exc:
        return {"status": "rejected", "query": query, "limit": bounded_limit, "reason": str(exc)}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"status": "error", "query": query, "limit": bounded_limit, "reason": _sanitize_text(str(exc))}
    raw_html = _decode_body(body, headers)
    results = _parse_duckduckgo_results(raw_html, bounded_limit)
    return {
        "status": "ok",
        "query": query,
        "limit": bounded_limit,
        "results": results,
        "finalUrl": final_url,
        "httpStatus": status,
        "truncated": len(body) > max_bytes,
    }


def fetch_capability_page(
    url: str,
    *,
    authorized: bool = False,
    allowed_domains: list[str] | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_FETCH_BYTES,
) -> dict[str, Any]:
    if not _network_authorized(authorized):
        return _not_authorized("URL fetch", url=url)
    return _fetch_text_url(
        url,
        timeout_seconds=timeout_seconds,
        max_bytes=max_bytes,
        allowed_domains=allowed_domains,
    )


def github_search_repositories(
    query: str,
    limit: int = 5,
    *,
    authorized: bool = False,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_FETCH_BYTES,
) -> dict[str, Any]:
    if not _network_authorized(authorized):
        return _not_authorized("GitHub repository search", query=query, limit=limit)
    bounded_limit = max(1, min(limit, 10))
    search_url = "https://api.github.com/search/repositories?" + urllib.parse.urlencode(
        {"q": query, "per_page": bounded_limit}
    )
    fetched = _fetch_json_url(
        search_url,
        timeout_seconds=timeout_seconds,
        max_bytes=max_bytes,
        allowed_domains=["api.github.com"],
    )
    if fetched["status"] != "ok":
        fetched.update({"query": query, "limit": bounded_limit})
        return fetched
    items = fetched.get("json", {}).get("items", [])[:bounded_limit]
    results = [_minimal_github_metadata(item) for item in items if isinstance(item, dict)]
    return {"status": "ok", "query": query, "limit": bounded_limit, "results": results}


def github_download_metadata(
    repo: str,
    ref_or_release: str | None = None,
    *,
    authorized: bool = False,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_FETCH_BYTES,
) -> dict[str, Any]:
    if not _network_authorized(authorized):
        return _not_authorized("GitHub metadata fetch", repo=repo, refOrRelease=ref_or_release)
    parsed = _parse_github_repo(repo)
    if parsed is None:
        return {"status": "rejected", "repo": repo, "reason": "Expected GitHub repo as owner/name or github.com URL."}
    owner, name = parsed
    api_url = f"https://api.github.com/repos/{owner}/{name}"
    fetched = _fetch_json_url(
        api_url,
        timeout_seconds=timeout_seconds,
        max_bytes=max_bytes,
        allowed_domains=["api.github.com"],
    )
    if fetched["status"] != "ok":
        fetched.update({"repo": f"{owner}/{name}", "refOrRelease": ref_or_release})
        return fetched
    return {
        "status": "ok",
        "repo": f"{owner}/{name}",
        "refOrRelease": ref_or_release,
        "metadata": _minimal_github_metadata(fetched["json"]),
        "note": "Metadata only; repository contents, releases, and archives are not downloaded here.",
    }


def browser_inspect_url(
    url: str,
    goal: str | None = None,
    *,
    authorized: bool = False,
) -> dict[str, Any]:
    if not _network_authorized(authorized):
        return _not_authorized("browser inspection", url=url, goal=goal)
    validation = _validate_http_url(url, allowed_domains=None)
    if validation is not None:
        return {"status": "rejected", "url": url, "goal": goal, "reason": validation}
    return {
        "status": "unavailable",
        "url": url,
        "goal": goal,
        "reason": "No browser bridge is connected to Python capability planning; provide a browser bridge/tool host to inspect pages.",
    }


def load_skill_creator_reference() -> dict[str, Any]:
    return {
        "source": "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md",
        "summary": [
            "Define a clear skill trigger and scope.",
            "Create SKILL.md with concise instructions.",
            "Add scripts/references/assets only when useful.",
            "Include verification guidance for generated skills.",
        ],
    }


def normalize_resource(raw: dict[str, Any]) -> dict[str, Any]:
    return DiscoveredCapabilityResource.model_validate(raw).model_dump(by_alias=True)


def _which_in_entries(name: str, entries: list[Path]) -> Path | None:
    for entry in entries:
        candidate = entry / name
        if candidate.exists() and candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    fallback = shutil.which(name)
    if fallback and any(str(fallback).startswith(str(entry)) for entry in entries):
        return Path(fallback)
    return None


def _resource(
    *,
    name: str,
    kind: str,
    source: str,
    version: str,
    trust_level: str,
    verification: str,
    risks: list[str] | None = None,
    summary: str | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "name": name,
        "kind": kind,
        "source": source,
        "version": version,
        "trustLevel": trust_level,
        "permissionNeeds": [],
        "risks": risks or [],
        "authorizationState": "not_required",
        "verification": verification,
    }
    if summary:
        payload["summary"] = summary
    return normalize_resource(payload)


def _safe_existing_dir(path: Path) -> bool:
    return path.exists() and path.is_dir() and not path.is_symlink()


def _safe_small_file(path: Path, max_bytes: int) -> bool:
    return path.exists() and path.is_file() and not path.is_symlink() and path.stat().st_size <= max_bytes


def _read_preview(path: Path) -> str:
    data = path.read_bytes()[:MAX_SUMMARY_BYTES]
    try:
        if path.suffix == ".json":
            parsed = json.loads(data.decode("utf-8"))
            return json.dumps(parsed, ensure_ascii=False)[:MAX_SUMMARY_BYTES]
    except Exception:
        pass
    return data.decode("utf-8", errors="replace")[:MAX_SUMMARY_BYTES]


def _network_authorized(authorized: bool) -> bool:
    return authorized or os.environ.get(NETWORK_AUTH_ENV, "").lower() in {"1", "true", "yes"}


def _not_authorized(action: str, **payload: Any) -> dict[str, Any]:
    return {
        "status": "not_authorized",
        **payload,
        "reason": f"{action} requires explicit tool authorization or {NETWORK_AUTH_ENV}=1.",
    }


def _fetch_text_url(
    url: str,
    *,
    timeout_seconds: float,
    max_bytes: int,
    allowed_domains: list[str] | None,
) -> dict[str, Any]:
    validation = _validate_http_url(url, allowed_domains=allowed_domains)
    if validation is not None:
        return {"status": "rejected", "url": url, "reason": validation}
    try:
        body, headers, final_url, status = _read_url(url, timeout_seconds=timeout_seconds, max_bytes=max_bytes)
    except ValueError as exc:
        return {"status": "rejected", "url": url, "reason": str(exc)}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"status": "error", "url": url, "reason": _sanitize_text(str(exc))}
    parser = _HTMLSummaryParser()
    text = _decode_body(body, headers)
    content_type = headers.get("content-type", "")
    if "html" in content_type.lower() or "<html" in text[:512].lower():
        parser.feed(text)
        preview = parser.text()
        title = parser.title
        description = parser.description
    else:
        preview = text
        title = None
        description = None
    return {
        "status": "ok",
        "url": url,
        "finalUrl": final_url,
        "httpStatus": status,
        "contentType": content_type,
        "title": _sanitize_text(title) if title else None,
        "description": _sanitize_text(description) if description else None,
        "textPreview": _sanitize_text(preview)[:max_bytes],
        "bytesRead": len(body),
        "truncated": len(body) > max_bytes,
    }


def _fetch_json_url(
    url: str,
    *,
    timeout_seconds: float,
    max_bytes: int,
    allowed_domains: list[str],
) -> dict[str, Any]:
    fetched = _fetch_text_url(
        url,
        timeout_seconds=timeout_seconds,
        max_bytes=max_bytes,
        allowed_domains=allowed_domains,
    )
    if fetched["status"] != "ok":
        return fetched
    try:
        fetched["json"] = json.loads(fetched["textPreview"])
    except json.JSONDecodeError as exc:
        return {"status": "error", "url": url, "reason": f"Response was not valid JSON: {exc.msg}"}
    return fetched


def _read_url(url: str, *, timeout_seconds: float, max_bytes: int) -> tuple[bytes, dict[str, str], str, int | None]:
    request = urllib.request.Request(url, headers={"User-Agent": "MimicCapabilityPlanner/1.0"})
    with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
        headers = {key.lower(): value for key, value in dict(response.headers).items()}
        content_length = headers.get("content-length")
        if content_length and int(content_length) > max_bytes:
            raise ValueError(f"Response is too large: content-length {content_length} exceeds {max_bytes} bytes.")
        body = response.read(max_bytes + 1)
        final_url = getattr(response, "url", url)
        status = getattr(response, "status", None)
    return body, headers, final_url, status


def _validate_http_url(url: str, *, allowed_domains: list[str] | None) -> str | None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        return "Only http/https URLs are allowed."
    if not parsed.hostname:
        return "URL must include a hostname."
    if parsed.username or parsed.password:
        return "URLs with embedded credentials are not allowed."
    hostname = parsed.hostname.lower().rstrip(".")
    if hostname in {"localhost", "localhost.localdomain"}:
        return "Localhost URLs are not allowed for capability planning network tools."
    try:
        address = ip_address(hostname)
    except ValueError:
        address = None
    if address and (address.is_private or address.is_loopback or address.is_link_local or address.is_reserved):
        return "Private, loopback, link-local, and reserved IP URLs are not allowed."
    if allowed_domains and not any(_host_matches(hostname, domain) for domain in allowed_domains):
        return "URL hostname is outside the allowed domains."
    return None


def _host_matches(hostname: str, domain: str) -> bool:
    normalized = domain.lower().rstrip(".")
    return hostname == normalized or hostname.endswith(f".{normalized}")


def _decode_body(body: bytes, headers: dict[str, str]) -> str:
    content_type = headers.get("content-type", "")
    match = re.search(r"charset=([\w.-]+)", content_type, re.IGNORECASE)
    encoding = match.group(1) if match else "utf-8"
    try:
        return body.decode(encoding, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


def _sanitize_text(value: str) -> str:
    patterns = [
        r"(?i)(authorization:\s*bearer\s+)[^\s<]+",
        r"(?i)(bearer\s+)[^\s<]+",
        r"(?i)((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s<>&\"']+",
    ]
    sanitized = value
    for pattern in patterns:
        sanitized = re.sub(pattern, r"\1[REDACTED]", sanitized)
    return sanitized


def _parse_github_repo(repo: str) -> tuple[str, str] | None:
    candidate = repo.strip()
    if candidate.startswith(("https://", "http://")):
        parsed = urllib.parse.urlparse(candidate)
        if parsed.hostname not in {"github.com", "www.github.com"}:
            return None
        parts = [part for part in parsed.path.strip("/").split("/") if part]
    else:
        parts = [part for part in candidate.split("/") if part]
    if len(parts) < 2:
        return None
    owner, name = parts[0], parts[1].removesuffix(".git")
    if not re.fullmatch(r"[\w.-]+", owner) or not re.fullmatch(r"[\w.-]+", name):
        return None
    return owner, name


def _minimal_github_metadata(payload: dict[str, Any]) -> dict[str, Any]:
    license_payload = payload.get("license") if isinstance(payload.get("license"), dict) else {}
    return {
        "fullName": _sanitize_text(str(payload.get("full_name") or "")),
        "htmlUrl": _sanitize_text(str(payload.get("html_url") or "")),
        "description": _sanitize_text(str(payload.get("description") or "")),
        "stars": payload.get("stargazers_count"),
        "forks": payload.get("forks_count"),
        "defaultBranch": _sanitize_text(str(payload.get("default_branch") or "")),
        "license": _sanitize_text(str(license_payload.get("spdx_id") or "")),
        "updatedAt": _sanitize_text(str(payload.get("updated_at") or "")),
    }


def _parse_duckduckgo_results(text: str, limit: int) -> list[dict[str, str]]:
    results: list[dict[str, str]] = []
    for match in re.finditer(r'<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>(.*?)</a>', text, re.DOTALL):
        href = urllib.parse.unquote(match.group(1))
        title = re.sub(r"<[^>]+>", "", match.group(2))
        results.append({"title": _sanitize_text(title).strip(), "url": _sanitize_text(href).strip()})
        if len(results) >= limit:
            break
    return results


class _HTMLSummaryParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.title: str | None = None
        self.description: str | None = None
        self._in_title = False
        self._skip_depth = 0
        self._title_parts: list[str] = []
        self._text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "noscript"}:
            self._skip_depth += 1
        if tag == "title":
            self._in_title = True
        if tag == "meta":
            attr_map = {key.lower(): value or "" for key, value in attrs}
            if attr_map.get("name", "").lower() == "description":
                self.description = attr_map.get("content", "")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "noscript"} and self._skip_depth:
            self._skip_depth -= 1
        if tag == "title":
            self._in_title = False
            self.title = " ".join(self._title_parts).strip()

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_parts.append(data)
        if self._skip_depth == 0 and not self._in_title:
            stripped = data.strip()
            if stripped:
                self._text_parts.append(stripped)

    def text(self) -> str:
        return " ".join(self._text_parts)
