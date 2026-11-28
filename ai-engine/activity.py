# Path: ai-engine/activity.py
"""What the receptionist has been doing, for the live activity feed on the dashboard.

Kept in memory, so it starts empty after a restart. It never holds phone numbers
beyond the last four digits, or the text of anyone's messages.
"""
import threading
import uuid
from collections import deque
from datetime import date, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
BOOT_ID = uuid.uuid4().hex[:8]  # lets the dashboard notice a restart

_lock = threading.Lock()
_events: deque = deque(maxlen=120)
_next_id = 1


def short_name(name: str) -> str:
    """"Priya Verma" becomes "Priya V." on the public feed."""
    parts = str(name or "").split()
    if not parts:
        return "a patient"
    return parts[0] if len(parts) == 1 else f"{parts[0]} {parts[-1][0]}."


def short_day(value: "date | str") -> str:
    """A date as "Mon 30 Nov". Text that is not a YYYY-MM-DD date comes back unchanged."""
    if isinstance(value, str):
        try:
            value = datetime.strptime(value.strip(), "%Y-%m-%d").date()
        except ValueError:
            return value
    return f"{value:%a} {value.day} {value:%b}"


def record(kind: str, channel: str, title: str, detail: str = "", ok: bool = True, ms: int | None = None) -> None:
    global _next_id
    with _lock:
        _events.append({
            "id": _next_id,
            "at": datetime.now(IST).isoformat(timespec="seconds"),
            "channel": channel,
            "kind": kind,
            "title": title,
            "detail": detail,
            "ok": ok,
            "ms": ms,
        })
        _next_id += 1


def recent(limit: int = 40) -> list[dict]:
    """Newest first."""
    with _lock:
        return list(_events)[::-1][:limit]
