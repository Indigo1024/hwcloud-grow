# hwcloud-grow

一套自己折腾并长期挂在服务器上跑的华为云开发者成长中心自动任务工具，带一个手机和电脑都能顺手打开的本地 Web 面板。

当初写它其实很简单：华为云成长中心切到新版 `https://grow.developer.huaweicloud.com/` 之后，签到、DevSpace、鸿蒙案例、Agent 实践中心、AI 云原生实践中心分散在好几个子站里，每天手工点一圈太费神，干脆把能稳定自动化的部分都收进脚本，再配一个看板，隔一两天扫一眼分数和日志就行。

## 用之前先知道两件实在事

这套脚本不是那种配完就能扔着不管一年的全自动外挂，有两个平台机制绕不开，提前心里有数会省很多排查时间：

1. **华为云登录态支持两层保活，同时保留扫码自愈入口**  
   华为云 IAM 默认 60 分钟空闲后会回收主 SSO 票据，旧版只查成长中心接口容易在 90 分钟左右被踢。现在登录守护升级为两层递进保活：第一层先用纯 HTTP 走 `authui/isLogin`、控制台与开发者中心 CAS 换票以及 `devdata` 续期接口，直接刷新主 SSO 倒计时与成长中心票据，不频繁拉起浏览器；纯 HTTP 续期未确认或每满 3 轮时，再由第二层各账号独立的持久化 Chrome Profile 兜底并执行控制台心跳。  
   保活频率默认 20 分钟，支持在面板或命令行里随时改到 10 到 180 分钟并在 30 秒内热生效，全程不保存账号密码，坚持纯扫码安全模型。如果想进一步拉长单次登录寿命，顺手去华为云控制台的「IAM → 安全设置」把默认 60 分钟会话超时调大即可，最高可设 24 小时。  
   部署到服务器时把面板挂到手机能访问的地址就行，公网 IP、反代、cloudflared 或 frp 都可以，默认端口 `4173`。遇到服务端强制超时掉线时，面板顶部会提示等待扫码，打开 `/scan.html` 用华为云 App 扫一下，守护接回登录态后会自动把当天和本周漏掉的任务补跑完，所有任务均带幂等校验，补跑不会重复提交。
2. **三个实践中心的 GitCode 绑定各自独立**  
   鸿蒙开发实践中心、Agent 开发实践中心和 AI 云原生开发实践中心各管各的 GitCode OAuth 绑定库，互不相通。本机只需要填一份 GitCode 个人访问令牌，但在哪一个实践中心拿分，就得用对应的华为云账号去那个站点点一次授权绑定；多账号挂机时注意一一对应，别绑串了。

如果想进一步摸索怎么降低掉线频率，可以顺手看看 [docs/持久化改造备忘录.md](docs/持久化改造备忘录.md)。如果某天发现一天掉十几次，多半是机器上同时起了两个守护在抢同一把浏览器锁，去日志里搜 `未取得浏览器互斥锁` 基本一抓一个准。

## 现在能替你干哪些活

目前只调度新版成长中心的任务。老版本里的论坛发文、实验、微认证、码道问答这些旧脚本留在仓库里备用，默认不会跑。

| 周期 | 任务 | 积分 | 怎么跑 |
|---|---|---:|---|
| 每日 | 签到 | 10 | 自动，入口 `grow-v2-run.mjs checkin` |
| 每日 | 体验 AI DevSpace | 30 | 自动，遇到「临时凭据自动配置」弹窗按标题精确识别后同意，其余授权弹窗一律拦下 |
| 每日 | 浏览鸿蒙案例 | 10 | 自动，入口 `harmony-daily.mjs --view-only` |
| 每日 | Star 鸿蒙案例仓 | 30 | 自动，走 GitCode PAT，从案例中心全集挑未 Star 仓库，点完后退避轮询官方校验 |
| 每日 | 体验 AI 云原生实践案例 | 30 | 自动，在 `aidevbp.developer.huaweicloud.com` 浏览实操案例 35 秒并点击「开始实践」 |
| 每周 | Star Agent 实践中心代码仓 | 50 | 自动，跑前先查组织仓库库存，有新仓就点，全点满后正常收手、不报红 |
| 每周 | 给 Agent 实践中心提 Issue | 60 | 自动，走 GitCode PAT |
| 每周 | 给 AI 云原生实践中心提 Issue | 60 | 自动，给 `Lingxi-HandsOn/PracticeHub` 提有效 Issue，需在云原生站先做一次 GitCode 授权 |
| 每周 | 鸿蒙案例云端编译实践 | 100 | 自动，走免费「体验版」DevSpace 创建实践项目并核验到账，不消耗核时 |
| 每月 | 作品展览馆发布作品 | 200 | 自动，每月 1 到 3 日随每日流程顺带触发，需要配置作品仓和 AK/SK |
| 一次性 | Star 开源项目 Grape | 50 | 人工，需要浏览器绑定 GitHub |
| 一次性 | 报名华为 ICT 大赛创新赛 | 350 | 人工，涉及实名和个人信息 |

