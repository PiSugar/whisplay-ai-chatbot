#!/usr/bin/env bash
set -e

compiler_args=()
minimum_typecheck_mib=512
available_bytes=$(node -p 'process.availableMemory()')
if (( available_bytes > 0 && available_bytes < minimum_typecheck_mib * 1024 * 1024 )); then
  echo "Only $((available_bytes / 1024 / 1024)) MiB available. Compiling without type checking (threshold: ${minimum_typecheck_mib} MiB)."
  compiler_args+=(--noCheck --noResolve --types node)
fi

rm -rf dist
exec ./node_modules/.bin/tsc "${compiler_args[@]}"
