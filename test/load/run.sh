#!/usr/bin/env bash
# Fresh tokens for every saved role, then the k6 run. Extra args go to k6.
#   test/load/run.sh                     1000 users, 2m ramp, 2m hold, 1m down
#   VUS=50 HOLD=30s test/load/run.sh     a small trial first
set -euo pipefail
cd "$(dirname "$0")/../.."
node test/load/auth.mjs tokens
mkdir -p test/load/results
k6 run "$@" test/load/brello.k6.js
