#!/usr/bin/env node
/**
 * AI 云原生开发实践中心 —— 每周任务「给AI云原生开发实践中心提 Issue」+60
 *
 * 站点：https://aidevbp.developer.huaweicloud.com（成长中心侧任务 type=ai_native_weekly_issue）
 * 目标仓库：https://gitcode.com/Lingxi-HandsOn/PracticeHub
 *
 * 官方判据（来自 /api/v1/growth/gitcode/tasks 的 description）：
 *   「在项目仓库(Lingxi-HandsOn/PracticeHub)提交一个有效 Issue（建议、缺陷或疑问均可），
 *     标题至少3文字、正文5文字即可自动获得积分奖励，每周一次」
 *
 * 关键约束（2026-12-07 实测）：
 *   - 该站点有**独立的 GitCode OAuth 绑定库**（与 Agent 中心、鸿蒙实践中心互不相通）。
 *     未在本站完成「前往 GitCode 授权绑定」前，往 PracticeHub 提 Issue 不会计分。
 *   - 站点前端通过 POST /api/v1/auth/huawei/eui-session 换取 JWT 存进
 *     localStorage['practicehub.access_token']，再调 GET /api/v1/growth/gitcode/binding。
 *     裸 fetch 不带 Bearer 或不等页面鉴权完成会返回 401。
 *   - 若本周曾因未绑定提前提过 Issue，完成绑定后重跑允许再补提一条（按绑定时间判定），
 *     平时已绑定且本周已提过则跳过，不重复刷屏。
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { GrowApi } from "./grow-api.mjs";
import { resolveAuthFile, gotoWithRetry } from "./auth-utils.mjs";
import { getAccount } from "./accounts.mjs";

const API_BASE = "https://api.gitcode.com/api/v5";
const REPO = "Lingxi-HandsOn/PracticeHub";
const SITE = "https://aidevbp.developer.huaweicloud.com";
const ACCOUNT_ID = process.env.HWCLOUD_ACCOUNT || "main";

const log = (m) => console.log(`[${new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 查询云原生站点的 GitCode 绑定状态。
 * 监听页面自己发出的 /api/v1/growth/gitcode/binding 响应（避免裸 fetch 401 或时序未就绪），
 * 若页面未触发则等 practicehub.access_token 落地后再带 Bearer 查询。
 *
 * @returns {Promise<{bound:boolean|null, login?:string|null, boundAt?:string|null, weeklyCompleted?:boolean, status?:number}>}
 */
async function checkCloudNativeBinding(ctx) {
  const page = await ctx.newPage();
  let observedBinding = null;
  let observedCompletion = null;
  page.on("response", async (res) => {
    const u = res.url();
    if (res.status() !== 200) return;
    if (u.includes("/api/v1/growth/gitcode/binding")) {
      const j = await res.json().catch(() => null);
      if (j?.data && typeof j.data.bound === "boolean") observedBinding = j.data;
    } else if (u.includes("/api/v1/growth/points/completion")) {
      const j = await res.json().catch(() => null);
      if (j?.data) observedCompletion = j.data;
    }
  });
  try {
    await gotoWithRetry(page, `${SITE}/#tasks`);
    // 等待页面完成 eui-session 换票并发出 binding 查询（最多 20 秒）
    for (let i = 0; i < 10; i++) {
      if (observedBinding) break;
      await sleep(2000);
      const tok = await page.evaluate(() => localStorage.getItem("practicehub.access_token")).catch(() => null);
      if (tok && i >= 2) {
        const r = await page.evaluate(async (t) => {
          const res = await fetch("/api/v1/growth/gitcode/binding", {
            credentials: "include",
            headers: { accept: "application/json", Authorization: `Bearer ${t}` },
          });
          const j = await res.json().catch(() => null);
          return { status: res.status, data: j?.data || null };
        }, tok).catch(() => null);
        if (r?.status === 200 && r.data && typeof r.data.bound === "boolean") {
          observedBinding = r.data;
          break;
        }
      }
    }
    if (!observedBinding) return { bound: null };
    const b = observedBinding.binding || {};
    return {
      bound: observedBinding.bound,
      login: b.gitcode_username || b.username || b.login || b.git_login || null,
      boundAt: b.bound_at || b.created_at || b.updated_at || null,
      weeklyCompleted: !!observedCompletion?.weekly_issue?.completed,
    };
  } finally {
    await page.close().catch(() => {});
  }
}

