#!/bin/sh
# Launch the project MCP on stdio with the public fixture credentials used by the Mac mock.
set -eu
cd "$(dirname "$0")"
# Desktop clients may inherit a minimal macOS PATH.
export PATH="${PATH:-/usr/bin:/bin}:/opt/homebrew/bin:/usr/local/bin"
export SYNDIGO_ENV=mock
export SYNDIGO_BASE_URL=http://127.0.0.1:4010
export SYNDIGO_ASSET_BASE_URL=http://127.0.0.1:4010/assets
export MOCK_UI_PUBLIC_URL=http://127.0.0.1:4010
export SYNDIGO_USERNAME=demo
export SYNDIGO_SECRET=demo-secret
export SYNDIGO_COMPANY_ID=f0864386-7b4e-5853-9f5f-cb5966edbeb4
export SYNDIGO_VOCABULARY_ID=ad75eb4d-b458-5e66-85cd-857d48099eb0
export SYNDIGO_ALLOW_WRITES="${SYNDIGO_ALLOW_WRITES-true}"
export SYNDIGO_FEEDBACK_DIR="${SYNDIGO_FEEDBACK_DIR:-$HOME/Library/Application Support/SyndigoDemo/feedback}"
exec node dist/index.js
