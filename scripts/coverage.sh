#!/bin/sh
data=$(mktemp -d) || exit 1
trap 'rm -rf "$data"' EXIT
trap 'exit 130' INT TERM
c8 --temp-directory "$data" tsx --test ${TEST_CONCURRENCY:+"--test-concurrency=$TEST_CONCURRENCY"} test/unit/*.test.ts test/*.test.ts