按单账号算下来，每天自动保底 110 分，每周自动保底 220 分；Agent 组织里还有没 Star 过的仓库时，每周还能再多拿 50 分，月初展览馆的 200 分另算。所有任务成败都不迷信脚本退出码，最终一律以官方任务状态 `isFinish` 和积分流水到账为准。

## 面板里有什么

把服务起起来之后，打开面板能看到几块常用内容，电脑和手机上都做了适配：

- **顶部总览与账号切换**：随时切主号和第二账号，一眼看清当前总分、今日增量、本周增量和任务完成度。
- **自动化控制**：顶部整合运行状态、每日与每周定时开关及保活间隔选择器，默认 20 分钟并支持 10 到 180 分钟自定义热生效；登录态栏内置「调大会话超时」直达 IAM 安全设置的快捷入口；下方把一键每日、一键每周并排放在最前，每日 5 项、每周 4 项、每月与工具及一次性引导任务分区对齐，其中 Grape 开源仓支持实时检测 GitHub 绑定状态与一键核验到账，桌面、平板与手机端均独立适配。
- **GitCode 授权与三站绑定**：集中管理 PAT 令牌，并把鸿蒙、Agent、AI 云原生三个实践中心的绑定入口和说明并排放好，其中鸿蒙支持直接检测绑定状态和实时取授权链接。
- **每日增量图与最近流水**：按当天实际入账明细汇总每日增量，方便核对有没有漏分。

## 准备环境

- Node.js 18 及以上
- Python 3，跑 `panel-server.py`，纯标准库，不用装第三方包
- Playwright Chromium 以及对应的系统依赖库，大概占 400MB 磁盘
- 没有桌面的 Linux 服务器需要装 `Xvfb`，因为华为云扫码登录必须用有头浏览器，无头模式拿不到二维码

## 上手步骤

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

如果只跑了 `npm install` 忘了装 Chromium，面板能正常打开，但点任务和扫码都会报错。装完先跑一次自检最稳妥：

```bash
node control/doctor.mjs
```

自检会真的拉起一次无头浏览器检查系统库，缺什么按终端提示补就行。

### 2. 无桌面服务器起一个 Xvfb

本地有桌面环境可以直接跳过这一步。

```bash
apt install -y xvfb
Xvfb :99 -screen 0 1280x900x24 -ac +extension GLX +extension RENDER -noreset &
export DISPLAY=:99
```

打算长期挂机的话，建议把 Xvfb 写成 systemd 服务，免得进程意外退出后扫码页一直黑屏。

### 3. 启动面板和登录守护

```bash
bash control/bootstrap.sh            # 自检通过后启动面板和登录守护，默认端口 4173
bash control/bootstrap.sh --check    # 只检查环境，不启动服务
```

打开 `http://<主机>:4173/`，点账号条里的「加账号」或者直接进 `/scan.html`，用华为云 App 扫码登录即可。习惯在终端里操作的也可以直接跑：

```bash
cd runner && npm run login
```

### 4. 配好 GitCode PAT 和三站授权

鸿蒙 Star、Agent 仓 Star 和 Issue、AI 云原生提 Issue 都走 GitCode OpenAPI，不需要维持 GitCode 的浏览器登录态。去 GitCode 创建一个个人访问令牌，在面板 `/gitcode.html` 页面里粘进去，或者直接用命令行写入：

```bash
bash control/gitcode-token-set.sh main <你的GitCode_PAT>
# 需要第二账号时再配一份
bash control/gitcode-token-set.sh acct2 <第二账号的GitCode_PAT>
```

主号令牌保存在 `~/.gitcode/auth.toml`，第二账号保存在 `~/.gitcode-acct2/auth.toml`，文件权限固定 600。

配完令牌后，回到面板的「GitCode 授权与三站绑定」卡片，按需把下面三个站点的 GitCode 授权点一遍：

- 鸿蒙开发实践中心：`https://harmonybp.developer.huaweicloud.com/#practice-tasks`，也可以直接在面板里点按钮实时取授权链接
- Agent 开发实践中心：`https://hands-on-agent.developer.huaweicloud.com/#tasks`
- AI 云原生开发实践中心：`https://aidevbp.developer.huaweicloud.com/#tasks`

### 5. 手动跑一次，确认没问题再挂定时

```bash
bash runner/scripts/daily-run.sh              # 每日全套，每月 1~3 日顺带跑展览馆
bash runner/scripts/weekly-run.sh             # 每周全套：Agent Star + Agent Issue + AI 云原生 Issue + 鸿蒙云端编译实践
bash runner/scripts/refresh-points.sh         # 只刷新面板积分数据，不跑任务

# 单独补跑某一项，在 runner/ 目录下执行
cd runner
node scripts/grow-v2-run.mjs checkin
node scripts/grow-v2-run.mjs devspace
node scripts/grow-v2-run.mjs harmony-star
node scripts/grow-v2-run.mjs cloudnative-daily
node scripts/grow-v2-run.mjs cloudnative-issue
node scripts/grow-v2-run.mjs harmony-practice
node scripts/grow-v2-run.mjs gallery

# 命令行查看或调整保活间隔，以及手工验证纯 HTTP 续期
node control/control-cli.mjs keepalive get
node control/control-cli.mjs keepalive set 20
(cd runner && node scripts/session-refresh.mjs)
```

