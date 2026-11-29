> **调研笔记（未接入自动调度）**：以下为鸿蒙每周云端编译实践（+100）的只读探测与授权边界调研记录，当前该任务保持 `manualOnly: true`（人工完成），不纳入自动运行。

# 鸿蒙每周实践 main 实测（未完成）

独立脚本：`runner/harmony-practice.mjs`。只允许 main，复用 browser-lock，默认只读；`--enter` 点击真实云端实践；`--free` 仅选择体验版，不操作持久化版、不接受授权、不上报进度。当前不是完整自动编译器，success 固定 false，禁止用作成功任务入口。

## 实测证据

- `state/harmony-practice/1795430672529-main.json`：案例 8064f6e996cd42d3b20bb88f8a96ade5，名称「单词打卡学习：HarmonyOS + Appwrite 端云一体化」，仓库 https://gitcode.com/harmony-practice-center/word-check-in.git。
- 点击云端实践实际打开 `/cloud/version-select`，体验版明确「免费试用」「不消耗任何额度」；持久化版核时计费，未选择。
- 官方任务查询：hm_weekly_case_experience，isFinish=false，completedTimes=0，bonus=100，WEEKLY×1。
- 官方积分流水仅历史积分迁移 +1990，无本次 +100。
- `state/harmony-practice/1795430728610-main.json`：下一次登录态页面点击后未弹出版本选择页，安全停止；没有创建项目、Git 拉取或编译产物。
- 案例完整端云部署需要 Appwrite 服务器及新 functions/databases API Key 权限，未创建、未授权。只编译是否足够应依官网云端项目构建判据确认。

## 命令

```sh
node --check /root/hwcloud-grow/runner/harmony-practice.mjs
node /root/hwcloud-grow/runner/harmony-practice.mjs
node /root/hwcloud-grow/runner/harmony-practice.mjs --case=https://harmonybp.developer.huaweicloud.com/cases/8064f6e996cd42d3b20bb88f8a96ade5 --enter
node /root/hwcloud-grow/runner/harmony-practice.mjs --case=https://harmonybp.developer.huaweicloud.com/cases/8064f6e996cd42d3b20bb88f8a96ade5 --enter --free
```

以上命令退出 0 只表示探测报告写出；success=false 表示绝未验证任务成功。acct2 没执行。后续必须补充短锁分阶段 IDE 操作、真实 Git 和编译日志/HAP、官方任务+积分双证据、30天案例历史去重后，才考虑主线接入；当前禁止接入普通任务的成功路径。

备份：新增脚本首次修改前 cp -p 到 `backups/harmony-practice.mjs.before-free-entry`。未修改任何共享主线文件或登录态，未重启服务、未推 GitHub。

## 继续调研：确认不可越过的新授权门槛

切换为纯客户端案例「代码实验室：看懂算法的每一步」，案例 ID `4e4386ef996d4d258cdaabdcb020242b`，仓库 `https://gitcode.com/harmony-practice-center/HarmonyOS-AtomSer-algorithm.git`。端侧本地运行，无 Appwrite 密钥、登录或后端要求。官网说明工程入口 meta_service，目标/兼容 API24。

已修正入口时序：等待15秒，支持页面内体验版选择；选择明确“不消耗任何额度”的免费体验版后等待45秒，抓取所有 tab 与 iframe。真实进入 `https://devstation.developer.huaweicloud.com/aidevspace`。

最终报告 `state/harmony-practice/1795431067809-main.json` 的 free 字段显示强制「临时凭据自动配置」授权：

> 是否同意将您的临时访问凭据(AK/SK) 同步至AI 开发者空间环境，免手动配置直接使用？
> 该临时凭据拥有当前登录用户对应的 IAM 全部权限。

页面和全部 iframe 仅此授权内容与「同意」按钮，没有拒绝/跳过、项目界面。按用户“不授权额外权限”约束，没有点击同意；因此无法继续创建项目、Git拉取和编译。此处不是普通时序失败或付费门槛，而是真实新增 IAM 全权限凭据同步授权。需要用户本人明确决定后才能继续。

继续修改前备份 `backups/harmony-practice.mjs.before-continue`。运行新案例免费入口两次，退出0且success=false，仅表示报告写出；无任务成功证据。acct2仍未执行。脚本仍为调查阶段，不是成品，完整编译/官方核验与30天去重尚未实现。

