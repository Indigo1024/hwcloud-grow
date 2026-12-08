# 新成长中心（grow-v2）迁移记录

- 新版官网：https://grow.developer.huaweicloud.com/
- 旧站（仅作历史查询）：https://developer.huaweicloud.com/grow

## 任务与适配状态

| 周期 | 任务 | 积分 | 现状 |
|---|---|---:|---|
| 每日 | 签到 `daily_login` | 10 | 已上线，`grow-v2-run.mjs checkin` |
| 每日 | 体验 AI DevSpace `ai_devspace_try` | 30 | 已上线，走 `devspace-py-style.mjs`；按弹窗标题自动同意「临时凭据自动配置」，其他授权弹窗仍拦 |
| 每日 | 浏览鸿蒙案例 30 秒 `hm_daily_case_view` | 10 | 已上线，`harmony-daily.mjs --view-only` |
| 每日 | Star 鸿蒙案例仓 `hm_star_case_repo` | 30 | 已上线，从案例中心全集选未 Star 仓并退避轮询官方校验 |
| 每日 | 体验 AI 云原生实践案例 `ai_native_daily_case` | 30 | 已上线，走 `cloudnative-daily.mjs`，浏览 35 秒后点击「开始实践」 |
| 每周 | Star Agent 实践中心仓 `star_practice_repo` | 50 | 已上线，执行前探测上游库存，点完组织仓库自动收手不报失败 |
| 每周 | Agent 实践中心提 Issue `issue_feedback_practice_repo` | 60 | 已上线，走 `agent-run.mjs`，需 GitCode PAT |
| 每周 | AI 云原生实践中心提 Issue `ai_native_weekly_issue` | 60 | 已上线，走 `cloudnative-issue.mjs`，需在云原生站单独完成 GitCode OAuth 绑定 |
| 每周 | 鸿蒙案例云端编译打包 `hm_weekly_case_experience` | 100 | 已上线，走 `harmony-cloud-practice.mjs`，通过免费体验版 DevSpace 创建实践项目并核验到账，不消耗核时 |
| 每月 | 展览馆发布作品 `publish_work_gallery` | 200 | 已上线，走 `gallery-daily.sh` 脚本直连，每月 1~3 日随 `daily-run.sh` 触发并按月幂等 |
| 一次性 | GitHub Grape Star | 50 | 维持人工，需浏览器 OAuth 绑定 GitHub |
| 一次性 | ICT 创新赛报名 | 350 | 维持人工，涉及实名认证 |

理论自动收益：单号每日自动保底 110 分，每周自动保底 220 分，Agent 组织仍有未 Star 仓库时每周额外多 50 分，月度展览馆 200 分另算。实际入账受账号资格、各站 GitCode 绑定状态和剩余可 Star 仓库数影响。

## 关键变更与验收记录

- **调度与判据切换**：每日与每周入口切到 `runner/scripts/grow-v2-run.mjs`，执行前先查新版 `myMissions`，执行后回查 `isFinish`；积分快照统一按新版流水字段 `completed_at` / `created_at`、`source`、`points`、`remained_points` 统计，不再混用旧余额差。
- **旧任务退场**：旧站 BBS 发文、实验、微认证、码道问答等退出新版调度，源码保留但默认不触发。
- **稳定性修补**：
  - `grow-api.mjs` 捕获网络抖动并在 `401 / code 10001` 时重载首页重试一次，避免把瞬时异常当成登录失效。
  - `login-daemon.mjs` 补齐关键跳转处的异常捕获，防止 `ERR_NETWORK_CHANGED` 导致守护崩掉并反复触发扫码。
  - `grow-v2-run.mjs` 单项查任务失败时只跳过当前任务并继续其余任务，不再整轮中断。
  - `harmony-daily.mjs` 对齐当天浏览案例对应仓库的 Star 判据。
  - `gallery-daily.sh` 改为 `bash` 执行 `preflight.sh`、为 `/v1/gallery/camps` 增加重试，并更新有效活动 ID，双账号实测发布并确认 +200 到账。
- **两层登录保活与持久化 Profile**：新增 `session-refresh.mjs` 纯 HTTP 续期与 `chrome-profile` 持久化目录，默认 20 分钟保活且可通过 `control/keepalive.mjs` 和面板热更新 10 到 180 分钟间隔，彻底解决仅探成长中心导致 90 分钟掉线的问题，并保持无密码落盘的纯扫码模型。
- **鸿蒙云端编译实践 +100 自动化**：新增 `harmony-cloud-practice.mjs`，双账号实测通过免费体验版 DevSpace 创建项目并确认 +100 入账，不消耗核时。
- **面板排版重构**：完成每日柱状图独立列防重叠、控制栏三项等高对齐、一键每日/每周双卡置顶及桌面、平板、移动端响应式精修。
- **可移植性**：修复 `control-cli.mjs` 数据目录默认回落到 `<root>/panel`、`gitcode-token-set.sh` 自定义账号支持与 `make-release.mjs` 脱敏打包自检。
