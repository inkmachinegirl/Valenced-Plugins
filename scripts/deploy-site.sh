#!/usr/bin/env bash
# Copies site/ to the root of gh-pages (next to index.json and pool/, which it never touches) and pushes.
#
# The page is 404.html, not index.html: the repository's bare address (…/Valenced-Plugins/) must keep
# answering "not found", because Valenced, given that address, falls back to index.json only then.
# GitHub serves 404.html there (with status 404), so browsers still show the site.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="$(mktemp -d)"
trap 'git worktree remove --force "$dir" 2>/dev/null || true' EXIT
git fetch -q origin gh-pages
git worktree add -q --detach "$dir" origin/gh-pages
cp site/404.html site/style.css site/app.js "$dir/"
git -C "$dir" rm -q --ignore-unmatch index.html
git -C "$dir" add 404.html style.css app.js
if git -C "$dir" diff --cached --quiet; then echo "Site already up to date."; exit 0; fi
git -C "$dir" commit -q -m "Update the plugin site"
git -C "$dir" push -q origin HEAD:gh-pages
echo "Site published: https://inkmachinegirl.github.io/Valenced-Plugins/"
