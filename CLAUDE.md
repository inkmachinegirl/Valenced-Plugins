# Valenced Plugins by Satou

## Public vs private plugins

- `plugins/` — public. Pushing to `main` publishes them (release workflow → `gh-pages` pool + `index.json`).
- `private/` — **never published**. These reach the user only as zips.

## Private plugin zips (backup — use these, don't rebuild from memory)

Every private plugin has an installable zip in **`private/_zips/<id>@<version>.zip`** (manifest.json + index.js),
committed to the repo. When the user asks for a private plugin ("send me the X zip"), send that file.

After changing a private plugin (bump its version), refresh its zip and commit it:

```sh
scripts/pack-private.sh <folder>      # or no argument for all private plugins
```

Private plugins (folder → name):

| Folder | Name | Notes |
|---|---|---|
| `blocked-toggle` | Chat Filters | Eye button on the member list top bar: show blocked/ignored, hide embeds, hide voice messages, hide never-talked (needs Never Talked); voice badge |
| `repo-autoupdate` | Satou's Plugins Auto Update | Updates/installs plugins from this repo only (`inkmachinegirl.github.io/Valenced-Plugins`) |
| `picture-links-plus` | Picture Links+ | Fork of bleelblep's Picture Links (GPL-3.0, bleelblep/bleel-bazinga-repo): a Save button of its own on opened profile pictures, banners and server icons (`js/patches/saveButton.tsx` wraps MediaModalOverlayHeader and goes by the picture's URL), browser as fallback (`js/lib/save.ts`); "Save to phone" in the editor's Avatar and Banner menus (`js/patches/editMenus.tsx`); modal viewer when no sheet is open; status in settings |
| `pronouns` | Pronouns+ | Faster fork of bleelblep's Pronouns (GPL-3.0) |
| `last-online-plus` | Last Online Tracker+ | Fork of k1ng_op's Last Online Tracker (GPL-3.0) |
| `favorite-anything-plus` | Favorite Anything+ | Fork of TheUnrealZaka's Favorite Anything (MIT) |
| `no-suggestions-plus` | No Suggestions+ | Fork of MarkLong0467's No Suggestions (GPL-3.0) |
| `server-drawer-plus` | Server Drawer+ | Fork of Server Drawer (kmmiio99o/Rosie/Benjii, GPL-3.0, from Accentaro/Valenced-Plugins): swipe up on the chat bar opens the drawer; pull at the bottom of a chat for the next unread channel; Animations switch; lone unread server shown outside its folder in Unreads; folder menu read live (Folder Mute adds its item there) |
| `hide-user-content-plus` | Hide User Content+ | Fork of horndogcop's Hide User Content (**no licence**: forked at the user's explicit request, personal use only, never publish): fixes the user-sheet crash |
| `chatlock-plus` | Chat Lock+ | Fork of coder.gg's Chat Lock (GPL-3.0, il1ll/ValencedPlugins): no hook crash when started late. Ships the original's prebuilt `plugin.jar` (the pack script includes it) |
| `floating-browser` | Floating Browser | Floating browser window over Discord (moved from public); extensions, ad blocking, user scripts |
| `better-channel-list` | Better Channel List+ | |
| `bulk-downloads` | Bulk Downloads | Fork of dariussbezy's Bulk Downloads (**no licence**: forked at the user's explicit request, personal use only, never publish): patches the long-press and image viewer menus' own components with a plain function swap (`js/patch.ts`, not the patcher's `instead`); "Save all (N)" in the viewer menu and over search's Media and Files tabs; status on the settings page |
| `fake-nickname` | Fake Nickname+ | |
| `ghost-log` | Ghost Log+ | |
| `instant-actions` | Instant Actions+ | |
| `love-you-too` | Love You Too | Answers friends in 1:1 DMs: "ily" → "ilyt", "(i) love you" → "i love you too" (editable), 4 s later unless you write first; one answer per person per 2 min; rules in `js/phrases.ts`. Private: auto-sends messages, never publish |
| `media-controls` | Media Controls | |
| `now-playing-status` | Now Playing Status | What the phone plays as your Discord status (LOCAL_ACTIVITY_UPDATE), with a monitor and controls; own native half listens to Media Bridge (falls back to Media Controls'). Credits bleelblep/kmmiio99o (GPL-3.0) |
| `multi-select` | Multi Select | |
| `read-all` | Read All Servers+ | |
| `search-delete` | Search & Delete | Bulk-delete your own messages in the open server that contain a word/phrase, no jumping to each. Guild message search (`/guilds/{id}/messages/search`, client-side substring filter so tokenised search can't false-positive) → preview count → confirm → `MessageActionCreators.deleteMessage` one by one at 3–5s gaps (reuses multi-select's delete engine), self-only by default (or Manage Messages). Private: destructive bulk tool, never publish |
| `skip-confirmations` | Skip Confirmations | |
| `staff-tags` | Staff Tags+ | |
| `translator-plus` | Translator+ | Fork of hieuxyz's Translator (GPL-3.0, hieuxyz00/valenced-plugins): shows only the translation (no "Polish ➜ English" line); everywhere or only in picked servers (`js/places.ts`), profile bios too (`js/bio.tsx`, wraps BioText); translates the open channel, history and new messages, from Discord's own message list (`js/live.ts`), words only, never raw embeds (without `srcIsAnimated` they break the chat row); one batched request, short messages use the channel's main language (`js/batch.ts`); skips GIFs, links, emoji and text already in the target language; language picker built in, no `hieuxyz.lib` |

Private plugins with a native half (`dist.android` in the manifest: `chatlock-plus`, `ghost-log`,
`media-controls`, `now-playing-status`) ship a prebuilt `plugin.jar` next to the manifest; the pack script refuses to pack
one without it. To rebuild a jar: `./gradlew :private:<name>:dexJar` (needs the Valenced API, from
GitHub Packages or built from Valenced's source into mavenLocal), then copy
`private/<name>/build/outputs/plugin/plugin.jar` next to the manifest.

## Moving a plugin from public to private

1. `git mv plugins/<name> private/<name>`, pack its zip (`scripts/pack-private.sh <name>`), commit, push `main`.
2. Unpublish: on `gh-pages`, delete `pool/<id>@*.zip` and remove its entry from `index.json`
   (keep `index.json` at 2-space indent so the diff is only that entry), commit, push `gh-pages`.

## Forks of other people's plugins

Only fork plugins whose licence allows it (GPL/MIT…), keep the licence file and credit the
original author. dariussbezy's Show Blocked has **no licence** — don't copy or fork it. (Exception: the user explicitly asked for a private fork of horndogcop's unlicensed Hide User Content; keep it private.)