## main 已有环境只读复查（2026-11-23 13:26 UTC）

新增独立 `runner/harmony-practice-environment.mjs`，只访问官网主页、点击作业中心导航与访问旧 DevSpace URL；不点击同意、不创建/启停资源、不发送AI提示。尊重main browser-lock。

证据 `state/harmony-practice/1795440411797-main-existing.json`：

- 鸿蒙主页已显示内嵌工作环境，CodeArts CLI「已连接」，剩余核时7748，日志中有 `hdc shell "aa start -a EntryAbility -b com.gomoku.app"` 与 `start ability successfully.`。这表明页面显示了运行中五子棋工程的日志，不能据此认定本脚本构建成功，也不能认定周任务完成。
- 内嵌环境明确提示「当前环境运行中，会消耗核时额度」「文件持久化目录：/root」。不能把已有环境视为不扣额度的免费体验版。本脚本未发送构建或修改项目请求，未关机干扰他人作业。
- 旧 DevSpace URL仍显示临时AK/SK同步授权，未点击同意。该事实与内嵌环境已连接并存，无法推断普通任务not-login原因。
- 因已有环境明确扣核时且另一路要求新授权，本轮只读停止，需主助手协调：主线是否已经在运行五子棋真实实践，以及是否允许使用这份已有赠送核时环境。不要并发抢占其CLI或重复创建项目。

命令 `node --check runner/harmony-practice-environment.mjs && node runner/harmony-practice-environment.mjs` 通过/退出0，仅产生只读报告。读取报告的Node命令无远端副作用。新增文件首次创建无需覆盖备份，未修改任何共享脚本、登录态或服务。

## 待授权执行工具及公开接口分析

新增 `runner/harmony-practice-build.sh`：默认只输出计划，执行必须显式传 `--execute-in-approved-workspace` 并设置 `HARMONY_WORKSPACE_APPROVED=main-no-new-iam-and-cost-approved`、`HARMONY_PROJECT_DIR`。这些标志不代表用户已经批准，本轮没有设置或执行。脚本仅在官网新建独立项目终端运行：真实Git克隆到时间戳目录、记录commit、OHPM安装、Hvigor assembleHap、产物大小与SHA256；不部署、不创建云手机、不购买、不修改现有五子棋目录。

新增 `runner/harmony-practice-verify.mjs`：读取云端生成的build-evidence.json，短锁只读查官方missions/积分；success由真实构建证据、hm_weekly_case_experience isFinish=true、构建时间附近鸿蒙实践+100流水共同计算。`--self-test` 无网络负例验证通过。证据JSON不是防篡改签名，操作者应核对同目录Git/构建日志及HAP，不能人工填写模拟证据。

官网公开 JS 调研：

- `https://harmonybp.developer.huaweicloud.com/assets/CaseDetailView-CRJQKKX8.js`：云端按钮先refresh登录，再window.open(`/cloud/version-select?repo_name=...&repo_url=...`)，没有直接周任务完成调用。此前popup时序差异可由登录refresh异步解释，但没有证明普通任务not-login原因。
- `cloudCenter-C7Y7VfKU.js`：体验版 `/aidevspace`，明确不消耗任何额度；持久化版 `/ai-devspace`，核时计费。禁止手工复用公共签名参数绕过授权。
- `LayoutComponent.vue_vue_type_script_setup_true_lang-E5eQYqJA.js`：只读 `/api/practice`、`/api/growth/tasks`、`/api/growth/tasks/{id}`；还有 `/api/growth/tasks/{id}/submit` 及session/heartbeat，这是任务评估入口而不是编译器，本脚本不会调用submit或伪造heartbeat。
- 同JS只读旧应用状态接口：`https://devstation-svc.connect.huaweicloud.com/open-web-user/v1/cloudphoneso/beta-harmony-practice-application`；先index/islogin、api/get-ainfo取得CSRF。不输出token、不主动变更登录态。
- `PracticeView-CYxtZw9F.js` 的旧实践iframe为 `https://devstation.connect.huaweicloud.com/aishell2`，UI操作步骤数据来自 `/api/practice`。没有在公开鸿蒙首页模块找到可信项目创建/Git拉取/编译HTTP契约，不能编造API。当前云端项目创建仍必须走官方UI；完整无人工Playwright项目表单驱动需在授权后看到真实控件再接续实现。

