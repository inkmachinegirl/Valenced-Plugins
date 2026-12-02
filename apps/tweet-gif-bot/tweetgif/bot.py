"""The Discord side: /gif, the "Make GIF" message menu, and auto replies in chosen channels."""

from __future__ import annotations

import logging

import discord
from discord import app_commands

from .config import Config
from .links import TweetLink, find_links, parse_time
from .pipeline import Pipeline, Result, UserError

log = logging.getLogger("tweetgif")

DEFAULT_LIMIT = 10 * 1024 * 1024
QUALITY = [
    app_commands.Choice(name="Best (bigger, may be lowered to fit)", value="best"),
    app_commands.Choice(name="Balanced", value="balanced"),
    app_commands.Choice(name="Small (fast to load)", value="small"),
]


def _text_of(message: discord.Message) -> str:
    """A message's text plus its embeds' links (bots like fxtwitter post the link in an embed)."""
    parts = [message.content or ""]
    for e in message.embeds:
        parts += [e.url or "", e.description or ""]
    return "\n".join(parts)


def _caption(res: Result) -> str:
    who = f"@{res.author}" if res.author else "tweet"
    lines = [f"[{who}](<{res.link.url}>)"]
    lines += [f"-# {n}" for n in res.notes]
    return "\n".join(lines)


def _batches(res: Result, limit: int) -> list[list[discord.File]]:
    """Files grouped so each message stays under the upload limit (and 10 files)."""
    out: list[list[discord.File]] = []
    batch: list[discord.File] = []
    size = 0
    for path, name in res.files:
        s = path.stat().st_size
        if batch and (size + s > limit or len(batch) == 10):
            out.append(batch)
            batch, size = [], 0
        batch.append(discord.File(path, filename=name))
        size += s
    if batch:
        out.append(batch)
    return out


class TweetGifBot(discord.Client):
    def __init__(self, cfg: Config):
        intents = discord.Intents.default()
        # Only auto replies need to read messages.
        intents.message_content = bool(cfg.auto_channels)
        super().__init__(intents=intents, allowed_mentions=discord.AllowedMentions.none())
        self.cfg = cfg
        self.pipeline = Pipeline(cfg)
        self.tree = app_commands.CommandTree(self)
        self.busy: set[int] = set()
        add_commands(self)

    async def setup_hook(self) -> None:
        synced = await self.tree.sync()
        log.info("Synced %d commands", len(synced))

    async def on_ready(self) -> None:
        log.info("Logged in as %s (%s)", self.user, self.user and self.user.id)
        await self.change_presence(activity=discord.Activity(type=discord.ActivityType.watching, name="tweets turn into GIFs"))

    # ---- shared ----

    async def answer(
        self,
        interaction: discord.Interaction,
        links: list[TweetLink],
        *,
        quality: str | None = None,
        start: float | None = None,
        end: float | None = None,
        spoiler: bool = False,
    ) -> None:
        if not links:
            await interaction.response.send_message("No tweet link there.", ephemeral=True)
            return
        uid = interaction.user.id
        if uid in self.busy:
            await interaction.response.send_message("Still making your last GIF, one moment.", ephemeral=True)
            return
        self.busy.add(uid)
        try:
            await interaction.response.defer(thinking=True)
            limit = getattr(interaction, "filesize_limit", None) or DEFAULT_LIMIT
            sent = False
            for link in links:
                if spoiler and not link.spoiler:
                    link = TweetLink(link.id, link.user, link.index, True)
                try:
                    res = await self.pipeline.run(link, limit, quality=quality, start=start, end=end)
                except UserError as e:
                    await interaction.followup.send(f"[Post](<{link.url}>): {e}")
                    sent = True
                    continue
                for i, files in enumerate(_batches(res, limit)):
                    await interaction.followup.send(_caption(res) if i == 0 else "", files=files)
                    sent = True
            if not sent:
                await interaction.followup.send("Nothing to send.")
        except Exception:
            log.exception("GIF for %s failed", [l.url for l in links])
            try:
                await interaction.followup.send("Something went wrong making that GIF.")
            except discord.HTTPException:
                pass
        finally:
            self.busy.discard(uid)

    # ---- auto replies ----

    async def on_message(self, message: discord.Message) -> None:
        if message.author.bot or message.channel.id not in self.cfg.auto_channels:
            return
        links = find_links(message.content, limit=2)
        if not links:
            return
        limit = message.guild.filesize_limit if message.guild else DEFAULT_LIMIT
        async with message.channel.typing():
            for link in links:
                try:
                    res = await self.pipeline.run(link, limit)
                except UserError as e:
                    log.info("Auto %s: %s", link.url, e)
                    continue
                except Exception:
                    log.exception("Auto %s failed", link.url)
                    continue
                for i, files in enumerate(_batches(res, limit)):
                    await message.reply(_caption(res) if i == 0 else "", files=files, mention_author=False)


def add_commands(bot: TweetGifBot) -> None:
    installs = app_commands.allowed_installs(guilds=True, users=True)
    contexts = app_commands.allowed_contexts(guilds=True, dms=True, private_channels=True)

    @app_commands.command(name="gif", description="Turn a tweet's video into a GIF")
    @app_commands.describe(
        link="The tweet's link (x.com, twitter.com, fxtwitter, vxtwitter…)",
        start="Start here, like 3 or 0:03",
        end="Stop here, like 8 or 0:08",
        quality="How big and smooth the GIF is",
        spoiler="Send it as a spoiler",
    )
    @app_commands.choices(quality=QUALITY)
    @installs
    @contexts
    async def gif(
        interaction: discord.Interaction,
        link: str,
        start: str | None = None,
        end: str | None = None,
        quality: app_commands.Choice[str] | None = None,
        spoiler: bool = False,
    ) -> None:
        try:
            s, e = parse_time(start), parse_time(end)
        except ValueError:
            await interaction.response.send_message("Start and end look like 3, 3.5 or 0:03.", ephemeral=True)
            return
        await bot.answer(
            interaction, find_links(link, limit=1),
            quality=quality.value if quality else None, start=s, end=e, spoiler=spoiler,
        )

    @app_commands.context_menu(name="Make GIF")
    @installs
    @contexts
    async def make_gif(interaction: discord.Interaction, message: discord.Message) -> None:
        await bot.answer(interaction, find_links(_text_of(message), limit=4))

    bot.tree.add_command(gif)
    bot.tree.add_command(make_gif)