/** 读取该账号的 GitCode token（与 gitcode-tasks.mjs 一致的口径） */
function readToken() {
  if (process.env.GITCODE_TOKEN) return process.env.GITCODE_TOKEN;
  const authFile = join(getAccount(ACCOUNT_ID).gitcodeHome, "auth.toml");
  if (!existsSync(authFile)) return null;
  const m = readFileSync(authFile, "utf8").match(/access_token\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
}

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 保留原文 */ }
  return { ok: res.ok, status: res.status, json, text };
}

/** 上海时区的 ISO 周起点（周一），YYYY-MM-DD */
function weekStartShanghai() {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const [y, m, d] = day.split("-").map(Number);
  const uwd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return new Date(Date.UTC(y, m - 1, d - ((uwd + 6) % 7))).toISOString().slice(0, 10);
}

/** 上海时区的 ISO 周标，如 2026-W50 */
function isoWeekLabelShanghai() {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

const TEMPLATES = [
  {
    title: "建议：为实践案例补充「前置条件与环境自检」清单",
    body: `## 反馈类型
建议改进

## 背景

按实践中心的案例指引动手时，容易在进入实践环境后才发现本地或沙箱里的依赖版本与示例不一致，需要退出排查再重新开始。

## 建议做法

在每个实操案例的说明开头补充一段可直接复制的环境自检命令，列出 Node / Python / CLI 工具最低版本要求与常见报错处理链接。

## 预期收益

- 减少进入实操环境后的无效排查时间
- 提升不同系统环境下一次跑通的成功率`,
  },
  {
    title: "建议：案例详情页提供一键复制与常见问题折叠区",
    body: `## 反馈类型
体验优化

## 背景

部分实践步骤包含多段配置与命令行片段，按顺序执行时若某一步依赖网络或凭据配置失败，需要来回翻找排查说明。

## 建议做法

1. 统一各命令块的预期输出示例，方便核对当前步骤是否成功；
2. 在实验手册底部增加「常见报错速查」折叠区，集中说明超时、权限、端口占用等高频问题。`,
  },
  {
    title: "建议：在实践路线卡片上补充预计耗时与适用场景标签",
    body: `## 反馈类型
功能建议

## 背景

当前实践广场已有数十个实操案例，按路线浏览时如果能先看到每个案例的预计耗时、是否依赖本地 IDE 或云端空间，可以更快挑出适合当前时间的案例。

## 建议做法

在实践路线与案例卡片摘要区展示预计耗时、所需工具链标签及前置案例链接，便于按阶段推进。`,
  },
  {
    title: "建议：为实操案例增加步骤进度保存或书签定位",
    body: `## 反馈类型
体验优化

## 背景

较长的实操案例往往无法一次连续做完，下次再打开详情页需要重新滚动定位到上次停下的章节。

## 建议做法

在详情页右侧目录栏高亮当前阅读进度，并利用浏览器本地存储记住上次浏览的章节位置，方便回访继续实践。`,
  },
];

function buildIssuePayload(suffix = "") {
  const label = isoWeekLabelShanghai();
  const weekIdx = Number(label.split("-W")[1] || 0);
  const tpl = TEMPLATES[weekIdx % TEMPLATES.length];
  const tag = suffix ? `${label}-${suffix}` : label;
  return {
    title: `${tpl.title}（${tag}）`,
    body: `${tpl.body}\n\n---\n周期参考：${tag}\n`,
  };
}

async function main() {
  const token = readToken();
  if (!token) {
    log(`❌ 未找到 GitCode 凭证（${getAccount(ACCOUNT_ID).gitcodeHome}/auth.toml）`);
    return 2;
  }

  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-features=NetworkServiceInProcess,NetworkChangeNotifier"],
  });
  const ctx = await browser.newContext({ storageState: resolveAuthFile(ACCOUNT_ID) });
  const growApi = new GrowApi(ctx);
  try {
    // 1) 成长中心侧确认是否已完成
    let state = null;
    for (let i = 0; i < 3; i++) {
      state = await growApi.myMissions().catch(() => null);
      if (state && !state.error) break;
      await sleep(5000);
    }
    if (!state || state.error) {
      log(`❌ 查询成长中心任务失败：${state?.error || "unknown"}`);
      return 2;
    }
    const task = state.missions.find((m) => m.type === "ai_native_weekly_issue");
    if (!task) { log("⚠️ 成长中心没有「给AI云原生开发实践中心提 Issue」任务，可能已下架"); return 0; }
    if (!task.enabled) { log("⚠️ 该任务当前不可用（enabled=false）"); return 0; }
    if (task.isFinish) { log("✅ 本周期已完成，跳过"); return 0; }

    // 2) 关键前置：查云原生站点独立的 GitCode 绑定状态
    const binding = await checkCloudNativeBinding(ctx);
    if (binding.weeklyCompleted) {
      log("✅ 云原生站点已确认本周 Issue 完成，跳过");
      return 0;
    }
    if (binding.bound === false) {
      log("❌ AI 云原生实践中心尚未绑定 GitCode 账号，无法计分");
      log(`   请用当前账号打开 ${SITE}/#tasks 点「前往 GitCode 授权绑定」完成一次 OAuth 授权`);
      log("   （该站点与 Agent 中心、鸿蒙中心的 GitCode 绑定互不相通，需单独授权）");
      return 3;
    }
    if (binding.bound === null) {
      log("❌ 无法确认 AI 云原生实践中心的 GitCode 绑定状态（页面鉴权超时或网络抖动），中止避免白提 Issue");
      return 2;
    }
    log(`云原生站点已绑定 GitCode：${binding.login || "已授权"}${binding.boundAt ? `（绑定时间 ${binding.boundAt}）` : ""}`);

    // 3) 校验本机 GitCode PAT 账号是否与站点绑定一致
    const ws = weekStartShanghai();
    const me = await api("/user", { token });
    if (!me.ok) { log(`❌ GitCode 凭证无效（HTTP ${me.status}）`); return 2; }
    const login = me.json?.login;
    if (binding.login && login && binding.login.toLowerCase() !== login.toLowerCase()) {
      log(`❌ 本机 GitCode PAT 属于 ${login}，但云原生站点绑定的是 ${binding.login}，中止提交`);
      return 3;
    }
    log(`GitCode 账号 ${login}，本周起点 ${ws}`);

    // 4) 检查本周是否已在绑定后提过 Issue（避免重复刷屏；若仅在绑定前提过则允许补提一条）
    let suffix = "";
    const mine = await api(`/repos/${REPO}/issues?per_page=50&state=all`, { token });
    if (mine.ok) {
      const items = Array.isArray(mine.json) ? mine.json : (mine.json?.data || []);
      const boundTs = binding.boundAt ? Date.parse(binding.boundAt) : NaN;
      const myThisWeek = items.filter((it) => {
        const u = it?.user?.login || it?.author?.login || "";
        const created = String(it?.created_at || "").slice(0, 10);
        return u.toLowerCase() === String(login || "").toLowerCase() && created >= ws;
      });
      const afterBind = myThisWeek.find((it) => {
        if (Number.isNaN(boundTs)) return true;
        const ct = Date.parse(it?.created_at || "");
        return !Number.isNaN(ct) && ct >= boundTs;
      });
      if (afterBind) {
        log(`✅ 本周已提过有效 Issue #${afterBind.number}（${String(afterBind.title).slice(0, 40)}），等待平台结算，跳过重复提交`);
        return 0;
      }
      if (myThisWeek.length > 0) {
        suffix = `r${myThisWeek.length + 1}`;
        log(`检测到本周曾于绑定前提交过 ${myThisWeek.length} 条 Issue（未计分），绑定完成后补提一条有效 Issue…`);
      }
    }

    // 5) 提 Issue
    const payload = buildIssuePayload(suffix);
    const created = await api(`/repos/${REPO}/issues`, {
      method: "POST",
      token,
      body: payload,
    });
    if (!created.ok) {
      log(`❌ 提 Issue 失败：HTTP ${created.status} ${String(created.text).slice(0, 140)}`);
      return 2;
    }
    const num = created.json?.number ?? created.json?.iid ?? "?";
    const webUrl = created.json?.html_url || `https://gitcode.com/${REPO}/issues/${num}`;
    log(`✅ 已提 Issue #${num}：${webUrl}`);

    // 6) 等到账（官方说明「预计5分钟之内到账」，这里等 ~90 秒，未到账提示稍后复查）
    for (let i = 0; i < 5; i++) {
      await sleep(i === 0 ? 15000 : 20000);
      const flows = (await growApi.bonusFlow(20).catch(() => [])) || [];
      const got = flows.find((f) => {
        const d = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(f.time));
        return d >= ws && /云原生/.test(String(f.source || "")) && Number(f.points) === 60;
      });
      if (got) { log("✅ 已确认到账：给AI云原生开发实践中心提 Issue +60"); return 0; }
      const st = await growApi.myMissions().catch(() => null);
      if (st && !st.error && st.missions.find((m) => m.type === "ai_native_weekly_issue")?.isFinish) {
        log("✅ 成长中心已标记完成：+60");
        return 0;
      }
    }
    log("⚠️ Issue 已提交，平台预计 5 分钟内结算，稍后刷新看板复查");
    return 0;
  } finally {
    await growApi.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main().then((rc) => process.exit(rc ?? 0)).catch((e) => {
  console.error("异常:", e?.message || e);
  process.exit(2);
});
