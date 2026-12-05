#!/usr/bin/env node
/**
 * 鸿蒙「Star 案例仓」任务的 API 实现。
 *
 * 为什么不用浏览器点 Star（原 harmony-daily.mjs 的做法）：
 *   那条路子要 ① 维持 GitCode 浏览器会话 ② 在 Vue 组件上点按钮 ③ 还要先绑对账号，
 *   任一步不满足就静默失败——2026-11-10 排查了一整轮（按钮是 DIV、有两份同名元素、
 *   组织页没有 Star、会话过期…），而且每天都可能因为会话过期重演。
 *   实际上 Star 就是一次 OpenAPI 调用：`POST /repos/{org}/{repo}/star`，
 *   用**访问令牌**（~/.gitcode/auth.toml）即可，稳定且与浏览器无关。
 *
 * 任务规则（服务端 /api/growth/tasks）：
 *   task_key=gitcode-star，orgs=["harmony-practice-center"]，match="any"
 *   —— 在该组织下 Star **任意一个**仓库即可（每天一次）。
 *   注意：/orgs/{org}/repos 对本 token 返回 403（实测），所以用内置候选仓列表。
 *
 * 用法: node harmony-star-api.mjs [main|acct2]
 * 退出码: 0 成功（已 Star 或刚 Star）；2 拿不到令牌；3 未能 Star（保留给上层判断）
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const API = "https://api.gitcode.com/api/v5";
const acc = process.argv[2] || "main";
const log = (m) => console.log(`[star-api] ${m}`);

/** 凭证目录：与 accounts.mjs / gitcode-token.mjs 的约定一致 */
const GITCODE_HOME = acc === "main"
  ? (process.env.GITCODE_HOME_MAIN || join(homedir(), ".gitcode"))
  : (process.env[`GITCODE_HOME_${acc.toUpperCase()}`] || join(homedir(), `.gitcode-${acc}`));

/**
 * 目标仓发现：优先用搜索接口动态拿该组织的仓库列表，拿不到才回落内置名单。
 *
 * 为什么要动态发现（2026-11-13）：
 *   这是**每日**任务，每天都要产生一个"新的 Star 动作"。
 *   内置名单只有十几个，两个账号每天各点一个，十几天就点完，
 *   之后又会回到"每天假成功、积分不到账"的老问题。
 *   实测搜索接口 `?q=harmony-practice-center` 能返回该组织 19~20 个仓库，
 *   用它动态列举，只要组织还在更新仓库就永远不会耗尽。
 */
const FALLBACK_CANDIDATES = [
  "HarmonyOS-AtomSer-AdventureWheel",
  "HarmonyOS-APP-Inspiration-Note",
  "HarmonyOS-APP-Moonlight-Post",
  "HarmonyOS-APP-OBSCloudAlbum",
  "HarmonyOS-APPTMPL-Weather",
  "HarmonyOS-AtomSerTMPL-MuseumTicket",
  "HarmonyOS-AtomSerTMPL-Parking",
  "HarmonyOS-AtomSerTMPL-ReservationQueue",
  "HarmonyOS-AtomSerTMPL-SchoolLife",
  "HarmonyOS-AtomSerTMPL-ShoppingMall",
  "HarmonyOS-AtomSerTMPL-SocialDating",
  "HarmonyOS-AtomSerTMPL-TouristAttraction",
  "HarmonyOS-AtomSerTMPL-news",
  "2048",
  "Recipes",
];

const ORG = "harmony-practice-center";

