from __future__ import annotations

import sys

from . import __version__
from .capability_execution import main as acquire_capability_main
from .generate_skill import main as generate_skill_main
from .plan_capabilities import main as plan_capabilities_main
from .video_analysis.agent import main as video_analysis_main


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in {"--help", "-h"}:
        print("Usage: python -m mimic_core <analyze-video|plan-capabilities|acquire-capability|generate-skill|--version> [args...]")
        return 0
    command = args.pop(0)
    if command == "--version":
        print(__version__)
        return 0
    if command == "analyze-video":
        return video_analysis_main(args)
    if command == "plan-capabilities":
        return plan_capabilities_main(args)
    if command == "acquire-capability":
        return acquire_capability_main(args)
    if command == "generate-skill":
        return generate_skill_main(args)
    print(f"Unknown mimic_core command: {command}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