授权后的明确流程：
1. main短锁打开选定纯客户端案例，点云端实践，选择体验版；如果IAM新授权未批准就不点；如果出现扣核时提示且未批准就不构建。
2. 确认环境没有运行他人作业；项目管理→新建项目→独立名称→空项目；案例仓地址填algorithm官方仓库，自有Git仓库留空。真实创建成功后确认独立项目目录。
3. 在其云端终端运行上述构建脚本；等待编译期间释放本机browser-lock，不持长锁轮询，不发送AI请求抢占五子棋。
4. 下载build-evidence.json及日志/HAP到独立证据目录，运行 `node runner/harmony-practice-verify.mjs /绝对路径/build-evidence.json`。任务/积分延迟时只重查，不重编译或假submit。
5. 成功后记录main案例30天冷却；acct2必须主助手另行安排。当前没有成功历史，本轮未自动调度第二账号。

本轮语法检查bash/node全部通过，构建计划默认模式退出0，核验负例通过；没有云端创建、Git或编译执行。初始inspect脚本移除固定成功结果模式，按证据计算，且明确inspection-only阶段；不能将其当完整自动化成品。UI创建尚未实测，构建工具路径/SDK/API24仍待真实授权环境验证，不作保证。

新增只读报告 `state/harmony-practice/1795440764142-main-existing.json`；备份 `backups/harmony-practice.mjs.before-evidence-result` 和 `backups/harmony-practice-environment.mjs.before-interface-inspect`。当前主线文件、登录态、服务、acct2均未改动。

## UI驱动与离线测试

新增 `runner/harmony-practice-ui.mjs`，不是单纯手工shell：真实Playwright案例入口→免费版本页→仅`--execute-free`才选择明确免费体验→检查新IAM/计费/已有作业→项目管理新建独立空项目→填写项目名、案例仓地址→创建→进入该项目CLI→提交真实Git/OHPM/Hvigor/HAP hash构建请求。main限定，读取30天成功历史冷却。没有调用submit/heartbeat，没有授权按钮点击代码。长构建不占浏览器锁；当前后续构建日志需下载后用verify脚本核验，不提供自动长期轮询。

驱动使用role/label/placeholder和ElementUI form-item严格定位，缺控件或歧义停止，不盲填/点他人工程。官网授权后项目表单尚不可见，因此这些控件兼容策略是待实测假设，不可宣称官网已验证。CLI以AI代理执行真实构建，其返回JSON仅索引证据，必须核对真实Git/构建日志和HAP，不能把AI一句成功算验证。

`runner/harmony-practice-ui.test.mjs`使用本地setContent fixture验证相同真实Playwright创建、案例地址填写、CLI Hvigor构建提示，并测IAM/计费/无免费证据拒绝。`node --check`通过，fixture测试退出0。没有运行--execute-free，没有触发官网项目创建或额度消耗。

公开旧实践环境aishell2只读HTTP连接超时；eco-space公开脚本成功读取，仅用于界面研究。没有证明免费且已授权环境现可用，所以本轮不再重复启动授权阻断路径。

尚缺：授权后真实控件适配确认、自动读取/下载构建终端日志及HAP、把官方验证成功原子写入30天history。当前不是已实测完整无人值守成品；main真实构建与+100仍未完成。

## 无新增权限的证据链补齐

新增 `runner/harmony-practice-evidence.mjs`：
- captureLog读取已实际定位的只读日志DOM；captureDownload监听真实Playwright download事件并保存官方点击产生文件，不构造猜测下载URL、不输出cookie。
- validateFiles要求git.log、commit.txt、build.log及HAP；检查Git克隆日志/commit格式、BUILD SUCCESSFUL且无BUILD FAILED、HAP大小/SHA256/ZIP头。拒绝路径越界及缺产物，不只信AI JSON。
- recordSuccess只在文件交叉核验+官方success/isFinish/积分证据齐全时写历史；独立wx锁、临时文件fsync+rename+目录fsync，去重，失败清理临时文件。写入成功案例供30天冷却读取。

