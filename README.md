# hwcloud-grow

华为云开发者成长中心（`https://grow.developer.huaweicloud.com/`）自动化任务脚本 + 本地 Web 面板。

涵盖新版成长中心可自动化的每日 / 每周 / 每月任务，带积分看板、扫码登录页、多账号支持和定时调度。

## 先说最重要的：登录态会过期，必须能扫码

华为云 SSO 会话的有效期由服务端控制，客户端改 cookie 过期时间没用，也没法靠高频保活绕过（反而容易触发限流）。正常情况下一个账号每天掉 0~2 次，偶尔能连撑一两天。

如果一天掉十几次，多半是有多个进程在抢同一把浏览器锁，去日志里搜 `未取得浏览器互斥锁`。

所以放到服务器上跑时，先把两件事准备好：

1. 面板能从手机打开（公网 IP、反向代理、cloudflared 或 frp 都行），扫码入口是 `http://<主机>:<端口>/scan.html`（默认端口 `4173`）。
2. 登录守护常驻。掉线时面板顶部会变「等待扫码」，扫完守护自动接回并立即补跑当日任务（不用重启服务，也不必手动去点）；任务本身都按官方任务状态与积分流水幂等，补跑不会重复提交。

想尝试进一步降低掉线频率，可以看 [docs/持久化改造备忘录.md](docs/持久化改造备忘录.md)。

## 任务清单与边界

成长中心已切到新版 `https://grow.developer.huaweicloud.com/`。旧站（BBS 发文、实验、微认证、码道问答等）不再进新版调度，旧代码保留但不默认运行。

| 周期 | 任务 | 积分 | 处理方式 |
|---|---|---:|---|
| 每日 | 签到 | 10 | 自动（`grow-v2-run.mjs checkin`） |
| 每日 | AI DevSpace | 30 | 自动（「临时凭据自动配置」弹窗经本人授权后自动同意，其他授权弹窗仍拦） |
| 每日 | 鸿蒙案例浏览 | 10 | 自动（`harmony-daily.mjs --view-only`） |
| 每日 | 鸿蒙案例仓 Star | 30 | 自动（需配置 GitCode PAT；从案例中心全集选未 Star 仓库，退避轮询官方校验） |
| 每周 | Agent 实践中心仓 Star | 50 | 自动（需配置 GitCode PAT，且组织内还有未 Star 仓库） |
| 每周 | Agent 实践中心提 Issue | 60 | 自动（需配置 GitCode PAT） |
| 每周 | 鸿蒙案例云端编译实践 | 100 | 人工（面板标 `manualOnly`，需云端编译且涉及核时/授权） |
| 每月 | 展览馆发布作品 | 200 | 自动（`gallery-daily.sh`，每月 1~3 日随每日流程触发；需配置作品仓和 AK/SK 环境） |
| 一次性 | GitHub Grape Star | 50 | 人工（需浏览器 OAuth 绑定 GitHub） |
| 一次性 | ICT 创新赛报名 | 350 | 人工（涉及实名认证与个人信息） |

单账号每日自动 80 分，每周自动额外 110 分，月度展览馆 200 分另算。所有任务都以官方任务状态（`isFinish`）和积分流水为准，脚本退出码不直接当成已到账。

## 环境要求

- Node.js >= 18
- Python 3（仅标准库，用来跑 `panel-server.py`）
- Playwright Chromium 及系统库（约 400MB 磁盘）
- 无桌面 Linux 服务器需要 `Xvfb`（扫码登录必须用有头浏览器，无头拿不到二维码）

## 安装和启动

### 1. 拉代码并装依赖

```bash
git clone --depth 1 https://github.com/Indigo1024/hwcloud-grow.git
cd hwcloud-grow

cd runner
npm install
npx playwright install chromium
npx playwright install-deps chromium   # Debian/Ubuntu
cd ..
```

如果只做了 `npm install` 没装 Chromium，面板能打开，但点任务和扫码都会报错。装完先跑一遍自检：

```bash
node control/doctor.mjs
```

`doctor.mjs` 会真拉一次无头浏览器检查系统库是否齐备，缺什么直接按输出补。

### 2. 服务器配 Xvfb（有桌面跳过）

```bash
apt install -y xvfb
Xvfb :99 -screen 0 1280x900x24 -ac +extension GLX +extension RENDER -noreset &
export DISPLAY=:99
```

长期跑建议做成 systemd 服务，免得 Xvfb 崩了扫码全黑。

### 3. 启动面板与登录守护

```bash
bash control/bootstrap.sh            # 自检通过后启动面板（默认 4173 端口）和登录守护
bash control/bootstrap.sh --check    # 只检查不启动
```

