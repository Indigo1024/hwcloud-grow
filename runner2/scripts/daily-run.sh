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
node ../control/schedule-gate.mjs "$HWCLOUD_ACCOUNT" daily || exit $?
mkdir -p logs
exec 9>"logs/grow-v2-${HWCLOUD_ACCOUNT}.lock"
flock -n 9 || { printf '该账号已有流程运行，跳过重复启动\n'; exit 0; }
LOG_FILE="logs/daily-$(date +%Y%m%d).log"
exec > >(tee -a "$LOG_FILE") 2>&1
printf '\n[%s] 每日任务开始（%s，新成长中心）\n' "$(date '+%F %T')" "$HWCLOUD_ACCOUNT"

# 运行历史记账：cron 直接调本脚本，不经过面板执行器（runner.mjs），
# 不补这一笔「运行历史」就只显示面板手动触发的记录，用户看不出定时到底跑没跑。
# 面板触发时 HWCLOUD_PANEL_RUN=1，记录与占锁已由执行器负责，这里不能再记一遍。
RUN_REC_ID=""
if [ "${HWCLOUD_PANEL_RUN:-}" != "1" ]; then
  # HWCLOUD_ALIVE_PID 必须显式传：$(...) 会 fork 子 shell，record.mjs 自己取 ppid
  # 拿到的是那个立刻退出的子 shell，锁里就是死 pid（见 record.mjs 注释）。
  RUN_REC_ID=$(HWCLOUD_ALIVE_PID=$$ node ../control/record.mjs begin \
    "$HWCLOUD_ACCOUNT" full-daily "完整每日流程" 2>/dev/null) || RUN_REC_ID=""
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

node scripts/grow-v2-run.mjs daily
rc=$?
node scripts/points-snapshot.mjs || rc=2
# 展览馆 +200：仅每月 1~3 日（北京时间）触发，脚本内还会按「本月是否已领」幂等。
# 不能每天都跑：11 月底误发会白白消耗当月额度。
if [ "$(date +%-d)" -le 3 ]; then
  printf '[%s] 月初窗口，尝试展览馆发布\n' "$(date '+%F %T')"
  bash scripts/gallery-daily.sh || rc=2
fi
printf '[%s] 每日任务结束，退出码=%s\n' "$(date '+%F %T')" "$rc"
record_end "$rc"
exit "$rc"
