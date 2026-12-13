# 维护说明

脚本直接和华为云、GitCode、鸿蒙站点的页面及接口打交道，平台改个字段或按钮就可能断。这份文档记的是出问题怎么查、平时怎么维护，以及改代码容易踩的坑。

## 排错顺序：登录态 -> 环境 -> 具体任务

大部分故障都在这三层里，按顺序查最省时间：

### 1. 登录态失效

面板显示「等待扫码」或日志里接口返回 HTML / `not-login`，直接去 `/scan.html` 重扫，先别急着改代码。

- 正常频率是一天掉 0~2 次。
- 如果一天掉十几次，查是不是同时起了两个守护在抢锁（比如 systemd 已经跑着 `hwcloud-login-daemon@main`，又手动跑了脚本），在日志里搜 `未取得浏览器互斥锁`。
- 网络切换时（如代理/TUN 抖动）可能出现 `ERR_NETWORK_CHANGED` 或 `grow-dataset` 偶发 `401 / code 10001`。`grow-api.mjs` 和 `login-daemon.mjs` 已做了重载重试与降级保留看板，偶尔出现一次不用管，持续出现再查网络。

### 2. 环境问题

启动报错、点任务没反应、扫码出不来二维码，先跑自检：

```bash
node control/doctor.mjs
```

缺依赖、缺系统库、Xvfb 没起、`DISPLAY` 没设，这一条全能看出来。

**浏览器版本不匹配**是这里最隐蔽的一类。playwright 把期望的浏览器版本写死在 `node_modules/playwright-core/browsers.json`，运行时按 revision 找目录，找不到就抛：

```
browserType.launch: Executable doesn't exist at
/root/.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell
```

目录里明明有 `chromium-1255`，但它要的是 `1228`。最常见诱因是这台机器同时装了 Python 版 playwright：两套共用 `~/.cache/ms-playwright`，谁后执行 `playwright install` 谁说了算，Python 侧装完就把 Node 侧要的版本顶掉了。

自检里「浏览器版本匹配」这一项会直接比对期望 revision 和实际目录，不匹配就报错并给修复命令。修复方式：

```bash
cd runner && npx playwright install chromium
```

如果想彻底避免两套互相覆盖，给 Node 侧单独指定缓存目录，例如在 systemd unit 或启动脚本里加：

```
Environment=PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright-node
```

然后重新执行一次 `npx playwright install chromium`。

> 这个坑曾经造成过线上故障：浏览器心跳每轮抛异常 → 异常冒泡让守护 `exit(1)` → systemd 拉起后巡检节流（当时还只在内存里）归零 → 立刻又补跑 → 再崩，形成每小时一轮的崩溃循环。现在守护侧已经做到「单轮异常不退出」且「巡检节流落盘」，但环境版本对不上时任务仍然跑不了，所以自检这一步不能省。

### 3. 单个任务失败

看对应日志，包括 `runner/logs/daily-YYYYMMDD.log`、`weekly-YYYYMMDD.log` 或面板里的任务日志：

- `未找到...按钮` / `clicked=false`：页面 DOM 改了，开浏览器看实际元素改选择器。
- `HTTP 401/403/404`：接口变了、PAT 过期或资格受限，去 DevTools 对一下线上真实请求。
- `动作已执行，但新版官方任务尚未确认完成`：以成长中心实际任务状态和积分流水为准，有时候平台延迟入账，隔几分钟刷新面板确认。

几个近期踩过的具体坑：

