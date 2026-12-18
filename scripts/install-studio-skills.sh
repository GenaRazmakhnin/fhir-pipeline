#!/bin/sh
set -eu
umask 077
source_dir=$(CDPATH='' cd "$(dirname "$0")/../skills" && pwd)
usage() {
    echo 'Usage: install-studio-skills.sh --target claude|codex OR --dir PATH' >&2
    exit 2
}
[ "$#" -eq 2 ] || usage
case "$1" in
    --target)
        case "$2" in
            claude) dest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" ;;
            codex) dest="${CODEX_HOME:-$HOME/.codex}/skills" ;;
            *) usage ;;
        esac ;;
    --dir) dest=$2 ;;
    *) usage ;;
esac
case "$dest" in ''|-*) usage ;; esac
mkdir -p "$dest"
for skill in studio-assess studio-contract studio-fml; do
    target="$dest/$skill"
    if [ -e "$target" ] || [ -L "$target" ]; then
        printf 'Skipped existing %s\n' "$target"
        continue
    fi
    mkdir "$target"
    cp "$source_dir/$skill/SKILL.md" "$target/"
    printf 'Installed %s\n' "$target"
done
