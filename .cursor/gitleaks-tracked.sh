#!/usr/bin/env bash
set -uo pipefail

config="${1:?usage: gitleaks-tracked.sh <config>}"
[[ "$config" == /* ]] || config="$PWD/$config"
top="$(git rev-parse --show-toplevel)" && cd -- "$top" || exit 1

tmp="$(mktemp -d)" || exit 1
trap 'rm -rf -- "$tmp"' EXIT

while IFS= read -r -d '' f; do
  [[ -f "$f" ]] || continue
  mkdir -p -- "$tmp/$(dirname -- "$f")" && cp -P -- "$f" "$tmp/$f" || exit 1
done < <(git ls-files -z)

cd -- "$tmp" && gitleaks dir --config "$config" --no-banner .
