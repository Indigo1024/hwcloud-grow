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
printf '\n[%s] 每周任务开始（%s）\n' "$(date '+%F %T')" "$HWCLOUD_ACCOUNT"

# 同 daily-run.sh：cron 触发时补记账，面板触发（HWCLOUD_PANEL_RUN=1）已由执行器记账
RUN_REC_ID=""
if [ "${HWCLOUD_PANEL_RUN:-}" != "1" ]; then
  RUN_REC_ID=$(HWCLOUD_ALIVE_PID=$$ node ../control/record.mjs begin \
    "$HWCLOUD_ACCOUNT" full-weekly "完整每周流程" 2>/dev/null) || RUN_REC_ID=""
fi
record_end() {
  if [ -n "$RUN_REC_ID" ]; then
    local _id="$RUN_REC_ID"
    RUN_REC_ID=""
    node ../control/record.mjs end "$HWCLOUD_ACCOUNT" "$_id" "$1" >/dev/null 2>&1
  fi
  return 0
}
trap 'record_end -15; exit 143' TERM INT HUP

node scripts/grow-v2-run.mjs weekly
rc=$?
node scripts/points-snapshot.mjs || rc=2
printf '[%s] 每周任务结束，退出码=%s\n' "$(date '+%F %T')" "$rc"
record_end "$rc"
exit "$rc"
