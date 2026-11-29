# runner（主账号执行器）

华为云成长中心主账号（`HWCLOUD_ACCOUNT=main`）的任务执行器目录。

## 安装依赖

```bash
cd runner
npm install
npx playwright install chromium
npx playwright install-deps chromium   # Debian/Ubuntu
```

Linux 无桌面服务器先起 `Xvfb :99` 并 `export DISPLAY=:99`，扫码登录需要有头浏览器。

## 常用命令

```bash
# 首次或登录态失效时扫码
npm run login

# 跑完整每日 / 每周任务（内部自带幂等和积分快照刷新）
bash scripts/daily-run.sh
bash scripts/weekly-run.sh

# 只刷新积分，不做任务
bash scripts/refresh-points.sh

# 单独补跑某一项新版任务
node scripts/grow-v2-run.mjs checkin
node scripts/grow-v2-run.mjs devspace
node scripts/grow-v2-run.mjs harmony-view
node scripts/grow-v2-run.mjs harmony-star
node scripts/grow-v2-run.mjs agent-star
node scripts/grow-v2-run.mjs agent-issue
node scripts/grow-v2-run.mjs gallery
```

Star 与提 Issue 任务需要提前配置 GitCode PAT，见根目录 `README.md`。

## 主要文件

| 路径 | 作用 |
|---|---|
| `scripts/grow-v2-run.mjs` | 新版成长中心统一调度入口（查状态 -> 执行 -> 回查确认） |
| `scripts/grow-api.mjs` | 新版成长中心 API 封装（签到、任务列表、积分流水、401/网络抖动重试） |
| `scripts/devspace-py-style.mjs` | AI DevSpace 每日体验 |
| `harmony-daily.mjs` | 鸿蒙案例每日浏览与案例仓 Star |
| `scripts/agent-run.mjs` | Agent 实践中心周任务（Star / 提 Issue）及历史任务兼容 |
| `scripts/gallery-daily.sh` | 每月展览馆作品发布（仅月初 1~3 日自动触发） |
| `scripts/login-daemon.mjs` | 登录守护：保活与掉线后拉起扫码 |
| `scripts/auth-utils.mjs` | 登录态读写（互斥锁与原子写） |
| `scripts/points-snapshot.mjs` | 采集当前积分和流水写给面板 |
| `scripts/code-sync.sh` | 检查并同步 `runner/` 与 `runner2/` 的业务代码 |

完整配置、环境自检和多账号说明见仓库根目录 [README.md](../README.md) 与 [MAINTAINING.md](../MAINTAINING.md)。
