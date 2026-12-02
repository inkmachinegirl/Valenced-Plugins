"""python -m unittest discover -s tests   (needs ffmpeg; no network)"""

import asyncio
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tweetgif import fetch as fetch_mod
from tweetgif import pipeline as pipeline_mod
from tweetgif.config import Config
from tweetgif.convert import ConvertError, to_gif
from tweetgif.fetch import Media, Tweet, parse_fx
from tweetgif.links import TweetLink, find_links, parse_time

TMP = Path(tempfile.mkdtemp(prefix="tweetgif-test-"))
VIDEO = TMP / "clip.mp4"


def setUpModule():
    # 12 s of 1280x720 moving pattern with noise: GIF-unfriendly, so the size limit matters.
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=12",
         "-vf", "noise=alls=20:allf=t", "-c:v", "libx264", "-preset", "ultrafast", str(VIDEO)],
        check=True,
    )


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


class Links(unittest.TestCase):
    def test_finds_all_kinds(self):
        text = (
            "look https://x.com/someone/status/123456789 and "
            "https://vxtwitter.com/Other_1/status/42/video/2 also "
            "https://twitter.com/i/web/status/777 dup https://fxtwitter.com/someone/status/123456789"
        )
        got = find_links(text)
        self.assertEqual([l.id for l in got], ["123456789", "42", "777"])
        self.assertEqual(got[1].index, 2)
        self.assertEqual(got[1].user, "Other_1")
        self.assertIsNone(got[2].user)
        self.assertEqual(got[2].url, "https://x.com/i/status/777")

    def test_spoiler_and_limits(self):
        got = find_links("||https://x.com/a/status/1|| https://x.com/b/status/2", limit=1)
        self.assertEqual(len(got), 1)
        self.assertTrue(got[0].spoiler)
        self.assertFalse(find_links("https://x.com/b/status/2")[0].spoiler)
        self.assertEqual(find_links("https://example.com/a/status/1"), [])
        self.assertEqual(find_links(None), [])

    def test_times(self):
        self.assertEqual(parse_time("3"), 3)
        self.assertEqual(parse_time("0:03"), 3)
        self.assertEqual(parse_time("1:02.5"), 62.5)
        self.assertIsNone(parse_time(" "))
        with self.assertRaises(ValueError):
            parse_time("abc")


class Fx(unittest.TestCase):
    def test_parse(self):
        data = {"code": 200, "tweet": {
            "author": {"screen_name": "someone"},
            "media": {"all": [
                {"type": "video", "url": "https://video.twimg.com/a.mp4?tag=1", "duration": 5.2},
                {"type": "photo", "url": "https://pbs.twimg.com/b.jpg"},
                {"type": "mosaic", "url": "x"},
            ]},
        }}
        author, media = parse_fx(data)
        self.assertEqual(author, "someone")
        self.assertEqual([(m.kind, m.duration) for m in media], [("video", 5.2), ("photo", None)])
        self.assertEqual(fetch_mod._ext(media[0].url, "video"), ".mp4")

    def test_quote_media(self):
        data = {"tweet": {"author": {"screen_name": "a"}, "media": None,
                          "quote": {"media": {"all": [{"type": "gif", "url": "https://v/x.mp4"}]}}}}
        self.assertEqual(parse_fx(data)[1][0].kind, "gif")
        self.assertEqual(parse_fx({"code": 404}), (None, []))


class Convert(unittest.TestCase):
    def run_(self, coro):
        return asyncio.run(coro)

    def test_fits_and_lowers(self):
        limit = 3 * 1024 * 1024
        gif = self.run_(to_gif(VIDEO, TMP / "a.gif", limit, quality="best", max_seconds=8))
        self.assertLessEqual(gif.path.stat().st_size, limit)
        self.assertGreater(gif.lowered, 0)
        self.assertTrue(gif.cut)
        self.assertAlmostEqual(gif.seconds, 8)
        self.assertEqual(gif.path.read_bytes()[:6], b"GIF89a")

    def test_trim(self):
        gif = self.run_(to_gif(VIDEO, TMP / "b.gif", 10 * 1024 * 1024, quality="small", start=2, end=4))
        self.assertFalse(gif.cut)
        self.assertAlmostEqual(gif.seconds, 2)

    def test_errors(self):
        with self.assertRaises(ConvertError):
            self.run_(to_gif(VIDEO, TMP / "c.gif", 10 << 20, start=30))
        with self.assertRaises(ConvertError):
            self.run_(to_gif(VIDEO, TMP / "c.gif", 10 << 20, start=5, end=3))
        with self.assertRaises(ConvertError):  # impossible size
            self.run_(to_gif(VIDEO, TMP / "c.gif", 2000, quality="small", max_seconds=12))


