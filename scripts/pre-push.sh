#!/usr/bin/env bash
set -euo pipefail

while read -r local_ref commit remote_ref _; do
    if [[ $local_ref != "(delete)" && $remote_ref == refs/heads/* ]]; then
        bash scripts/verify.sh push "$commit" </dev/null
    fi
done
