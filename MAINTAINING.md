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

### 3. 单个任务失败

看对应日志（`runner/logs/daily-YYYYMMDD.log`、`weekly-YYYYMMDD.log` 或面板里的任务日志）：

- `未找到...按钮` / `clicked=false`：页面 DOM 改了，开浏览器看实际元素改选择器。
- `HTTP 401/403/404`：接口变了、PAT 过期或资格受限，去 DevTools 对一下线上真实请求。
- `动作已执行，但新版官方任务尚未确认完成`：以成长中心实际任务状态和积分流水为准，有时候平台延迟入账，隔几分钟刷新面板确认。

几个近期踩过的具体坑：

- **鸿蒙每日 Star (+30)**：成长中心任务 `evaluator=external_check`、`need_daily_star=true`，判据是「当天对 `harmony-practice-center` 下尚未 Star 的仓库产生新的 Star 动作」，且必须由鸿蒙侧 `POST /api/growth/tasks/gitcode-star/submit` 校验确认才会结算 +30。GitCode 对已 Star 仓库重复 POST 是幂等的（不刷新 `starred_at`、不计分）；另外访问 `#practice-tasks` 会在 Star 前自动发一次空校验导致负缓存，GitCode 到鸿蒙校验也存在 10 秒～3 分钟同步延迟（高频轮询会触发 HTTP 429）。现行逻辑为：入口走 `/cases` 不提前污染缓存 → 从案例中心接口（`GET /api/cases`）全集筛选未 Star 仓 → Star 后本地记录当日已点仓（同日重跑直接复查、不白耗第二个仓）→ 退避轮询 `gitcode-star/submit`（覆盖约 4 分钟，遇 429 额外退避）。
- **展览馆作品 (+200)**：`gallery-daily.sh` 只在每月 1~3 日由 `daily-run.sh` 触发（脚本内还会查本月是否已领）。投稿活动 ID 到期或换活动时，需要更新 `gallery-daily.sh` 里的 `TRAINING_CAMP_ID`（并确认 `/v1/gallery/camps` 里该活动状态有效）。遇到 `409 GALLERY.WORK.DUPLICATE` 会按「本月已存在、无需重复发布」正常收尾。
- **AI DevSpace (+30)**：针对「临时凭据自动配置」弹窗（把当前登录用户的临时 AK/SK 注入自己的体验沙箱），脚本按 dialog 容器标题精确识别后自动同意（可设 `HWCLOUD_DEVSPACE_AUTO_AGREE_TEMP_CRED=0` 关闭）；其他授权、实名认证、付费/核时确认弹窗仍一律拦截不自动点。

## 日常怎么看

不用天天守着，隔一两天扫一眼面板就行：

- 看顶部今日/本周积分增量，正常单号每日 80 分，每周一多出 Agent 任务 110 分（账号如果把 `agent-best-practices` 组织下的仓库全 Star 完了，周 Star 任务自然不再产生分）。
- 日志和 `state/` 记录会自动滚动保留，不需要手动清。

## 改代码的规矩

1. **双账号目录保持一致**：改了 `runner/harmony-daily.mjs` 或 `runner/scripts/` 里的业务逻辑，必须同步到 `runner2/`，否则两个账号行为会漂移。用自带脚本检查和同步：
   ```bash
   bash runner/scripts/code-sync.sh check
   bash runner/scripts/code-sync.sh apply
   ```
   只有账号名、端口、目录等白名单文件（`EXPECTED_DIFF`）允许两边不同；改动 `daily-run.sh` / `weekly-run.sh` 等白名单文件时，必须手动在 `runner/` 和 `runner2/` 两边同步修改。
2. **不写死绝对路径**：Node 侧用 `runner/scripts/auth-utils.mjs` 里的 `dataDir()` 和 `control/paths.mjs` 里的 `ROOT`；Shell 侧按 `BASH_SOURCE` 推导目录。写死 `/root/hwcloud-grow` 会导致换机部署读不到数据。
3. **时间统一按上海时区**：接口返回时间是 UTC，直接复用 `grow-api.mjs` 里的 `utcToShanghaiDate` / `isTodayShanghai`，不要自己拿 UTC 字符串 `startsWith`，凌晨 0~8 点会算错天。
4. **页面点击**：Vue/React 组件尽量用 Playwright `locator.click()`，先滚入视口再点；裸 CDP 鼠标事件在部分组件上触发不了绑定。
5. **改完以真到账为准**：单独跑一遍改过的任务，去官方流水和面板确认 `isFinish=true` 且积分到账，不要只看进程退出码为 0。

## 新增或调整任务

新版任务的调度链路如下：

1. 在 `runner/scripts/` 写好实际执行脚本（必须幂等，先查任务状态再动作）。
2. 在 `runner/scripts/grow-v2-run.mjs` 里注册 `actions`、`tags` 和所属 `groups`（`daily` / `weekly` / `monthly`）。
3. 在 `control/tasks.mjs` 加面板任务项（如涉及人工步骤设 `manualOnly: true`）。
4. 如需给三方 Agent 识别，同步更新 `manifest.json`（规范见 `docs/task-manifest-spec.md`）和 `skill/SKILL.md`。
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