- **鸿蒙每日 Star (+30)**：成长中心任务 `evaluator=external_check`、`need_daily_star=true`，判据是「当天对 `harmony-practice-center` 下尚未 Star 的仓库产生新的 Star 动作」，且必须由鸿蒙侧 `POST /api/growth/tasks/gitcode-star/submit` 校验确认才会结算 +30。GitCode 对已 Star 仓库重复 POST 是幂等的，不会刷新 `starred_at` 也不计分；访问 `#practice-tasks` 还会在 Star 前自动发一次空校验导致负缓存，GitCode 到鸿蒙校验也存在 10 秒～3 分钟同步延迟，高频轮询会触发 HTTP 429。现行逻辑为：入口走 `/cases` 不提前污染缓存 → 从案例中心接口 `GET /api/cases` 全集筛选未 Star 仓 → Star 后本地记录当日已点仓，同日重跑直接复查、不白耗第二个仓 → 退避轮询 `gitcode-star/submit`，覆盖约 4 分钟并在遇 429 时额外退避。
- **两层保活与持久化 Profile**：登录守护 `runner/scripts/login-daemon.mjs` 采用两层递进保活。第一层走 `runner/scripts/session-refresh.mjs` 纯 HTTP 主动续期，依次请求 `authui/isLogin`、控制台与开发者中心 CAS 换票、带成长中心 `Referer` 的 `devdata/index/islogin` 换取最新 `ECO_CN_ID` 与 `csrf-eco`，最后用 `/user/info` 校验登录态和账号身份；如果控制台 CAS 刷新后漏掉 `Referer` 导致 `devdata` 返回 403，成长中心接口会报 401，因此必须保留该请求头。第二层走各账号独立的持久化 Chrome Profile 目录 `storage/chrome-profile` 兜底，并在每满 3 轮纯 HTTP 续期后顺带跑一次浏览器控制台心跳。扫码也在持久化 Profile 中完成，会自动点击浏览器端「信任此浏览器/设备」弹窗并在完成后立刻后台触发每日与每周补跑。保活间隔配置存放在 `state/keepalive.json`，默认 20 分钟，支持 10 到 180 分钟自定义并在 30 秒内热生效。
- **鸿蒙每周云端编译实践 +100**：入口在 `runner/scripts/harmony-cloud-practice.mjs`，已接入 `grow-v2-run.mjs weekly` 与面板控制区。脚本打开鸿蒙实践中心 `/cloud/version-select` 并选择免费「体验版」DevSpace，不消耗核时；遇到「临时凭据自动配置」弹窗时按标题白名单自动同意，等工作区就绪后点击「新建项目 → 创建」并轮询确认 `hm_weekly_case_experience` 到账。
- **面板排版、IAM 超时入口与 Grape 引导**：面板源码在 `panel/index.html`，快捷入口保留成长中心、服务器查看、扫码登录；登录态栏提供直达 IAM 安全设置 `https://console.huaweicloud.com/iam/#/securitySettings` 的「调大会话超时」按钮；控制区采用一键每日与一键每周双卡置顶、每日 5 列与每周 4 列桌面网格、移动端 2 列紧凑网格布局；一次性引导区通过 `control/grape-status.mjs` 纯 HTTP 查询成长中心 `grape_open_source` 与 Agent 站 `/api/github/status`，在不保存 GitHub 凭据且不占浏览器锁的前提下提供绑定引导、仓库直达与一键核验；下方「GitCode 授权与三站绑定」统一展示 PAT 令牌与三站绑定入口。改完 `panel/` 后必须跑 `bash control/deploy-panel.sh` 同步到静态目录并重启 `hw-points-panel`，再比对源码与部署目录 md5 确认生效；生产环境的 `panel/` 目录下不要留旧 `points-data*.json` 副本，免得命令行排查时遮蔽真实数据目录。
- **积分快照防抖**：`runner/scripts/points-snapshot.mjs` 在首次查询余额返回 `null` 且非明确网络抖动时，会等待 3 秒复查一次再判定登录态失效，减少瞬时接口抖动误报。
- **AI 云原生每日实践 (+30)**：入口在 `runner/scripts/cloudnative-daily.mjs`。从 `GET /api/v1/practices?page_size=100` 筛选 `start_button_enabled === true` 的实操案例，打开详情页浏览 35 秒，先把「开始实践」按钮滚动到视口中央再点击，触发 `POST /api/v1/practices/<id>/start` 计分。
- **每日流程起跑与漏跑兜底**：`daily-run.sh` 由 cron 在北京时间 **07:30** 准点触发。登录守护额外做一层巡检：从 07:30 起每 5 小时判断一次「今天有没有一条成功结束的完整每日流程」，有就跳过，没有才补跑；巡检前先确认该账号锁没被活进程持有，绝不和正在跑的任务抢浏览器。这样 cron 漏跑、机器重启、任务中途被杀都不会导致整天 0 分。补跑仍然走 `daily-run.sh`，脚本内部按官方 `isFinish` 逐项幂等。
- **AI 云原生每周提 Issue (+60)**：入口在 `runner/scripts/cloudnative-issue.mjs`，目标仓库为 `Lingxi-HandsOn/PracticeHub`。该站点 `aidevbp.developer.huaweicloud.com` 拥有独立的 GitCode OAuth 绑定库，不与 Agent 中心或鸿蒙中心互通；且其 `/api/v1/growth/*` 接口要求页面先通过 `/api/v1/auth/huawei/eui-session` 换取 JWT 并写入 `localStorage` 的 `practicehub.access_token`，裸 fetch 不带 Bearer 会返回 401。脚本会先检查站点绑定状态，未绑定时返回退出码 3 阻止白提；若此前在绑定前提过无效 Issue，绑定完成后重跑会自动补提一条有效 Issue。
- **Agent 每周 Star (+50)**：执行前通过 `probeAgentStarAvailability` 比对组织仓库全集与已 Star 集合，有剩余库存时执行，点完全部组织仓库后直接正常收手、不再置退出码 2 报失败，等官方上新仓自动恢复。
- **展览馆作品 (+200)**：`gallery-daily.sh` 只在每月 1~3 日由 `daily-run.sh` 触发，脚本内还会按本月是否已领做幂等。投稿活动 ID 到期或换活动时，需要更新 `gallery-daily.sh` 里的 `TRAINING_CAMP_ID` 并确认 `/v1/gallery/camps` 里该活动状态有效。遇到 `409 GALLERY.WORK.DUPLICATE` 会按「本月已存在、无需重复发布」正常收尾。
- **AI DevSpace (+30)**：针对「临时凭据自动配置」弹窗，脚本按 dialog 容器标题精确识别后自动同意，可设 `HWCLOUD_DEVSPACE_AUTO_AGREE_TEMP_CRED=0` 关闭；其他授权、实名认证、付费或核时确认弹窗仍一律拦截不自动点。

