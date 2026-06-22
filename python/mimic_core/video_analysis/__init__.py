from .tools import VIDEO_TOOL_REGISTRY

__all__ = ["VIDEO_TOOL_REGISTRY", "analyze_video"]


def analyze_video(*args, **kwargs):  # noqa: ANN002, ANN003
    from .agent import analyze_video as _analyze_video

    return _analyze_video(*args, **kwargs)