class Pipe(unittest.TestCase):
    def test_run_and_cache(self):
        calls = []

        async def fake_fetch(link, work, cookies=None):
            calls.append(link.id)
            shutil.copyfile(VIDEO, work / "v.mp4")
            (work / "p.jpg").write_bytes(b"\xff\xd8fakejpeg")
            return Tweet(link, "someone", [Media("video", work / "v.mp4"), Media("photo", work / "p.jpg")], "fake")

        cfg = Config()
        cfg.cache_dir = TMP / "cache"
        cfg.max_seconds = 4
        cfg.cookies = None
        link = find_links("||https://x.com/someone/status/99||")[0]
        with mock.patch.object(pipeline_mod, "fetch", fake_fetch):
            p = pipeline_mod.Pipeline(cfg)
            res = asyncio.run(p.run(link, 5 * 1024 * 1024))
            names = [n for _, n in res.files]
            self.assertEqual(names, ["SPOILER_tweet_99.gif", "SPOILER_tweet_99_photo1.jpg"])
            self.assertTrue(any("Cut to the first 4s" in n for n in res.notes))
            first = res.files[0][0].stat().st_mtime_ns
            res2 = asyncio.run(p.run(link, 5 * 1024 * 1024))
            self.assertEqual(res2.files[0][0], res.files[0][0])  # from the cache
            self.assertEqual(len(calls), 2)  # still fetched (the post may have changed); no re-encode
            self.assertGreaterEqual(res2.files[0][0].stat().st_mtime_ns, first)

    def test_no_media(self):
        async def fake_fetch(link, work, cookies=None):
            return Tweet(link, "a", [], "fake")

        cfg = Config()
        cfg.cache_dir = TMP / "cache2"
        with mock.patch.object(pipeline_mod, "fetch", fake_fetch):
            with self.assertRaises(pipeline_mod.UserError):
                asyncio.run(pipeline_mod.Pipeline(cfg).run(TweetLink("5"), 10 << 20))


class Bot(unittest.TestCase):
    def test_commands(self):
        from tweetgif.bot import TweetGifBot, _batches, _caption

        cfg = Config()
        cfg.cache_dir = TMP / "cache3"
        cfg.auto_channels = set()
        bot = TweetGifBot(cfg)
        self.assertFalse(bot.intents.message_content)
        cmds = {c.name: c.to_dict(bot.tree) for c in bot.tree.get_commands(type=None)}
        self.assertEqual(set(cmds), {"gif", "Make GIF"})
        for c in cmds.values():
            self.assertEqual(sorted(c["integration_types"]), [0, 1])  # server + user installs
            self.assertEqual(sorted(c["contexts"]), [0, 1, 2])  # servers, bot DM, DMs/groups
        opts = {o["name"]: o for o in cmds["gif"]["options"]}
        self.assertTrue(opts["link"]["required"])
        self.assertEqual([c["value"] for c in opts["quality"]["choices"]], ["best", "balanced", "small"])

        a, b = TMP / "x1.gif", TMP / "x2.gif"
        a.write_bytes(b"0" * 600)
        b.write_bytes(b"0" * 600)
        res = pipeline_mod.Result(TweetLink("1", "u"), "u", [(a, "a.gif"), (b, "b.gif")], ["note"])
        for limit, want in ((1000, [1, 1]), (5000, [2])):
            batches = _batches(res, limit)
            self.assertEqual([len(x) for x in batches], want)
            for files in batches:
                for f in files:
                    f.close()
        self.assertEqual(_caption(res), "[@u](<https://x.com/u/status/1>)\n-# note")


if __name__ == "__main__":
    unittest.main()
