from __future__ import annotations

import queue
import threading
from collections.abc import Callable
from typing import TypeVar


T = TypeVar("T")


class MimicTimeoutError(TimeoutError):
    pass


def coerce_timeout_seconds(value: object, *, default: float | None = None) -> float | None:
    if value in (None, ""):
        return default
    try:
        timeout = float(value)
    except (TypeError, ValueError):
        return default
    if timeout <= 0:
        return default
    return min(timeout, 3600.0)


def run_with_timeout(
    callback: Callable[[], T],
    *,
    timeout_seconds: float | None,
    label: str,
) -> T:
    if timeout_seconds is None:
        return callback()

    results: queue.Queue[tuple[str, T | BaseException]] = queue.Queue(maxsize=1)

    def target() -> None:
        try:
            results.put(("ok", callback()), block=False)
        except BaseException as exc:  # noqa: BLE001 - re-raised in caller thread
            results.put(("error", exc), block=False)

    thread = threading.Thread(target=target, name=f"mimic-{label}-timeout", daemon=True)
    thread.start()
    try:
        status, value = results.get(timeout=timeout_seconds)
    except queue.Empty as exc:
        raise MimicTimeoutError(f"{label} timed out after {timeout_seconds:g} seconds") from exc
    if status == "error":
        raise value
    return value  # type: ignore[return-value]
