# Bulk Downloads (private fork)

Original: Bulk Downloads by dariussbezy (https://github.com/dariussbezy/dariussbezy-Plugins).
The original repository has **no licence**, so this copy is for personal use only and must never
be published (it lives in `private/`).

Changes (Satou):

- `instead(ActionSheetActionCreators, 'openLazy', …)` is done through a Proxy-safe `softInstead`
  wrapper. On newer Valenced builds `ActionSheetActionCreators` is a Proxy with non-configurable
  properties, so Valenced's own `instead` threw at startup
  ("getOwnPropertyDescriptor trap result is not configurable") and the plugin failed to start.
  The wrapper tries Valenced's patcher first and falls back to a plain method swap with the same
  hook calling convention, so behaviour is unchanged.
- Plugin id changed to `dev.ketsuyumi.bulk-downloads` so it does not clash with (or get reverted by)
  the original's auto-update.