## 日常怎么看

不用天天守着，隔一两天扫一眼面板就行：

- 看顶部今日和本周积分增量，正常单号每日自动保底 110 分，每周自动保底 220 分，Agent 组织仍有未 Star 仓库时每周额外多 50 分；所有账号的 Agent 仓库点完后该周任务自动收手，不再标红失败。
- 日志和 `state/` 记录会自动滚动保留，不需要手动清。

## 改代码的规矩

1. **双账号目录保持一致**：改了 `runner/harmony-daily.mjs` 或 `runner/scripts/` 里的业务逻辑，必须同步到 `runner2/`，否则两个账号行为会漂移。用自带脚本检查和同步：
   ```bash
   bash runner/scripts/code-sync.sh check
   bash runner/scripts/code-sync.sh apply
   ```
   只有 `EXPECTED_DIFF` 白名单里的账号名、端口、目录等文件允许两边不同；改动 `daily-run.sh` 或 `weekly-run.sh` 等白名单文件时，必须手动在 `runner/` 和 `runner2/` 两边同步修改。
2. **不写死绝对路径**：Node 侧用 `runner/scripts/auth-utils.mjs` 里的 `dataDir()` 和 `control/paths.mjs` 里的 `ROOT`；Shell 侧按 `BASH_SOURCE` 推导目录。写死 `/root/hwcloud-grow` 会导致换机部署读不到数据。
3. **时间统一按上海时区**：接口返回时间是 UTC，直接复用 `grow-api.mjs` 里的 `utcToShanghaiDate` / `isTodayShanghai`，不要自己拿 UTC 字符串 `startsWith`，凌晨 0~8 点会算错天。
4. **页面点击**：Vue/React 组件尽量用 Playwright `locator.click()`，先滚入视口再点；裸 CDP 鼠标事件在部分组件上触发不了绑定。
5. **改完以真到账为准**：单独跑一遍改过的任务，去官方流水和面板确认 `isFinish=true` 且积分到账，不要只看进程退出码为 0。

## 新增或调整任务

新版任务的调度链路如下：

1. 在 `runner/scripts/` 写好实际执行脚本（必须幂等，先查任务状态再动作）。
2. 在 `runner/scripts/grow-v2-run.mjs` 里注册 `actions`、`tags` 和所属 `groups`，可选 `daily` / `weekly` / `monthly`。
3. 在 `control/tasks.mjs` 加面板任务项，涉及人工步骤则设 `manualOnly: true`。
4. 如需给三方 Agent 识别，同步更新 `manifest.json` 和 `skill/SKILL.md`，清单字段规范见 `docs/task-manifest-spec.md`。
5. 同步 `runner2/`：跑 `bash runner/scripts/code-sync.sh apply`。

## 改完提交前必跑

```bash
node control/doctor.mjs
bash runner/scripts/code-sync.sh check
bash control/deploy-panel.sh    # 改了 panel/ 前端时跑
```

## 常用命令

```bash
# 环境自检 / 一键启动
node control/doctor.mjs
bash control/bootstrap.sh

# 手动跑全套或刷新积分
bash runner/scripts/daily-run.sh
bash runner/scripts/weekly-run.sh
bash runner/scripts/refresh-points.sh

# 写入或更换 GitCode PAT
bash control/gitcode-token-set.sh main <PAT>
bash control/gitcode-token-set.sh acct2 <PAT>

# 查看 systemd 服务（如果按 systemd 部署）
systemctl status hw-points-panel
systemctl status hwcloud-login-daemon@main
systemctl status hwcloud-login-daemon-acct2

# 确认没有任务在跑时，手动释放卡住的浏览器锁
node runner/scripts/browser-lock.mjs release main
```