定时任务参考，按北京时间 `TZ=Asia/Shanghai` 配置：

```cron
30 7 * * *    /path/to/hwcloud-grow/runner/scripts/daily-run.sh
0 9 * * 1     /path/to/hwcloud-grow/runner/scripts/weekly-run.sh
7,37 * * * *  /path/to/hwcloud-grow/runner/scripts/refresh-points.sh
```

每日流程从北京时间 **07:30** 起跑。跑完之后由登录守护接着做兜底巡检：从 07:30 起每 5 小时看一次「今天有没有一条成功的每日流程」，已经跑过就什么都不做，没跑过才补跑一次。所以即使 cron 漏跑、机器重启，或者任务跑到一半被中断，当天也不会整天空着。巡检前会先看该账号锁是否还被活进程持有，绝不会和正在跑的任务抢浏览器。

如果要同时挂两个号，给 `runner2/` 同样装一遍依赖，cron 里对应指向 `runner2/scripts/` 就行，默认账号标识是 `acct2`。第二个号的每日流程建议晚两分钟起跑，避开同时开浏览器。

## 数据目录和部署习惯

`panel-server.py` 默认直接读写项目下的 `panel/` 目录。如果你的静态文件单独托管在别的目录，设置环境变量 `HWCLOUD_DATA_DIR` 或 `PANEL_STATIC_DIR` 即可；改完前端页面后跑一次 `bash control/deploy-panel.sh` 就能把页面同步过去并重启面板服务。

## 仓库里各目录的作用

| 路径 | 干什么用 |
|---|---|
| `runner/` | 主账号 `main` 的执行目录，所有任务脚本都在 `runner/scripts/` 里 |
| `runner2/` | 第二账号 `acct2` 的执行目录，业务逻辑与 `runner/` 保持同步 |
| `control/` | 面板控制层，包括环境自检、启动引导、任务注册、定时开关和授权接口 |
| `panel/` | Web 面板前端页面，含 `index.html`、`scan.html`、`gitcode.html` |
| `panel-server.py` | 面板 HTTP 服务，托管静态页和本地控制 API |
| `manifest.json` | 成长中心任务清单，给外部 Agent 读取用 |
| `skill/SKILL.md` | 外部 Agent 执行指引 |
| `spec/` | Agent 发现协议与清单规范，见 `spec/grow-agents.json` |
| `docs/` | 迁移记录、架构备忘和踩坑笔记 |
| `MAINTAINING.md` | 日常排错步骤、双号同步方法和改代码约定 |

## 碰到问题先看这几条

先跑一次环境自检，大部分问题它能直接告诉你怎么修：

```bash
node control/doctor.mjs
```

- **面板能打开，点任务没反应或者报缺依赖**：多半是 `runner/` 里只跑了 `npm install`，漏了 `npx playwright install chromium` 或 `install-deps`。
- **报 `Executable doesn't exist at .../chromium_headless_shell-XXXX/...`**：playwright 找不到它期望的浏览器版本，通常是缓存目录里的 chromium 版本被换掉了。最常见的原因是这台机器同时装了 Python 版 playwright，在别处执行 `playwright install` 会覆盖同一个缓存目录 `~/.cache/ms-playwright`，把 Node 侧要的版本顶掉。修复：回到 `runner/` 重新执行 `npx playwright install chromium`。想彻底避免两套互相覆盖，可以给 Node 侧单独指定缓存目录，例如在 systemd 或启动脚本里设 `PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright-node`，再重新装一次。
- **扫码页空白或一直占位图**：没装 Chromium，或者没设置 `DISPLAY`、Xvfb 没起。
- **提示找不到已保存登录态**：还没扫过码，去 `/scan.html` 扫一遍即可。
- **鸿蒙 Star 跑完没立刻加分**：先核对 PAT 和鸿蒙站绑定的 GitCode 是不是同一个号。GitCode 点完 Star 同步到鸿蒙接口通常有 10 秒到 3 分钟延迟，脚本会自动退避轮询校验，并记住当天点过的仓，不会傻傻连点好几个仓。
- **AI 云原生提 Issue 提示未绑定**：去 `https://aidevbp.developer.huaweicloud.com/#tasks` 单独点一次「前往 GitCode 授权绑定」。未绑定前脚本会主动停下，避免白提一条不计分的 Issue。
- **日志里报失败，但分数好像涨了**：去 `runner/logs/` 翻一下当天日志，顺手核对成长中心流水，偶尔是官方接口返回慢导致超时，实际已经结算。
- **任务每天重复跑很多次、日志里反复出现同一个报错**：多半是登录守护在崩溃后被 systemd 反复拉起。守护本身已经做到单轮异常不退出，但如果你跑的是更早的版本，先升级；升级后仍有循环，去看 `runner/logs/login-daemon-*.log` 里每轮开头那行报错，按上面第一条对症处理。

更细的排错套路和二开约定都写在 [MAINTAINING.md](MAINTAINING.md) 里。

## 许可证

MIT
