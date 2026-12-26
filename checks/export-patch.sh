#!/bin/bash
# Export selected source and test files without staging anything in the checkout.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root/frontend"
# Pin the reviewed branch tip so the export still works after committing.
base=f6dd93fb7fd3e6bd70fffa4fd9186b985b5a5be5
git cat-file -e "$base^{commit}"
index="$(mktemp -d)"
export GIT_INDEX_FILE="$index/index"
trap 'unlink "$GIT_INDEX_FILE"; rmdir "$index"' EXIT
git read-tree "$base"
git add -- src/data/{auth_provider_webauthn,step-up}.ts src/dialogs/step-up/{dialog-step-up,show-dialog-step-up}.ts \
  src/panels/profile/ha-passkeys-card.ts src/translations/en.json src/util/webauthn.ts \
  test/dialogs/step-up/step-up.test.ts test/panels/profile/ha-passkeys-card.test.ts test/util/webauthn.test.ts
git diff --cached --check "$base"
git diff --cached --binary "$base" > "$root/passkeys-frontend.patch"
git diff --cached --stat "$base"
git read-tree "$base"
git apply --cached --check "$root/passkeys-frontend.patch"
git apply --cached --check "$root/passkey-never-used.patch"