/** 动态发现该组织下的仓库；失败则返回内置名单 */
async function discoverCandidates(token) {
  // 权威来源：案例中心列表（每个案例都带 publicRepo），官方会持续上新案例，
  // 这里是「任务认可的目标仓」全集。
  // 为什么不能只靠搜索接口（2026-12-03 主号 Star 连续不到账的根因）：
  //   /search/repositories 按相关性排序且结果被截断，实测 HarmonyOS-APP 只回 19 条，
  //   Moonlight-Post / children-education / pixel-paint / smarthome / drink-record
  //   这些仍在组织里的仓搜不到 → 脚本误判「全部已 Star」退出码 3，+30 白丢。
  //   案例中心一次能拿到 73 个仓，是搜索接口的 2 倍。
  const caseRepos = new Set();
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(
      `https://harmonybp.developer.huaweicloud.com/api/cases?page=${page}&page_size=50`,
      { headers: { Accept: "application/json" } },
    ).catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    const cases = j?.cases || [];
    if (!cases.length) break;
    for (const c of cases) {
      for (const v of [c.publicRepo, c.caseDetail]) {
        const m = String(v || "").match(/harmony-practice-center\/([^/]+?)(?:\.git)?(?:[/?#]|$)/);
        if (m) caseRepos.add(m[1]);
      }
    }
    if (j.total && caseRepos.size >= j.total) break;
  }
  if (caseRepos.size) log(`案例中心给出 ${caseRepos.size} 个案例仓`);

  const found = new Set(caseRepos);
  for (const q of [ORG, "HarmonyOS-AtomSer", "HarmonyOS-APP", "HarmonyOS-APPTMPL"]) {
    for (let page = 1; page <= 3; page++) {
      const r = await api(
        `/search/repositories?q=${encodeURIComponent(q)}&per_page=50&page=${page}`,
        { token },
      );
      if (!r.ok) break;
      const items = Array.isArray(r.json) ? r.json : (r.json?.items || []);
      if (!items.length) break;
      for (const x of items) {
        const fn = x.full_name || "";
        if (fn.startsWith(`${ORG}/`)) found.add(fn.slice(ORG.length + 1));
      }
      if (items.length < 50) break;
    }
  }
  if (found.size) {
    log(`动态发现该组织 ${found.size} 个仓库`);
    return [...found];
  }
  log("搜索接口没返回结果，改用内置名单");
  return FALLBACK_CANDIDATES;
}

function readToken() {
  if (process.env.GITCODE_TOKEN) return process.env.GITCODE_TOKEN;
  const f = join(GITCODE_HOME, "auth.toml");
  if (!existsSync(f)) return null;
  const m = readFileSync(f, "utf8").match(/access_token\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
}

async function api(path, { method = "GET", token } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: res.ok, status: res.status, json, text };
}

async function main() {
  const token = readToken();
  if (!token) {
    log(`❌ 未找到 ${acc} 的 GitCode 令牌（${GITCODE_HOME}/auth.toml）`);
    process.exit(2);
  }

  // 先确认令牌身份（顺便证明有效）
  const me = await api("/user", { token });
  const login = me.json?.login || "?";
  log(`账号 ${acc} → GitCode ${login}`);

  // 已 star 的仓库集合（反向查询，避免对每个仓都问一遍 stargazers）
  // 统一按小写比对：GitCode 接口与案例中心 URL 大小写偶有差异。
  const starred = new Set();
  const starredLower = new Set();
  for (let page = 1; page <= 10; page++) {
    const r = await api(`/user/starred?per_page=100&page=${page}`, { token });
    if (!r.ok || !Array.isArray(r.json) || r.json.length === 0) break;
    for (const x of r.json) {
      if (x.full_name) {
        starred.add(x.full_name);
        starredLower.add(x.full_name.toLowerCase());
      }
    }
    if (r.json.length < 100) break;
  }

  // 该组织下已 star 的
  const already = [...starred].filter((f) => f.toLowerCase().startsWith(`${ORG}/`));
  log(`已 Star 该组织仓库 ${already.length} 个（共查到用户已 Star ${starred.size} 个）`);

  // Star +30 的真实判据（2026-12-03/05 实测验证）：
  //   任务 evaluator=external_check，match="any"，need_daily_star=true。
  //   官方要求「今天对 harmony-practice-center 下一个**尚未 Star** 的仓产生新 Star 动作」。
  //   GitCode 对已 Star 仓库重复 POST /star 是幂等的（仍返回 HTTP 200），但不会刷新 starred_at，
  //   官方据此会判 need_daily_star=true、不计分。
  //   因此：若今日浏览的案例仓尚未 Star，优先 Star 它；若已 Star 过则直接跳过，从案例中心未 Star 列表里挑。
  let caseRepo = null;
  {
    const caseUrl = process.env.HARMONY_CASE_URL || "";
    const m = caseUrl.match(/\/cases\/([0-9a-f]{16,})/i);
    if (m) {
      const r = await fetch(`https://harmonybp.developer.huaweicloud.com/api/cases/${m[1]}/document`, { headers: { Accept: "application/json" } }).catch(() => null);
      const j = r && r.ok ? await r.json().catch(() => null) : null;
      const raw = j?.baseInfo?.repoUrl || "";
      const rm = String(raw).match(/harmony-practice-center\/([^/]+?)(?:\.git)?\/?$/);
      if (rm) caseRepo = rm[1];
    }
  }
  if (caseRepo) {
    const fullCase = `${ORG}/${caseRepo}`;
    if (starredLower.has(fullCase.toLowerCase())) {
      log(`今日案例对应仓 ${fullCase} 已 Star 过（重复 Star 幂等不计今日新动作），改从候选仓挑选未 Star 仓库`);
    } else {
      log(`今日案例对应仓尚未 Star：${fullCase}`);
      const r = await api(`/repos/${fullCase}/star`, { method: "POST", token });
      if (r.ok) { log(`✅ 已 Star 今日案例仓：${fullCase}（今日新动作）`); return 0; }
      log(`  今日案例仓 Star → HTTP ${r.status}，回退到未 Star 列表`);
    }
  }

  // 找候选列表里还没 star 的（每天需要一个新动作，按小写去重）
  const candidates = await discoverCandidates(token);
  const seenLower = new Set();
  const toTry = [];
  for (const name of candidates) {
    const full = `${ORG}/${name}`;
    const key = full.toLowerCase();
    if (seenLower.has(key) || starredLower.has(key)) continue;
    seenLower.add(key);
    toTry.push(full);
  }

  if (toTry.length === 0) {
    log(`❌ 发现到的 ${candidates.length} 个仓库全部已 Star，暂时没有新动作可做`);
    return 3;
  }
  log(`其中 ${toTry.length} 个尚未 Star，开始尝试…`);

  // 逐个尝试 Star。GitCode 侧返回 200 不代表任务计分：鸿蒙用 external_check
  // 判「今天有没有新 Star 动作」，所以每 Star 一个就看官方怎么说。
  for (const full of toTry) {
    const r = await api(`/repos/${full}/star`, { method: "POST", token });
    if (!r.ok) {
      log(`  ${full} → HTTP ${r.status}${r.json?.error_message ? " " + r.json.error_message.slice(0, 60) : ""}`);
      continue;
    }
    log(`✅ 已 Star：${full}（今日新动作）`);
    return 0;
  }

  log("❌ 所有未 Star 的候选仓都没能成功");
  return 3;
}

main()
  .then((rc) => process.exit(rc ?? 0))
  .catch((e) => { console.error("异常:", e?.message || e); process.exit(2); });
