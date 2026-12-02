# Tweet to GIF

A Discord bot that turns the video in a tweet (x.com / twitter.com post) into a GIF, sized to fit
Discord's upload limit wherever you use it.

- **Right-click (or long-press) a message → Apps → Make GIF**: converts the tweet links in it
  (up to 4, also links in embeds).
- **`/gif link:`**, with optional `start` / `end` (`3`, `0:03`, `1:02.5`), `quality`
  (Best / Balanced / Small) and `spoiler`.
- **Works anywhere**: add it to a server, or to your own account (then it works in DMs, group
  chats and servers that don't have the bot).
- **Auto mode** (optional): in channels you choose, any tweet link gets a GIF reply by itself.
- Accepts x.com, twitter.com, vxtwitter, fxtwitter, fixupx, fixvx, nitter and xcancel links,
  `/i/status/…` links, and `/video/2` for one video of several. A link inside `||spoiler bars||`
  comes back as a spoiler.
- Photos in the post are sent too; real GIF files that already fit are sent unchanged.

Inspired by shuuino's [cuckChairBot](https://github.com/shuuino/cuckChairBot) (its `/x` command); written from scratch.

## How it works

1. **Getting the media**: the public [fxtwitter](https://github.com/FixTweet/FxTwitter) API
   gives direct video links in one request. If that fails, **yt-dlp** (also with its
   "syndication" API), then **gallery-dl**. A `cookies.txt` is used for posts that need a login.
2. **Making the GIF**: one ffmpeg run per GIF: a palette made from the clip's own colours, then
   the frames drawn with it. Videos are cut at `MAX_SECONDS` (30 s by default).
3. **Fitting the limit**: Discord tells the bot the real upload limit for each place it's used
   (10 MB normally, more in boosted servers). If a GIF comes out too big, the bot works out from
   its size which lower fps / width should fit and makes it again (usually 1–3 tries). The
   message says when it had to lower the quality or cut the video.
4. Finished GIFs are cached, so the same tweet with the same options is sent straight away.

## Setup

### 1. Create the Discord app

1. <https://discord.com/developers/applications> → **New Application**.
2. **Bot** tab → **Reset Token** → copy it (this is `DISCORD_TOKEN`). Only if you want auto mode:
   turn on **Message Content Intent** here.
3. **Installation** tab → Installation Contexts: tick **User Install** and **Guild Install**.
   Install Link: **Discord Provided Link**. Default Install Settings:
   - User Install: scope `applications.commands`
   - Guild Install: scopes `applications.commands` and `bot`; permissions **Send Messages**,
     **Attach Files**, **Read Message History**, **Embed Links**
4. Open the install link to add it to your account and/or a server.

### 2. Run it

You need **Python 3.10+** and **ffmpeg** on the computer that runs the bot.

```sh
cd apps/tweet-gif-bot
python -m venv .venv
. .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env            # then put your token in .env
python -m tweetgif
```

The commands appear within a minute of the first start (Discord may need an app restart to show
them).

**Docker** (any VPS):

```sh
docker build -t tweet-gif-bot .
docker run -d --restart unless-stopped --env-file .env -v "$PWD/cookies.txt:/bot/cookies.txt" tweet-gif-bot
```

**Android (Termux)** works too: `pkg install python ffmpeg`, then the steps above. Keep Termux
from being killed (Termux:Boot / disable battery optimisation).

### Settings (`.env`)

| Name | Default | |
|---|---|---|
| `DISCORD_TOKEN` | — | Required |
| `AUTO_CHANNELS` | empty | Channel IDs for auto replies, comma-separated |
| `MAX_SECONDS` | `30` | Longest part of a video turned into a GIF |
| `DEFAULT_QUALITY` | `balanced` | `best`, `balanced` or `small` |
| `CACHE_MB` | `500` | Space for cached GIFs |
| `WORKERS` | half your cores | GIFs made at once |
| `COOKIES_FILE` | `cookies.txt` | For age-restricted posts (see below) |
| `FFMPEG` / `FFPROBE` | from PATH | Paths, if ffmpeg isn't on PATH |

### Age-restricted posts

Export your x.com cookies in Netscape format (e.g. the "Get cookies.txt LOCALLY" browser
extension, while logged in to x.com) to `cookies.txt` next to this README. Use a spare account:
the cookies are your login.

## Tests

```sh
python -m unittest discover -s tests
```

No network needed: they check link finding, the fxtwitter answer, the GIF conversion and size
fitting on a generated video, the cache, and the commands the bot registers.
