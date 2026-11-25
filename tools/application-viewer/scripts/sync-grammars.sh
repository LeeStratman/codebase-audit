#!/usr/bin/env bash
# Copies pinned tree-sitter grammar .wasm files into grammars/.
# The grammar npm packages are never installed: their install scripts build native code, which this tool avoids.
set -euo pipefail

TS_GRAMMAR_VERSION="0.23.2"
PHP_GRAMMAR_VERSION="0.24.2"

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

# The .wasm files run inside the tool, so each download must match the hash recorded when it was vendored.
# Update a hash only together with its version, after reviewing the new grammar release.
TS_SHA256="778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d"
TSX_SHA256="79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8"
PHP_SHA256="d4df6a6ff08c87c3ec4f9cbb785fe09998a0cb570e03f57d7b19b3acfb146aa7"

extract() {
  local package="$1" member="$2" expected_sha256="$3"
  (cd "$work_dir" && npm pack "$package" --silent >/dev/null)
  tar -xzf "$work_dir"/*.tgz -C "$work_dir" "package/$member"
  local actual_sha256
  actual_sha256="$(shasum -a 256 "$work_dir/package/$member" | cut -d' ' -f1)"
  if [ "$actual_sha256" != "$expected_sha256" ]; then
    echo "Checksum mismatch for $member from $package (expected $expected_sha256, got $actual_sha256)" >&2
    exit 1
  fi
  cp "$work_dir/package/$member" "$repo_root/grammars/$member"
  rm -rf "$work_dir"/*
}

mkdir -p "$repo_root/grammars"
extract "tree-sitter-typescript@$TS_GRAMMAR_VERSION" tree-sitter-typescript.wasm "$TS_SHA256"
extract "tree-sitter-typescript@$TS_GRAMMAR_VERSION" tree-sitter-tsx.wasm "$TSX_SHA256"
extract "tree-sitter-php@$PHP_GRAMMAR_VERSION" tree-sitter-php.wasm "$PHP_SHA256"
echo "Grammars synced to $repo_root/grammars"