新增 `runner/harmony-practice-collect.mjs`：main短锁只读日志及官方文件下载。输入配置必须提供实际DOM已确认标记、日志selector和每个下载的domEvidence/selector/filename；定位歧义停止。未配置任何猜测官网HAP下载选择器。本轮不执行该采集CLI，因为尚无授权后真实产物/下载DOM。

修改 `runner/harmony-practice-verify.mjs`：先validateFiles再官方只读核验，只有成功才原子写 `state/harmony-practice/history-main.json`。备份 `backups/harmony-practice-verify.mjs.before-file-validation`。本轮未写真实main历史。

新增 `runner/harmony-practice-evidence.test.mjs`，测试在系统临时目录创建明确fixture文件并最终清理，不写真实main历史。覆盖日志失败、HAP散列不一致、失败不写历史、成功原子写入与去重、无残留锁/临时文件；真实Playwright本地DOM日志及data URL download保存字节核验。测试全部PASS，语法检查通过，UI fixture回归PASS。Fixture HAP只是ZIP头测试字节，不是有效鸿蒙编译产物，绝不作为官方成功证据。

实测定位与假设边界：
- 实测：官网已存在CodeArts CLI「已连接」、复制日志/清空日志、textarea placeholder「请输入内容」、核时提示；公开JS案例按钮/免费版本跳转及任务GET接口。
- Fixture/未确认：授权后新建项目表单结构、CLI回车发送行为、终端日志具体selector、HAP下载按钮与响应。采集器不内置这些未知契约，需真实只读DOM配置后执行。
- Playwright download/saveAs、DOM innerText、Node散列/原子文件操作是实际离线验证过的工具协议，不是假设官网HTTP编译API。
- 尚未建立日志与云端项目不可伪造的签名绑定；本地文件校验能发现误下载/缺产物/散列错误，不能认证人为篡改的整套证据。官方任务+积分仍必须真实查到。

本轮未进入免费版本、未点击IAM、未启动构建、未消费核时或抢占五子棋，未修改共享主线、登录态或acct2。

## 真实DOM复核与重要纠错

只读报告 `state/harmony-practice/1795443727211-main-existing.json` 确认 `.wb-terminal`、`.wb-terminal-list` 是已有嵌入日志；当前唯一placeholder「请输入内容」实际DOM class是 `por-textarea por-scrollbar-s comment-textarea`，属于平台评论框，不是CLI输入。先前把placeholder当CLI契约的结论撤回。UI脚本现硬性拒绝未知CLI发送，测试确认不会把提示发往评论框；项目创建仍仅fixture假设，不声称真实定位。

新增 `runner/harmony-practice-selectors.json`：日志selector `.wb-terminal-list` 来自真实DOM，downloads空，项目创建/CLI/HAP selector均null。当前日志属于已有演示，不作为当前真实构建证据。没有发现真实HAP下载入口，不猜测。

构建时间修正：build.sh在Git拉取前记录BUILD_STARTED_AT；JSON at=开始时间、finishedAt=完成时间。新增repo.txt（真实git remote origin）、context.txt（main/case/start）；validateFiles交叉校验repo/case/main/start与JSON，不接受其他仓库或第二账号。主助手修改verify的确切积分来源及>=build.at保持原样，未改verify文件。

备份：build.sh.before-start-at、environment.mjs.before-real-dom、ui.mjs.before-comment-input-fix、evidence.mjs.before-binding。全部位于backups。新增报告、selectors配置；修改build/environment/ui/evidence及离线测试。测试repo错误/账号错误拒绝、文件散列、原子历史通过，UI fixture不发送构建请求通过。测试输出旧描述中的CLI构建提示只是fixture历史描述，实际现在断言发送前拒绝，不能当真实CLI验证。

不可继续的当前门槛：免费实际环境先要求IAM全权限同步，未批准；已有主页环境核时计费，禁止使用；只读DOM能确认日志，但不能找到真实项目创建/HAP下载/CLI发送契约。完整真实执行不可声称已实现；安全驱动会在未知契约处停止。本轮没有创建、授权、构建、消费额度或占用五子棋。

## 用户批准main免费IAM同步后的真实执行

