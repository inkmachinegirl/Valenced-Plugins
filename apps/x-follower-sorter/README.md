# Follower Sorter (Android)

Lists your X (Twitter) followers so you can sort them and block the ones you pick.

- Log in to x.com inside the app (it's x.com's own login page in a WebView; the app never sees
  your password), then tap **Followers**.
- Sort: newest / earliest followers (the order X gives: X never says *when* someone followed),
  newest / oldest accounts (when the account was made).
- Filter: account age (made under 1 / 2 / 6 / 12 months ago, or over 2 months / 1 / 5 years),
  no profile picture, no posts, search by name, @ or bio.
- Select: tap rows, hold a row to select everything from the last tapped one, or
  "Select all shown".
- **Block** (one a second, waits when X says so; "Undo last block" unblocks them) or **Remove**
  (block then unblock straight away: they stop following you without staying blocked).
- The list is saved; **New followers** fetches only the ones that came since.

Reading the list (fastest first, falls through by itself): X's followers list API (200 a
page; X allows ~15 pages per 15 minutes, the load waits and carries on), then x.com's own
Followers request replayed with the next cursor (100 a page), then scrolling your followers page.
The **Log** button shows what X answered if something doesn't work.

`assets/sorter.js` is the whole feature; `MainActivity.java` is the WebView, a document-start
script (androidx.webkit) and a small bridge (saves the list to the app's files; hands the page
only the `twid` and `ct0` cookies, never the login one).

## Build

```sh
ANDROID_HOME=/path/to/android-sdk gradle assembleRelease   # Gradle 8.x, AGP 8.7.3
```

Signed with `apps/sideload-signing/sideload.jks`, so updates install over earlier builds.
