#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$root/.local/frontend/node-v24.20.0-darwin-arm64/bin:$root/core/.venv/bin:$PATH"
export PLAYWRIGHT_BROWSERS_PATH="$root/.local/browsers"
export UV_CACHE_DIR="$root/.local/uv-cache" UV_PYTHON_INSTALL_DIR="$root/.local/python"
export YARN_GLOBAL_FOLDER="$root/.local/frontend/yarn"
export GOMAXPROCS=2 GOMEMLIMIT=1900MiB RAYON_NUM_THREADS=2

case "${1:-all}" in
  core|browser|frontend|build|login|dialog|engines|all) ;;
  *) echo "Use $0 [core|browser|frontend|build|login|dialog|engines|all]" >&2; exit 2 ;;
esac
target="${1:-all}"
if [[ "$target" == core || "$target" == all ]]; then
  cd "$root/core"
  uv run --no-sync pytest -q --tb=short -c pyproject.toml tests/auth/providers/test_webauthn.py \
    tests/components/config/test_auth_provider_webauthn.py \
    tests/components/auth/test_login_flow.py tests/components/auth/test_init.py \
    ../checks/test_passkey_management.py
fi
if [[ "$target" == build ]]; then
  cd "$root/frontend"
  node ../checks/prepare-translations.mjs
  export SKIP_FETCH_NIGHTLY_TRANSLATIONS=1 ZOPFLI_WORKERS=2
  export TOKIO_WORKER_THREADS=2 UV_THREADPOOL_SIZE=2
  export COMPRESS_CACHE_DIR="$root/.local/compress-cache"
  node .yarn/releases/yarn-4.18.0.cjs build --modern
fi
if [[ "$target" == frontend || "$target" == all ]]; then
  cd "$root/frontend"
  yarn=(node .yarn/releases/yarn-4.18.0.cjs)
  "${yarn[@]}" test test/auth/ test/common/auth/ \
    test/panels/profile/ha-passkeys-card.test.ts test/dialogs/step-up/ \
    test/util/webauthn.test.ts --maxWorkers=1
  files=(src/data/auth_provider_webauthn.ts src/panels/profile/ha-passkeys-card.ts \
    src/data/step-up.ts src/util/webauthn.ts src/dialogs/step-up/*.ts \
    test/dialogs/step-up/*.ts test/util/webauthn.test.ts \
    test/panels/profile/ha-passkeys-card.test.ts)
  node_modules/.bin/prettier --check "${files[@]}" src/translations/en.json
  node_modules/.bin/eslint "${files[@]}"
  "${yarn[@]}" lint:types
  git diff --check
fi
if [[ "$target" == login ]]; then
  if [[ ! -f "$root/frontend/hass_frontend/authorize.html" ]]; then
    echo "Missing login page. Build it first with ./checks/run.sh build." >&2
    exit 1
  fi
  export PASSKEY_LOGIN_PAGE=1
fi
if [[ "$target" == browser || "$target" == login || "$target" == all ]]; then
  cd "$root/core"
  uv run --no-sync pytest -q --tb=short -c pyproject.toml ../checks/test_chromium.py --durations=3
fi
if [[ "$target" == dialog || "$target" == all ]]; then
  node "$root/checks/dialog-browser.mjs"
fi
if [[ "$target" == engines || "$target" == all ]]; then
  node "$root/checks/browser-support.mjs" chromium webkit
fi
