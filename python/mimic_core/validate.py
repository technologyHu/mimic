from __future__ import annotations

import re
from pathlib import Path

from .schemas import ValidationCheck


SKILL_NAME_PATTERN = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
AUXILIARY_DOCS = {
    "README.md",
    "README",
    "INSTALLATION_GUIDE.md",
    "INSTALLATION_GUIDE",
    "QUICK_REFERENCE.md",
    "QUICK_REFERENCE",
    "CHANGELOG.md",
    "CHANGELOG",
    "安装指南.md",
    "安装指南",
    "自述文件.md",
    "自述文件",
    "变更日志.md",
    "变更日志",
    "快速参考.md",
    "快速参考",
}


def validate_skill_package(package_dir: Path | str) -> list[ValidationCheck]:
    root = Path(package_dir)
    checks = [
        _check_skill_file(root),
        _check_frontmatter(root),
        _check_paths(root),
        _check_required_references(root),
        _check_auxiliary_docs(root),
    ]
    return checks


def _check_skill_file(root: Path) -> ValidationCheck:
    if (root / "SKILL.md").is_file():
        return _passed("skill_file", "SKILL.md exists")
    return _failed("skill_file", "SKILL.md is missing")


def _check_frontmatter(root: Path) -> ValidationCheck:
    skill_path = root / "SKILL.md"
    if not skill_path.exists():
        return _failed("skill_frontmatter", "SKILL.md is missing")

    frontmatter = _parse_frontmatter(skill_path.read_text(encoding="utf-8"))
    name = frontmatter.get("name", "")
    description = frontmatter.get("description", "")
    if not name or not description:
        return _failed("skill_frontmatter", "SKILL.md frontmatter must include name and description")
    if not SKILL_NAME_PATTERN.match(name):
        return _failed("skill_frontmatter", "skill name must be lowercase digits hyphens and under 64 chars")
    if root.name != name:
        return _failed("skill_frontmatter", "skill directory name must match SKILL.md frontmatter name")
    return _passed("skill_frontmatter", "SKILL.md frontmatter includes valid name and description")


def _check_paths(root: Path) -> ValidationCheck:
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        relative = path.relative_to(root)
        if path.resolve().is_relative_to(root.resolve()) and _safe_relative(relative.as_posix()):
            continue
        return _failed("safe_paths", f"unsafe file path: {relative}")
    return _passed("safe_paths", "all package paths are safe relative paths")


def _check_required_references(root: Path) -> ValidationCheck:
    missing = [
        path
        for path in ["references/task-model.json", "references/capability-plan.json"]
        if not (root / path).is_file()
    ]
    if missing:
        return _failed("required_references", f"missing required references: {', '.join(missing)}")
    return _passed("required_references", "required task model and capability plan references exist")


def _check_auxiliary_docs(root: Path) -> ValidationCheck:
    present = sorted(
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_file() and path.name.lower() in {name.lower() for name in AUXILIARY_DOCS}
    )
    if present:
        return _failed("no_auxiliary_docs", f"auxiliary docs are not allowed: {', '.join(present)}")
    return _passed("no_auxiliary_docs", "no auxiliary README/install/changelog docs were generated")


def _parse_frontmatter(content: str) -> dict[str, str]:
    if not content.startswith("---\n"):
        return {}
    end = content.find("\n---", 4)
    if end == -1:
        return {}
    fields: dict[str, str] = {}
    for line in content[4:end].splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        fields[key.strip()] = value.strip().strip("\"'")
    return fields


def _safe_relative(path: str) -> bool:
    if not path or path.startswith("/") or "\\" in path:
        return False
    return all(segment and segment not in {".", ".."} for segment in path.split("/"))


def _passed(name: str, message: str) -> ValidationCheck:
    return ValidationCheck(name=name, status="passed", message=message)


def _failed(name: str, message: str) -> ValidationCheck:
    return ValidationCheck(name=name, status="failed", message=message)
