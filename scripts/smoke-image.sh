#!/usr/bin/env bash
set -euo pipefail

image=${1:-}
if [[ -z $image ]]; then
    if [[ -n $(git status --porcelain) ]]; then
        echo 'Commit changes before testing the production image.' >&2
        exit 1
    fi
    revision=$(git rev-parse HEAD)
    image="feedfold:verify-$revision"
    git archive "$revision" | docker build --tag "$image" \
        --label "org.opencontainers.image.revision=$revision" -
fi

export FEEDFOLD_IMAGE="$image"
compose=(
    docker compose --env-file /dev/null --project-name "feedfold-smoke-$$-$RANDOM"
    --file compose.yaml --file .github/compose-smoke.yaml
)
trap '"${compose[@]}" down --volumes' EXIT
"${compose[@]}" up --detach --no-build --pull never --wait --wait-timeout 60
"${compose[@]}" exec -T feedfold node --input-type=module - http://127.0.0.1:3000 < scripts/verify-public.mjs
"${compose[@]}" exec -T feedfold node --input-type=module < .github/smoke-web.mjs
