# Sideload signing key

Signs APKs built here from other people's open-source apps, so later builds install as updates
over earlier ones:

- Kizzy (0x969 fork), `com.my.kizzy`
- Kruzty Dynamics (inkmachinegirl fork, `status-shows-song`), `seiraneko.kruztydynamics`
- Media Bridge (`companion/`), `dev.ketsuyumi.mediabridge`: set `MEDIA_BRIDGE_KEYSTORE` to this file and
  the three passwords/alias env vars to `sideload` before `./gradlew assembleRelease`
- Follower Sorter (`apps/x-follower-sorter`), `dev.ketsuyumi.xfollowers`: its build signs with this key

| | |
|---|---|
| File | `sideload.jks` |
| Alias | `sideload` |
| Store / key password | `sideload` |
| Certificate SHA-256 | `021ee52e1751313c392dc83c623987711a8b6f5cbaca571130b59b2bda314bab` |

```sh
zipalign -f -p 4 app-release-unsigned.apk aligned.apk
apksigner sign --ks apps/sideload-signing/sideload.jks --ks-pass pass:sideload \
  --ks-key-alias sideload --out App.apk aligned.apk
```

This repository is public, so anyone can sign with this key. Only install these apps from builds
you got here.
