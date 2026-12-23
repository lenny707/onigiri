#!/bin/sh
data=$(mktemp -d) || exit 1
trap 'rm -rf "$data"' EXIT
trap 'exit 130' INT TERM
if [ -t 1 ] || [ -n "$CI" ]; then format=spec; else format=tap; fi
c8 --temp-directory "$data" tsx --test --test-timeout=120000 \
  --test-reporter="$format" --test-reporter-destination=stdout \
  --test-reporter=./scripts/test-reporter.mjs --test-reporter-destination=stdout \
  ${TEST_CONCURRENCY:+"--test-concurrency=$TEST_CONCURRENCY"} test/unit/*.test.ts test/*.test.ts
