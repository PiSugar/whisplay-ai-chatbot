#!/bin/bash
project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$project_root/scripts/luckfox-platform.sh"
if is_luckfox_buildroot; then
    exec bash "$project_root/scripts/luckfox-chroot.sh" bash build.sh "$@"
fi

NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"

if [ ! -f .env ]; then
  echo "Please create a .env file with the necessary environment variables. Please refer to .env.template for guidance."
  exit 1
fi

source ~/.bashrc 2>/dev/null || true
source "$(dirname "${BASH_SOURCE[0]}")/scripts/with-node.sh"
whisplay_require_node || exit 1

if [ ! -f "use_npm" ]; then
  if command -v yarn >/dev/null 2>&1; then
    echo "Using yarn to build the project."
    if yarn --registry="$NPM_REGISTRY"; then
      exec yarn build
    fi
    echo "WARNING: yarn install failed. Falling back to npm."
  else
    echo "WARNING: yarn not found. Falling back to npm."
  fi
fi

echo "Using npm to build the project."
npm install --registry="$NPM_REGISTRY" && npm run build
