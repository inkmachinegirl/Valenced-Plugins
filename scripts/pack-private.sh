#!/usr/bin/env bash
# Builds every plugin in private/ and keeps one installable zip per plugin in private/_zips/
# (<id>@<version>.zip: manifest.json + index.js (+ plugin.jar if the folder has one), fixed timestamps so rebuilding the same code
# gives the same file). Older versions of the same plugin are removed. private/ is never
# published, so these zips are the backup to install from or send.
#
# Usage: scripts/pack-private.sh [plugin-folder ...]   (no arguments: all of them)
set -euo pipefail
cd "$(dirname "$0")/.."
out="private/_zips"
mkdir -p "$out"
# The valenced-plugin CLI ships as TypeScript; Node >= 22 refuses to import it from node_modules
# (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), so prefer bun (what the Gradle build uses too).
BUN="$(command -v bun || true)"
[ -z "$BUN" ] && [ -x "$HOME/.bun/bin/bun" ] && BUN="$HOME/.bun/bin/bun"
build_plugin() {
	if [ -n "$BUN" ]; then "$BUN" --bun run build "$1" --plugins-dir private >/dev/null
	else npx valenced-plugin build "$1" --plugins-dir private >/dev/null
	fi
}
names=("$@")
if [ ${#names[@]} -eq 0 ]; then
	for m in private/*/manifest.json; do names+=("$(basename "$(dirname "$m")")"); done
fi
for name in "${names[@]}"; do
	dir="private/$name"
	[ -f "$dir/manifest.json" ] || { echo "skip $name (no manifest)"; continue; }
	id=$(node -p "require('./$dir/manifest.json').id")
	version=$(node -p "require('./$dir/manifest.json').version")
	build_plugin "$name"
	stage=$(mktemp -d)
	cp "$dir/manifest.json" "$dir/build/js/index.js" "$stage/"
	files=(manifest.json index.js)
	# A prebuilt native half (plugin.jar next to manifest.json) ships too.
	if [ -f "$dir/plugin.jar" ]; then cp "$dir/plugin.jar" "$stage/"; files+=(plugin.jar); fi
	# A manifest that loads a native half needs that jar, or the plugin silently does nothing.
	# Build it with: ./gradlew :private:<name>:dexJar, then copy build/outputs/plugin/plugin.jar here.
	if grep -q '"android"' "$dir/manifest.json" && [ ! -f "$dir/plugin.jar" ]; then
		echo "error: $name needs $dir/plugin.jar (its native part); not packed" >&2
		rm -rf "${stage:?}"; exit 1
	fi
	touch -d '1980-02-01 00:00' "$stage"/*
	find "$out" -maxdepth 1 -name "${id}@*.zip" -delete
	(cd "$stage" && zip -q -X "$OLDPWD/$out/${id}@${version}.zip" "${files[@]}")
	rm -rf "${stage:?}"
	echo "packed $out/${id}@${version}.zip"
done
