"""python -m tweetgif"""

import logging
import shutil
import sys

from .bot import TweetGifBot
from .config import Config


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    cfg = Config()
    if not cfg.token:
        sys.exit("Set DISCORD_TOKEN (in .env or the environment). See README.md.")
    if not shutil.which(cfg.ffmpeg) or not shutil.which(cfg.ffprobe):
        sys.exit("ffmpeg and ffprobe are needed. Install ffmpeg, or set FFMPEG / FFPROBE to their paths.")
    TweetGifBot(cfg).run(cfg.token, log_handler=None)


if __name__ == "__main__":
    main()
