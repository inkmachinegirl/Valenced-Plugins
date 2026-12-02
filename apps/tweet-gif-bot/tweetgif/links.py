"""Finding tweet links in text."""

from __future__ import annotations

import re
from dataclasses import dataclass

# x.com / twitter.com and the usual embed-fixer and mirror sites people paste.
_HOSTS = (
    r"twitter\.com|x\.com|vxtwitter\.com|fxtwitter\.com|fixupx\.com|fixvx\.com"
    r"|twittpr\.com|nitter\.net|xcancel\.com"
)
_LINK = re.compile(
    r"https?://(?:[\w-]+\.)?(?:" + _HOSTS + r")"
    r"/(?:(?P<user>\w{1,15})|i(?:/web)?)"
    r"/status(?:es)?/(?P<id>\d{1,20})"
    r"(?:/(?:photo|video)/(?P<index>[1-4]))?",
    re.IGNORECASE,
)
_SPOILER = re.compile(r"\|\|(.+?)\|\|", re.DOTALL)


@dataclass(frozen=True)
class TweetLink:
    id: str
    user: str | None = None
    #: 1-based media number from a /photo/N or /video/N link, else None (all media).
    index: int | None = None
    #: The link was inside ||spoiler bars||.
    spoiler: bool = False

    @property
    def url(self) -> str:
        return f"https://x.com/{self.user or 'i'}/status/{self.id}"


def find_links(text: str | None, limit: int = 4) -> list[TweetLink]:
    """Tweet links in [text], in order, without repeats, at most [limit]."""
    if not text:
        return []
    spoilers = [m.span(1) for m in _SPOILER.finditer(text)]
    found: list[TweetLink] = []
    seen: set[str] = set()
    for m in _LINK.finditer(text):
        tid = m.group("id")
        if tid in seen:
            continue
        seen.add(tid)
        index = int(m.group("index")) if m.group("index") else None
        hidden = any(a <= m.start() < b for a, b in spoilers)
        found.append(TweetLink(tid, m.group("user"), index, hidden))
        if len(found) >= limit:
            break
    return found


def parse_time(value: str | None) -> float | None:
    """'3', '3.5', '0:03', '1:02.5' -> seconds. Empty -> None. Raises ValueError otherwise."""
    if value is None or not str(value).strip():
        return None
    parts = str(value).strip().split(":")
    if len(parts) > 3:
        raise ValueError(value)
    seconds = 0.0
    for part in parts:
        seconds = seconds * 60 + float(part)
    if seconds < 0:
        raise ValueError(value)
    return seconds
