#!/bin/bash
set -uo pipefail
export TZ=Asia/Shanghai
cd "$(dirname "$0")/.." || exit 1
export HWCLOUD_ACCOUNT="${HWCLOUD_ACCOUNT:-acct2}"
# 面板/扫码数据目录：优先环境变量；否则生产存在 /usr/share/novnc/points-index.json
# 则写实时 Web 目录，新装环境回落到 <项目根>/panel。
if [ -n "${HWCLOUD_DATA_DIR:-}" ]; then
  export HWCLOUD_DATA_DIR
elif [ -n "${PANEL_STATIC_DIR:-}" ]; then
  export HWCLOUD_DATA_DIR="$PANEL_STATIC_DIR"
elif [ -f "/usr/share/novnc/points-index.json" ]; then
  export HWCLOUD_DATA_DIR="/usr/share/novnc"
else
  export HWCLOUD_DATA_DIR="$(pwd)/../panel"
fi
node ../control/schedule-gate.mjs "$HWCLOUD_ACCOUNT" weekly || exit $?
mkdir -p logs
exec 9>"logs/grow-v2-${HWCLOUD_ACCOUNT}.lock"
flock -n 9 || exit 0
exec > >(tee -a "logs/weekly-$(date +%Y%m%d).log") 2>&1
node scripts/grow-v2-run.mjs weekly
rc=$?
node scripts/points-snapshot.mjs || rc=2
exit "$rc"
