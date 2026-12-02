"""Tweet link -> files to send: fetch, convert, cache."""

from __future__ import annotations

import asyncio
import hashlib
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from .config import Config
from .convert import ConvertError, to_gif
from .fetch import FetchError, fetch
from .links import TweetLink


class UserError(Exception):
    """A message for the user."""


@dataclass
class Result:
    link: TweetLink
    author: str | None
    #: (file, name to send it as)
    files: list[tuple[Path, str]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


class Pipeline:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.slots = asyncio.Semaphore(max(1, cfg.workers))
        cfg.cache_dir.mkdir(parents=True, exist_ok=True)

    # ---- cache: finished GIFs by tweet + options, oldest dropped past CACHE_MB ----

    def _key(self, link: TweetLink, n: int, quality: str, start, end, limit: int) -> Path:
        raw = f"{link.id}|{n}|{quality}|{start}|{end}|{limit}|{self.cfg.max_seconds}"
        return self.cfg.cache_dir / (hashlib.sha1(raw.encode()).hexdigest()[:20] + ".gif")

    def _trim_cache(self) -> None:
        files = sorted((p for p in self.cfg.cache_dir.iterdir() if p.is_file()), key=lambda p: p.stat().st_mtime)
        total = sum(p.stat().st_size for p in files)
        cap = self.cfg.cache_mb * 1024 * 1024
        while files and total > cap:
            old = files.pop(0)
            total -= old.stat().st_size
            old.unlink(missing_ok=True)

    async def run(
        self,
        link: TweetLink,
        limit: int,
        *,
        quality: str | None = None,
        start: float | None = None,
        end: float | None = None,
    ) -> Result:
        quality = quality or self.cfg.default_quality
        # The bot's own message text needs a little room too.
        limit = max(1024 * 1024, limit - 64 * 1024)
        async with self.slots:
            work = Path(tempfile.mkdtemp(prefix="tweetgif-"))
            try:
                return await self._run(link, limit, quality, start, end, work)
            finally:
                shutil.rmtree(work, ignore_errors=True)

    async def _run(self, link, limit, quality, start, end, work: Path) -> Result:
        try:
            tweet = await fetch(link, work, self.cfg.cookies)
        except FetchError as e:
            raise UserError(str(e)) from e

        res = Result(link, tweet.author)
        videos = [m for m in tweet.media if m.kind in ("video", "gif")]
        photos = [m for m in tweet.media if m.kind == "photo"]
        prefix = f"SPOILER_" if link.spoiler else ""

        for n, m in enumerate(videos, 1):
            cached = self._key(link, n, quality, start, end, limit)
            name = f"{prefix}tweet_{link.id}_{n}.gif" if len(videos) > 1 else f"{prefix}tweet_{link.id}.gif"
            if cached.exists():
                cached.touch()
                res.files.append((cached, name))
                continue
            # A real .gif that already fits goes as it is.
            if m.path.suffix.lower() == ".gif" and m.path.stat().st_size <= limit and start is None and end is None:
                shutil.copyfile(m.path, cached)
                res.files.append((cached, name))
                continue
            try:
                gif = await to_gif(
                    m.path, work / f"out_{n}.gif", limit,
                    quality=quality, start=start, end=end, max_seconds=self.cfg.max_seconds,
                    ffmpeg=self.cfg.ffmpeg, ffprobe=self.cfg.ffprobe,
                )
            except ConvertError as e:
                res.notes.append(f"Video {n}: {e}" if len(videos) > 1 else str(e))
                continue
            shutil.move(gif.path, cached)
            res.files.append((cached, name))
            if gif.cut:
                res.notes.append(f"Cut to the first {gif.seconds:g}s (use start/end for another part)")
            if gif.lowered:
                res.notes.append(f"Made smaller to fit: {gif.fps} fps, {gif.width}px wide")

        for n, m in enumerate(photos, 1):
            if m.path.stat().st_size <= limit:
                keep = self.cfg.cache_dir / f"photo_{link.id}_{n}{m.path.suffix.lower()}"
                shutil.copyfile(m.path, keep)
                res.files.append((keep, f"{prefix}tweet_{link.id}_photo{n}{m.path.suffix.lower()}"))
            else:
                res.notes.append(f"Photo {n} is too big to upload here")

        self._trim_cache()
        if not res.files:
            raise UserError(res.notes[0] if res.notes else "That post has no video or photos.")
        return res