本轮仅在官网明确“不消耗任何额度”的体验版点击用户已批准的临时AK/SK同步同意，实际进入3小时免费容器。报告 `state/harmony-practice/1795446631100-main.json` 的free字段显示体验版剩余时间与workspace iframe，不含任何AK/SK。

新增 `runner/harmony-practice-live.mjs`，真实入口`.cp-btn--primary`（避免云端前置条件tab同名按钮）、真实项目iframe、真实placeholder创建：名称「请输入项目名称」、目录「如 my-app 或 /home/user/projects/my-app」、案例公仓「https://gitcode.com/{yourOrg}/{caseProject}.git」。实际项目main-weekly-algorithm创建成功，目录`/root/job-envs/sandboxes/harmony-practice-center-1795446588/.harmony-practice-center/projects/main-weekly-algorithm`。报告 `1795447258388-live.json` after证明项目活跃。没有连接GitCode额外授权，SSH自有仓库留空。

真实CLI为`.xterm-helper-textarea`，不是评论框；官方CodeArtsView脚本term.onData将键盘原始字符发到`/ws/codearts?cwd=...`，收到数据term.write。fill不触发协议，必须键盘type+Enter。本轮曾Control+C退出空闲CLI以排查，未涉及已有核时/五子棋；新免费CLI自动重新启动。最终真实提交编译请求，agent确认看到meta_service并执行git log、ls等，尚无成功Hvigor/HAP。

不可跨越的新成本门槛：`state/harmony-practice/1795448900512-live.json` terminal字段（WebSocket真实返回）显示：
> 按量计费提醒
> 套餐内个人流量已用尽，建议开通按量计费功能。
> https://codearts.huaweicloud.com/portal/settings/subscription

没有点击开通，不申请新权限或资源。免费容器不扣额度不等于CodeArts模型个人流量无限免费；此处新成本门槛停止。本轮不再提交任务或构建，不写成功历史。需要解决CodeArts流量/获得非计费终端执行方式后继续，不能把项目创建或agent执行git log当周任务完成。

保存官方前端源码（无凭据）：`state/harmony-practice/workspace-public.js`、`workspace-codearts.js`。真实explorer接口为前端request包装下的`/explorer/list`、`/explorer/content`等，尚未确认下载HAP契约，不构造下载API。公开workspace JS不带auth直接HTTP取回401，因此在现有免费登录浏览器只读fetch保存。

修改独立harmony-practice.mjs加入仅显式--approved-main-free-iam才接受aidevspace上准确同步弹窗；备份`backups/harmony-practice.mjs.before-approved-iam`。新增live脚本和多份live报告（1795446755198、1795447076902、1795447258388、1795447470493、1795447640601、1795447803445、1795447982497、1795448213201、1795448303898、1795448400342、1795448657996、1795448900512）。命令均node live/inspect，退出0表示报告落盘，失败详情在error字段。未改verify精确积分逻辑、未清登录态、未重启服务、未推GitHub、未操作acct2。

## 免费普通shell方向复核

本轮没有再发AI请求。免费容器仍能进入，已有main-weekly-algorithm保留。新增只读CodeArts Web调研：UI是模型任务对话，不是普通IDE shell；`workspace-web.js:3379` session/new、3396 session/prompt经`/ws/codearts-web` JSON-RPC，shell/b​​ash条目仅是代理tool_call结果展示（129204附近逻辑/grep isShellStep）。CodeArts CLI官方脚本`workspace-codearts.js`的/ws/codearts启动的是CodeArts TUI，Control+C退出后自动重启CodeArts，不提供bash提示符。没有在已抓官方前端发现普通/ws/shell或任务exec按钮，不猜测隐藏接口，不绕过配额。

只读Web任务虽标记已完成，真实日志停在准备阶段：检查Git/工具，写local.properties和.npmrc，没有ohpm/Hvigor成功命令结果。不能把任务卡已完成当编译成功。报告`1795449658491-live.json` task字段。随后官方`/api/explorer/list?root=...&path=meta_service`返回200，工程文件存在（AppScope、entry、hvigor、release、build-profile等），无build.log；列表未显示代理声称写入的local.properties/.npmrc，可能隐藏文件过滤，不能据此断言缺失。

