---
name: huaweicloud-grow
description: |
  华为云开发者成长中心（grow.developer.huaweicloud.com）自动任务执行 Skill。克隆仓库后在 runner/ 目录调用新版调度脚本完成每日/每周/每月可自动化任务。
  Triggers: 成长中心、grow、huaweicloud-grow、开发者成长、签到、自动做任务、拿积分
version: 2.0.0
---

# huaweicloud-grow

面向三方 Agent 的执行说明，对应新版成长中心 `https://grow.developer.huaweicloud.com/`。

不要用 curl / WebFetch 直接去抓网页模拟做任务——任务依赖本机 Playwright 执行器和本地登录态，先把仓库克隆下来按步骤跑。

## 仓库位置

- 仓库：`https://github.com/Indigo1024/hwcloud-grow.git`
- 任务清单：`manifest.json`
- 执行器：`runner/`，第二账号在 `runner2/`
- 自检与控制脚本：`control/`

## 执行步骤

### 1. 拉取或更新仓库并检查依赖

```bash
git clone --depth 1 https://github.com/Indigo1024/hwcloud-grow.git
cd hwcloud-grow
```

已有目录时直接拉新：

```bash
cd hwcloud-grow && git pull --ff-only
```

首次安装依赖并跑环境自检：

```bash
cd runner
npm install
npx playwright install chromium
npx playwright install-deps chromium   # Linux 服务器常用
cd ..
node control/doctor.mjs
```

无桌面 Linux 需要先起 `Xvfb :99` 并 `export DISPLAY=:99`，否则扫码登录拿不到二维码。

### 2. 登录华为云（仅首次或 Cookie 失效时）

```bash
cd runner && npm run login
```

会拉起有头浏览器展示二维码，由用户用华为云 App 扫码，登录态写入 `runner/storage/huaweicloud-auth.json`。如果已有有效登录态，跳过此步。

如果任务包含鸿蒙 Star 或 Agent 仓 Star / Issue，还需要先配置 GitCode PAT（个人访问令牌）：

```bash
bash control/gitcode-token-set.sh main <GitCode_PAT>
```

### 3. 执行任务

跑完不需要每项停下来问用户，按需直接执行：

```bash
# 每日全套：签到 + AI DevSpace + 鸿蒙浏览 + 鸿蒙 Star + AI 云原生实践；每月 1~3 日顺带尝试展览馆
bash runner/scripts/daily-run.sh

# 每周全套：Agent 仓 Star + Agent 提 Issue + AI 云原生提 Issue + 鸿蒙云端编译实践
bash runner/scripts/weekly-run.sh

# 单独补跑某一项，在 runner/ 目录下执行
cd runner
node scripts/grow-v2-run.mjs checkin
node scripts/grow-v2-run.mjs devspace
node scripts/grow-v2-run.mjs harmony-view
node scripts/grow-v2-run.mjs harmony-star
node scripts/grow-v2-run.mjs cloudnative-daily
node scripts/grow-v2-run.mjs agent-star
node scripts/grow-v2-run.mjs agent-issue
node scripts/grow-v2-run.mjs cloudnative-issue
node scripts/grow-v2-run.mjs harmony-practice
node scripts/grow-v2-run.mjs gallery
```

执行完后刷新一次积分快照，`daily-run.sh` 和 `weekly-run.sh` 末尾已自动调用：

```bash
bash runner/scripts/refresh-points.sh
```

汇报结果时，以官方任务状态 `isFinish` 和积分明细为准，不要把进程退出码 0 直接说成已到账；遇到登录态失效、缺少 PAT、资格受限或接口报错时如实说明。

## 新版任务列表

| 周期 | 标识 | 任务 | 积分 | 说明 |
|---|---|---|---:|---|
| 每日 | `checkin` | 每日签到 | 10 | 自动 |
| 每日 | `devspace` | 体验 AI DevSpace | 30 | 自动；「临时凭据自动配置」弹窗经本人授权自动同意 |
| 每日 | `harmony-view` | 浏览鸿蒙案例 | 10 | 自动 |
| 每日 | `harmony-star` | Star 鸿蒙案例仓 | 30 | 自动，需 GitCode PAT；从案例中心挑未 Star 仓并退避轮询官方校验 |
| 每日 | `cloudnative-daily` | 体验 AI 云原生实践案例 | 30 | 自动，浏览实操案例 35 秒并点击「开始实践」 |
| 每周 | `agent-star` | Star Agent 实践中心仓 | 50 | 自动，需 GitCode PAT，执行前探测库存，点完自动收手 |
| 每周 | `agent-issue` | 给 Agent 实践中心仓提 Issue | 60 | 自动，需 GitCode PAT |
| 每周 | `cloudnative-issue` | 给 AI 云原生实践中心提 Issue | 60 | 自动，需 GitCode PAT 并在云原生站单独授权绑定 |
| 每月 | `gallery` | 展览馆发布作品 | 200 | 自动（每月 1~3 日窗口），需配置作品仓和 AK/SK |
| 每周 | `harmony-practice` | 鸿蒙案例云端编译实践 | 100 | 自动，走免费「体验版」DevSpace 创建实践项目并核验到账，不消耗核时 |
| 一次性 | `grape-star` | GitHub Grape Star | 50 | 人工任务，禁止自动触发 |
| 一次性 | `ict-signup` | ICT 创新赛报名 | 350 | 人工任务，禁止自动触发 |

## 安全边界

- 不要替用户点击实名认证、付费/核时确认弹窗，以及「临时凭据自动配置」之外的任何授权同意框。
  「临时凭据自动配置」是把本人临时 AK/SK 注入自己的 AI 开发者空间沙箱（不落第三方），已获本人授权，可自动同意；可用 `HWCLOUD_DEVSPACE_AUTO_AGREE_TEMP_CRED=0` 关闭。
- `manual_only: true` 的任务（Grape Star、ICT 报名）不要尝试自动绕过或上报。
- 不要在命令输出或日志里回显 Cookie、AK/SK 或 GitCode PAT 原文。
