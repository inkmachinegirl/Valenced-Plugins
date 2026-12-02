"""Settings, read from environment variables (or a .env file next to the bot)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

try:  # optional: python-dotenv
    from dotenv import load_dotenv

    load_dotenv(ROOT / ".env")
except ImportError:  # pragma: no cover
    pass


def _ids(value: str) -> set[int]:
    return {int(v) for v in value.replace(" ", "").split(",") if v.isdigit()}


@dataclass
class Config:
    token: str = field(default_factory=lambda: os.environ.get("DISCORD_TOKEN", "").strip())
    #: Channels where tweet links get a GIF reply on their own (needs the Message Content intent).
    auto_channels: set[int] = field(default_factory=lambda: _ids(os.environ.get("AUTO_CHANNELS", "")))
    #: Longest stretch of video turned into a GIF, in seconds.
    max_seconds: float = field(default_factory=lambda: float(os.environ.get("MAX_SECONDS", "30")))
    #: best / balanced / small
    default_quality: str = field(default_factory=lambda: os.environ.get("DEFAULT_QUALITY", "balanced"))
    #: Netscape cookies.txt from a logged-in x.com, for age-restricted or private-ish posts.
    cookies: Path | None = field(
        default_factory=lambda: (lambda p: p if p.is_file() else None)(
            Path(os.environ.get("COOKIES_FILE", str(ROOT / "cookies.txt")))
        )
    )
    cache_dir: Path = field(default_factory=lambda: Path(os.environ.get("CACHE_DIR", str(ROOT / "cache"))))
    cache_mb: int = field(default_factory=lambda: int(os.environ.get("CACHE_MB", "500")))
    ffmpeg: str = field(default_factory=lambda: os.environ.get("FFMPEG", "ffmpeg"))
    ffprobe: str = field(default_factory=lambda: os.environ.get("FFPROBE", "ffprobe"))
    #: GIFs made at once (each ffmpeg uses several cores).
    workers: int = field(default_factory=lambda: int(os.environ.get("WORKERS", str(max(1, (os.cpu_count() or 2) // 2)))))
