"""Video -> GIF that fits under a size limit.

Each GIF is made in one ffmpeg run: the frames are split, one copy builds a palette of the clip's
own colours, the other is drawn with it. If the result is too big, the next try jumps down the
ladder below to the step the size says should fit (a GIF's size grows roughly with
fps x width^2), so it usually takes one or two tries rather than walking every step.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from pathlib import Path

#: (fps, width, colours), best first.
LADDER: list[tuple[int, int, int]] = [
    (24, 640, 256),
    (20, 560, 256),
    (15, 480, 256),
    (15, 400, 256),
    (12, 360, 192),
    (10, 320, 160),
    (10, 280, 128),
    (8, 240, 96),
    (6, 200, 64),
    (5, 160, 48),
]
#: Where each quality setting starts on the ladder.
START = {"best": 0, "balanced": 2, "small": 5}
MAX_TRIES = 5


class ConvertError(Exception):
    """Shown to the user as is."""


@dataclass
class Gif:
    path: Path
    fps: int
    width: int
    #: Seconds of video in the GIF.
    seconds: float
    #: The clip was cut at the max length.
    cut: bool
    #: Steps below the starting quality it had to go to fit.
    lowered: int


async def _run(args: list[str], timeout: float = 240) -> bytes:
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise ConvertError("Making the GIF took too long")
    if proc.returncode != 0:
        tail = err.decode(errors="replace").strip().splitlines()[-1:] or ["unknown error"]
        raise ConvertError(f"ffmpeg failed: {tail[0][:200]}")
    return out


async def probe(path: Path, ffprobe: str = "ffprobe") -> tuple[float | None, int | None]:
    """(duration in seconds, width) of a video, either may be None."""
    try:
        out = await _run(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
             "stream=width:format=duration", "-of", "json", str(path)],
            timeout=30,
        )
        data = json.loads(out)
    except (ConvertError, ValueError, OSError):
        return None, None
    duration = data.get("format", {}).get("duration")
    streams = data.get("streams") or [{}]
    width = streams[0].get("width")
    return (float(duration) if duration else None), (int(width) if width else None)


def _filters(fps: int, width: int, colours: int, fine: bool) -> str:
    dither = "sierra2_4a" if fine else "bayer:bayer_scale=3"
    return (
        f"[0:v]fps={fps},scale={width}:-2:flags=lanczos,split[a][b];"
        f"[a]palettegen=max_colors={colours}:stats_mode=diff[p];"
        f"[b][p]paletteuse=dither={dither}:diff_mode=rectangle"
    )


def _next_step(i: int, size: int, limit: int) -> int:
    """The first ladder step expected to fit, from a try at step [i] that came out [size] bytes."""
    fps, width, _ = LADDER[i]
    budget = fps * width * width * (limit / size) * 0.85
    for j in range(i + 1, len(LADDER)):
        f, w, _ = LADDER[j]
        if f * w * w <= budget:
            return j
    return len(LADDER) - 1


async def to_gif(
    src: Path,
    dest: Path,
    limit: int,
    *,
    quality: str = "balanced",
    start: float | None = None,
    end: float | None = None,
    max_seconds: float = 30,
    ffmpeg: str = "ffmpeg",
    ffprobe: str = "ffprobe",
) -> Gif:
    """Makes [dest] from [src], under [limit] bytes. Raises ConvertError if it can't fit."""
    duration, src_width = await probe(src, ffprobe)
    begin = max(0.0, start or 0.0)
    if duration is not None and begin >= duration:
        raise ConvertError(f"The video is only {duration:.1f}s long")
    want = (end - begin) if end is not None else ((duration - begin) if duration else max_seconds)
    if want <= 0:
        raise ConvertError("The end has to be after the start")
    seconds = min(want, max_seconds)
    cut = want > max_seconds + 0.05

    def step(j: int) -> tuple[int, int, int]:
        fps, width, colours = LADDER[j]
        if src_width:
            width = min(width, src_width - src_width % 2)
        return fps, width, colours

    async def encode(j: int, out: Path) -> int:
        fps, width, colours = step(j)
        args = [ffmpeg, "-y", "-v", "error", "-threads", "0"]
        if begin:
            args += ["-ss", f"{begin:.3f}"]
        args += ["-t", f"{seconds:.3f}", "-i", str(src),
                 "-filter_complex", _filters(fps, width, colours, quality == "best"),
                 "-loop", "0", "-an", str(out)]
        await _run(args)
        return out.stat().st_size

    def done(j: int) -> Gif:
        fps, width, _ = step(j)
        return Gif(dest, fps, width, seconds, cut, j - first)

    i = first = START.get(quality, START["balanced"])
    for _ in range(MAX_TRIES):
        size = await encode(i, dest)
        if size <= limit:
            # Jumping down can overshoot: if this is well under the limit, try one step better.
            up = i - 1
            if i > first and size < limit * 0.6:
                f0, w0, _ = step(i)
                f1, w1, _ = step(up)
                if size * (f1 * w1 * w1) / (f0 * w0 * w0) <= limit * 0.95:
                    better = dest.with_name(dest.stem + ".up.gif")
                    try:
                        if await encode(up, better) <= limit:
                            better.replace(dest)
                            return done(up)
                    except ConvertError:
                        pass
                    better.unlink(missing_ok=True)
            return done(i)
        if i == len(LADDER) - 1:
            break
        i = _next_step(i, size, limit)
    dest.unlink(missing_ok=True)
    raise ConvertError(
        f"Even at the lowest quality the GIF is over {limit // (1024 * 1024)} MB. "
        "Try a shorter part with start and end."
    )