浏览器打开 `http://<主机>:4173/`，点右上角加账号或直接打开 `/scan.html` 用华为云 App 扫码。也可以在命令行手动扫一次：

```bash
cd runner && npm run login
```

### 4. 配置 GitCode PAT（鸿蒙 Star / Agent Star / Issue 必需）

Star 和提 Issue 走 GitCode OpenAPI，不用维护 GitCode 浏览器会话。在 GitCode 生成一个个人访问令牌，通过面板 `/gitcode.html` 填进去，或者直接命令写入：

```bash
bash control/gitcode-token-set.sh main <你的GitCode_PAT>
# 第二账号：
bash control/gitcode-token-set.sh acct2 <第二账号的GitCode_PAT>
```

令牌写入 `~/.gitcode/auth.toml`（第二账号 `~/.gitcode-acct2/auth.toml`），权限 600。

### 5. 手动跑任务 / 配定时

手动跑完整每日、每周或单项任务：

```bash
bash runner/scripts/daily-run.sh              # 每日全套（每月 1~3 日顺带跑展览馆）
bash runner/scripts/weekly-run.sh             # 每周 Agent Star + Issue
bash runner/scripts/refresh-points.sh         # 只刷新面板积分，不跑任务

# 单独补跑某一项（在 runner/ 目录下）
cd runner
node scripts/grow-v2-run.mjs checkin
node scripts/grow-v2-run.mjs devspace
node scripts/grow-v2-run.mjs harmony-star
node scripts/grow-v2-run.mjs gallery
```

cron 示例（按北京时间 `TZ=Asia/Shanghai`）：

```cron
30 0 * * *   /path/to/hwcloud-grow/runner/scripts/daily-run.sh
0 9 * * 1    /path/to/hwcloud-grow/runner/scripts/weekly-run.sh
7,37 * * * * /path/to/hwcloud-grow/runner/scripts/refresh-points.sh
```

多账号部署把 `runner2/` 同样装好依赖，cron 里对应指向 `runner2/scripts/` 即可，默认账号 ID 为 `acct2`。

## 面板与数据目录

`panel-server.py` 默认读写 `<项目根>/panel` 下的状态和积分 JSON。如果需要放到独立静态目录，设环境变量 `HWCLOUD_DATA_DIR`（或 `PANEL_STATIC_DIR`），改完前端页面可用 `bash control/deploy-panel.sh` 同步。

## 目录结构

| 路径 | 说明 |
|---|---|
| `runner/` | 主账号（`main`）执行器，核心脚本在 `runner/scripts/` |
| `runner2/` | 第二账号（`acct2`）执行器，业务代码应与 `runner/` 保持一致 |
| `control/` | 面板控制层：自检（`doctor.mjs`）、启动（`bootstrap.sh`）、任务注册（`tasks.mjs`）、调度开关与扫码/令牌接口 |
| `panel/` | Web 面板前端（`index.html`、`scan.html`、`gitcode.html`） |
| `panel-server.py` | 面板 HTTP 服务（静态页 + 控制 API） |
| `manifest.json` | 成长中心任务清单（供 Agent 读取） |
| `skill/SKILL.md` | 三方 Agent 执行说明 |
| `spec/` | Agent 发现协议与清单规范（`spec/grow-agents.json`） |
| `docs/` | 迁移记录、架构备忘与历史调研笔记 |
| `MAINTAINING.md` | 日常排错、双账号同步与修改规范 |

## 常见报错

- **面板打得开，点任何任务都没反应 / 报依赖缺失**：`runner/` 里没跑全 `npm install` + `npx playwright install chromium` + `install-deps`。
- **扫码页一直空白或占位图**：没装 Chromium，或者没设 `DISPLAY`（Xvfb 没起）。
- **提示「未找到账号 xxx 的已保存登录态」**：还没扫过码，去 `/scan.html` 扫一次。
- **鸿蒙 Star 没加分**：确认 `~/.gitcode/auth.toml` 已写好 PAT，且华为云账号已绑定同一个 GitCode 账号。GitCode Star 后同步到鸿蒙校验接口通常有 10 秒～3 分钟延迟，脚本会自动退避轮询官方校验并记录当日已 Star 仓库，避免重复消耗仓库或撞限流。
- **任务跑完显示失败**：先去 `runner/logs/` 看当天日志，顺手在成长中心核对流水，有时候是接口超时但实际已经入账。

日常排错和改代码约定见 [MAINTAINING.md](MAINTAINING.md)。

## 许可证

MIT
