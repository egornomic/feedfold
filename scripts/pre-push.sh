#!/usr/bin/env bash
set -euo pipefail

results="$(git rev-parse --path-format=absolute --git-common-dir)/feedfold-ci"

check_commit() (
    commit=$1
    echo "Checking Feedfold at $commit"
    mkdir -p "$results" .npm-cache
    rm -f "$results/$commit"

    # Profile installs replace node_modules. Keep them away from the working tree.
    snapshot=$(mktemp -d "${TMPDIR:-/tmp}/feedfold-ci.XXXXXXXX")
    trap 'rm -rf "$snapshot"' EXIT
    git archive "$commit" | tar -x -C "$snapshot"
    ln -s "$PWD/.npm-cache" "$snapshot/.npm-cache"

    desktop=true
    if git diff --quiet --no-renames "origin/master...$commit" -- \
        src/client src/desktop src/server src/shared public build-resources \
        environments/desktop environments/packaging 'scripts/*.mjs' \
        package.json package-lock.json .npmrc .node-version index.html \
        tsconfig.base.json tsconfig.desktop.json tsconfig.json vite.config.ts; then
        desktop=false
    fi

    cd "$snapshot"
    if command -v fnm >/dev/null; then
        eval "$(fnm env --shell bash)"
        fnm use
    fi
    export CI=true
    export PLAYWRIGHT_BROWSERS_PATH="$snapshot/node_modules/.cache/ms-playwright"
    npm run install:profile -- main
    npm audit --audit-level=high
    for profile in web server; do
        npm audit --audit-level=high --prefix "environments/$profile"
    done
    node scripts/prepare-browser.mjs
    npm run check
    npm run build:demo

    if [[ $desktop == true ]]; then
        npm run install:profile -- desktop
        npm audit --audit-level=high --prefix environments/desktop
        npm run typecheck:desktop
        npm run build:desktop
        node scripts/smoke-packaged-desktop.mjs --development

        npm run install:profile -- packaging
        npm audit --audit-level=high --prefix environments/packaging
        npm run desktop:package:dir
        npm run desktop:smoke:packaged
    fi

    touch "$results/$commit"
    echo "Feedfold checks passed for $commit"
)

# npm run ci always rechecks HEAD. Git supplies the remote and URL as arguments.
if [[ $# == 0 ]]; then
    check_commit "$(git rev-parse HEAD)"
    exit 0
fi

while read -r local_ref commit remote_ref _; do
    if [[ $local_ref == "(delete)" || $remote_ref != refs/heads/* ]]; then
        continue
    fi
    if [[ -f "$results/$commit" ]]; then
        echo "Feedfold checks already passed for $commit"
        continue
    fi
    check_commit "$commit" </dev/null
done