真实下载契约已从官方Web前端确认：`workspace-web.js:1088` fetch(`/api/explorer/download?root=...&path=...`)→blob→a.download，支持文件或目录zip。仅只读文件访问，不是执行构建通道。当前未发现本次真实HAP，故未下载伪产物。

新报告`1795449209317-live.json`（tab暂未出现）、`1795449430440-live.json`（Web实际UI）、`1795449658491-live.json`（任务日志）、`1795449902546-live.json`（真实文件列表200）。保存公开官方模块`workspace-web.js`。修改live脚本增加--web-inspect/--read-task只读分支，未重复建项目、未模型发送、未付费、未访问旧核时环境。

当前精确门槛仍是模型套餐流量用尽且所见官方UI无独立普通shell执行通道。不能证明整个官方后端绝不存在shell，但当前合法可见前端没有此契约，因此不通过猜路径或任务注入规避成本限制。本次没有Hvigor/HAP及+100成功证据，不写历史。

## 本轮浏览器路线受main扫码锁阻断

新增live脚本--browser-route：计划实际点击项目管理/设置/最佳实践/CodeArts Web安全导航，收集DOM、可见官方链接、iframe并截图，不发模型请求。执行三次未拿到main browser-lock，没有任何导航或截图；前两次旧脚本未记录busy，只写空报告，已修复为明确error。最终`1795478105691-live.json:4`为browser-lock busy; no browser navigation performed。

只读锁文件`/tmp/.huaweicloud-browser-main.lock`显示活持有者pid2319430、note扫码登录、at1795477904166。本代理未删锁、未清登录态、未并发开浏览器。需主助手完成扫码并释放main锁后继续此轮实际浏览器路线；不能把本轮未访问当不存在IDE。

改动live脚本加入实际导航截图分支与busy结果记录；新增三个报告1795477857620、1795477986780、1795478105691。命令均退出0表示报告落盘，未产生截图、远端资源、模型请求、编译或积分证据。

## 重扫后实际浏览器路线完成（非模型流错误）

上次命令已完成并产生`1795512364200-live.json`，本轮先读取该报告和三张截图，未重复启动。免费容器新workspace为447503633ee94d4fb90503eaa6b25df0，旧3小时环境已释放；实际项目管理暂无项目，未无谓重建。明确免费版仍剩约2:47，截图底部显示3小时后释放提醒。

实际安全导航项目管理、设置、最佳实践、CodeArts Web、CodeArts CLI、Skills管理、问题反馈：项目管理仅连接GitCode/新建项目；设置仅主题；最佳实践点击没有改变设置页面（未将其假称新IDE）；Web为模型任务对话；CLI为CodeArts入口；Skills是技能编辑管理；反馈为反馈入口。所有这些页实际a链接数组均空，没有Cloud IDE跳转链接。iframe只有免费aidevspace、当前workspace/feedback和about:srcdoc，没有另一个编辑器iframe。未发模型提示、未打开付费版、未调用隐藏shell。

截图：browser-route-项目管理.png、browser-route-设置.png、browser-route-最佳实践.png、browser-route-CodeArts-Web.png、browser-route-CodeArts-CLI.png、browser-route-Skills管理.png、browser-route-问题反馈.png，均在state/harmony-practice。已实际读取项目/Web/CLI截图核验，不能把CLI黑屏当bash可用证据。官方源码仍显示CLI启动CodeArts TUI/Web为session prompt，不是独立IDE命令执行。

本轮可见合法入口探索未发现非模型普通shell/编译器；不声称整个后端绝无功能。当前无法在不使用模型/不购买的边界下取得真实Hvigor/HAP/+100。旧项目已随免费环境释放，未保存成功历史。需官方提供独立终端入口或用户另行允许可用模型路径才能继续，不能猜URL绕过配额。

live脚本修复自动创建弹窗挡导航（取消）、增加iframe等待45秒、扩展实际菜单截图。执行生成1795511656511（弹窗遮挡）、1795511767600（版本时序）、1795511896110（iframe未就绪）、1795512124541（四页成功）、1795512364200（七页成功）报告。全部退出0仅报告写出；最后两次实际成功导航，不含模型调用或项目创建。没有共享主线/登录态/acct2改动，没有重启服务/推GitHub。
