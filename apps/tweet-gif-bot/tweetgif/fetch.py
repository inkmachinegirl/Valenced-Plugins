"""Getting a tweet's media onto disk.

1. fxtwitter's public API (api.fxtwitter.com): one quick request gives the author and direct links
   to every photo and video, which are then downloaded.
2. yt-dlp, if that fails (also tried with its "syndication" API, which sometimes works when the
   normal one doesn't).
3. gallery-dl, mostly for photo-only posts.

A cookies.txt (see config) is passed to yt-dlp and gallery-dl for posts that need a login.
"""

from __future__ import annotations

import asyncio
import shutil
from dataclasses import dataclass, field
from pathlib import Path

import aiohttp

from .links import TweetLink

UA = "Mozilla/5.0 (compatible; TweetGifBot/1.0)"
MAX_DOWNLOAD = 300 * 1024 * 1024
VIDEO_EXT = {".mp4", ".m4v", ".mov", ".webm", ".mkv"}
PHOTO_EXT = {".jpg", ".jpeg", ".png", ".webp"}


class FetchError(Exception):
    """Shown to the user as is."""


@dataclass
class Media:
    #: video / gif (Twitter's looping "GIF", really an mp4) / photo
    kind: str
    path: Path
    duration: float | None = None


@dataclass
class Tweet:
    link: TweetLink
    author: str | None = None
    media: list[Media] = field(default_factory=list)
    source: str = ""


@dataclass
class _Remote:
    kind: str
    url: str
    duration: float | None = None


def parse_fx(data: dict) -> tuple[str | None, list[_Remote]]:
    """The author and media links from an api.fxtwitter.com/status/<id> answer.

    The quoted post's media is used when the post itself has none.
    """
    tweet = data.get("tweet") or data.get("status") or {}
    if not isinstance(tweet, dict):
        return None, []

    def media_of(t: dict) -> list[_Remote]:
        out = []
        for m in ((t.get("media") or {}).get("all") or []):
            kind, url = m.get("type"), m.get("url")
            if kind not in ("video", "gif", "photo") or not url:
                continue
            out.append(_Remote(kind, url, m.get("duration")))
        return out

    author = (tweet.get("author") or {}).get("screen_name")
    media = media_of(tweet)
    if not media and isinstance(tweet.get("quote"), dict):
        media = media_of(tweet["quote"])
    return author, media


async def _download(session: aiohttp.ClientSession, url: str, dest: Path) -> None:
    async with session.get(url, headers={"User-Agent": UA}) as r:
        if r.status != 200:
            raise FetchError(f"Download failed (HTTP {r.status})")
        size = 0
        with dest.open("wb") as f:
            async for chunk in r.content.iter_chunked(1 << 16):
                size += len(chunk)
                if size > MAX_DOWNLOAD:
                    raise FetchError("That video is too big to download")
                f.write(chunk)


def _ext(url: str, kind: str) -> str:
    path = url.split("?")[0].lower()
    for ext in (*VIDEO_EXT, *PHOTO_EXT, ".gif"):
        if path.endswith(ext):
            return ext
    return ".jpg" if kind == "photo" else ".mp4"


async def _from_fx(session: aiohttp.ClientSession, link: TweetLink, work: Path) -> Tweet | None:
    try:
        async with session.get(
            f"https://api.fxtwitter.com/status/{link.id}", headers={"User-Agent": UA}
        ) as r:
            if r.status != 200:
                return None
            data = await r.json(content_type=None)
    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
        return None
    author, remote = parse_fx(data)
    if not remote:
        return None
    tweet = Tweet(link, author, source="fxtwitter")
    for i, m in enumerate(remote, 1):
        if link.index and i != link.index:
            continue
        dest = work / f"fx_{i}{_ext(m.url, m.kind)}"
        await _download(session, m.url, dest)
        tweet.media.append(Media(m.kind, dest, m.duration))
    return tweet


def _ytdlp(link: TweetLink, work: Path, cookies: Path | None) -> list[Path]:
    import yt_dlp

    base = {
        "outtmpl": str(work / "yt_%(autonumber)s.%(ext)s"),
        "format": "bv*[height<=720]/b[height<=720]/bv*/b",
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "max_filesize": MAX_DOWNLOAD,
    }
    if cookies:
        base["cookiefile"] = str(cookies)
    for extra in ({}, {"extractor_args": {"twitter": {"api": ["syndication"]}}}):
        try:
            with yt_dlp.YoutubeDL({**base, **extra}) as ydl:
                ydl.download([link.url])
        except Exception:  # yt-dlp raises many kinds; the next way is tried
            pass
        files = sorted(p for p in work.glob("yt_*") if p.suffix.lower() in VIDEO_EXT | {".gif"})
        if files:
            return files
    return []


async def _gallerydl(link: TweetLink, work: Path, cookies: Path | None) -> list[Path]:
    exe = shutil.which("gallery-dl")
    if not exe:
        return []
    args = [exe, "-q", "-D", str(work), "-f", "gdl_{num}.{extension}"]
    if cookies:
        args += ["--cookies", str(cookies)]
    proc = await asyncio.create_subprocess_exec(
        *args, link.url, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL
    )
    try:
        await asyncio.wait_for(proc.wait(), 120)
    except asyncio.TimeoutError:
        proc.kill()
        return []
    return sorted(work.glob("gdl_*"))


def _kind(path: Path) -> str | None:
    ext = path.suffix.lower()
    if ext in VIDEO_EXT:
        return "video"
    if ext == ".gif":
        return "gif"
    if ext in PHOTO_EXT:
        return "photo"
    return None


def _pick(link: TweetLink, files: list[Path]) -> list[Path]:
    if link.index and len(files) >= link.index:
        return [files[link.index - 1]]
    return files


async def fetch(link: TweetLink, work: Path, cookies: Path | None = None) -> Tweet:
    """Downloads [link]'s media into [work]. Raises FetchError when nothing could be got."""
    timeout = aiohttp.ClientTimeout(total=180, sock_connect=15)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        tweet = await _from_fx(session, link, work)
        if tweet and tweet.media:
            return tweet

    files = await asyncio.to_thread(_ytdlp, link, work, cookies)
    source = "yt-dlp"
    if not files:
        files = await _gallerydl(link, work, cookies)
        source = "gallery-dl"
    media = [Media(k, p) for p in _pick(link, files) if (k := _kind(p))]
    if not media:
        raise FetchError(
            "Couldn't get any media from that post. It may be deleted, private, "
            "age-restricted (the bot needs a cookies.txt for those) or have no media."
        )
    return Tweet(link, link.user, media, source)
