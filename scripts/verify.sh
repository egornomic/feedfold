#!/usr/bin/env bash
set -euo pipefail

# The shell running an editor action may differ from the setup shell.
if [[ $(node -p 'process.versions.node') != "$(cat .node-version)" ]] && command -v fnm >/dev/null; then
    eval "$(fnm env --shell bash)"
    fnm use
fi
exec node scripts/verify.mjs "$@"
