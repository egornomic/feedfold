#!/usr/bin/env bash
set -euo pipefail

if [[ ${2:-} == --help || ${2:-} == -h ]]; then
    cat <<'HELP'
npm run verify:fast   Check affected tests and related browser flows.
npm run verify:fix    Require a failing assertion on the base and a pass on the change.
npm run verify:merge  Run the short Linux job locally.
npm run check         Check working files, coverage, builds, upgrade and recovery.
npm run ci            Check the committed merge, dependencies and applicable Mac builds.
npm run verify:image  Build and test the committed Docker image in a private Compose project.

Use -- --seed 211 to change the order. Use npm run ci -- --desktop to force Mac checks.
Select a case with npm run verify:fix -- --base origin/master tests/file.test.ts -t 'case name'
Read test-results/<mode>.json for results, logs and rerun arguments.
HELP
    exit 0
fi

# The shell running an editor action may differ from the setup shell.
if [[ $(node -p 'process.versions.node') != "$(cat .node-version)" ]] && command -v fnm >/dev/null; then
    eval "$(fnm env --shell bash)"
    fnm use
fi
exec node scripts/verify.mjs "$@"
