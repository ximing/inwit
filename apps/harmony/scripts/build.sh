#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
cli="${DEVECO_CLI_CLT_PATH:-${HARMONY_CLI_26:-$HOME/harmony-cli-26/command-line-tools}}"
if [[ ! -x "$cli/bin/hvigorw" ]]; then
  echo "Set DEVECO_CLI_CLT_PATH to your HarmonyOS Command Line Tools 26 directory." >&2
  exit 1
fi
if [[ -z "${JAVA_HOME:-}" && -x /Applications/DevEco-Studio.app/Contents/jbr/Contents/Home/bin/java ]]; then
  export JAVA_HOME=/Applications/DevEco-Studio.app/Contents/jbr/Contents/Home
fi
: "${JAVA_HOME:?Set JAVA_HOME to JDK 17 or 21}"
if [[ -f scripts/prepare.mjs ]]; then
  node scripts/prepare.mjs
fi
export DEVECO_SDK_HOME="$cli/sdk"
export PATH="$JAVA_HOME/bin:$cli/bin:$cli/tool/node/bin:$PATH"
"$cli/bin/ohpm" install
"$cli/bin/hvigorw" assembleHap --mode module -p module=entry@default -p product=default \
  -p buildMode="${1:-debug}" --no-daemon
