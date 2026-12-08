#!/usr/bin/env node
/**
 * 纯 HTTP 查询「Star 开源项目 Grape 代码仓（一次性 +50）」的真实状态：
 *   1. 成长中心 POST /user/tasks 中 grape_open_source 的 is_finish；
 *   2. Agent 实践中心 /api/islogin + /api/github/status 的 GitHub 绑定状态。
 *
 * 不启动浏览器、不占浏览器锁、不保存 GitHub 凭据，供面板实时核验使用。
 * 用法：node control/grape-status.mjs <main|acct2>
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runnerDirFor } from "./paths.mjs";

const GROW_TASKS_URL = "https://grow-dataset.developer.huaweicloud.com/api/v1/hdgrowservice/user/tasks";
const GROW_ORIGIN = "https://grow.developer.huaweicloud.com";
const AGENT_BASE = "https://hands-on-agent.developer.huaweicloud.com";
const GRAPE_REPO_URL = "https://github.com/grape-dev/grape";
const AGENT_BIND_URL = "https://hands-on-agent.developer.huaweicloud.com/#tasks";
const DEFAULT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const acc = process.argv[2] || "main";

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function domainMatches(cookieDomain, host) {
  const cd = String(cookieDomain || "").toLowerCase();
  const h = String(host || "").toLowerCase();
  if (!cd || !h) return false;
  if (cd.startsWith(".")) return h === cd.slice(1) || h.endsWith(cd);
  return h === cd;
}

function cookieHeader(cookies, urlStr) {
  const u = new URL(urlStr);
  const nowSec = Math.floor(Date.now() / 1000);
  return cookies
    .filter((c) => {
      if (!c?.name || !c?.domain) return false;
      if (typeof c.expires === "number" && c.expires > 0 && c.expires <= nowSec) return false;
      return domainMatches(c.domain, u.hostname);
    })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

async function fetchTimeout(url, opts = {}, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeGrowGrape(cookies, ua) {
  const resp = await fetchTimeout(GROW_TASKS_URL, {
    method: "POST",
    headers: {
      "User-Agent": ua,
      Accept: "application/json",
      "Content-Type": "application/json",
      Origin: GROW_ORIGIN,
      Referer: `${GROW_ORIGIN}/`,
      Cookie: cookieHeader(cookies, GROW_TASKS_URL),
    },
    body: "{}",
  });
  let j = null;
  try { j = await resp.json(); } catch {}
  if (resp.status === 401 || j?.code === 10001) return { loggedIn: false, finished: false };
  if (!resp.ok || j?.code !== 0) return { loggedIn: null, finished: false, err: `HTTP ${resp.status}` };
  const list = Array.isArray(j.data) ? j.data : (j.data?.records || []);
  const task = list.find((t) => t?.task_tag === "grape_open_source" || /Grape/i.test(String(t?.title || "")));
  if (!task) return { loggedIn: true, finished: false, missing: true };
  return {
    loggedIn: true,
    finished: task.is_finish === true || task.is_finish === 1,
    points: Number(task.points || 50),
    title: task.title || "Star开源项目Grape代码仓",
  };
}

async function probeAgentGitHub(cookies, ua) {
  const loginUrl = `${AGENT_BASE}/api/islogin?callback=checklogin`;
  const r1 = await fetchTimeout(loginUrl, {
    headers: {
      "User-Agent": ua,
      Referer: `${AGENT_BASE}/`,
      Cookie: cookieHeader(cookies, loginUrl),
    },
  });
  const t1 = await r1.text();
  const m = t1.match(/\((\{[\s\S]*\})\)/);
  if (!m) return { loggedIn: false, bound: false, user: null };
  let u = null;
  try { u = JSON.parse(m[1]); } catch {}
  if (!u?.username) return { loggedIn: false, bound: false, user: null };

  const q = new URLSearchParams({
    hw_domain_id: u.domainId || "",
    hw_account_name: u.username,
    force: "1",
  });
  const stUrl = `${AGENT_BASE}/api/github/status?${q.toString()}`;
  const r2 = await fetchTimeout(stUrl, {
    headers: {
      "User-Agent": ua,
      Referer: `${AGENT_BASE}/`,
      Cookie: cookieHeader(cookies, stUrl),
    },
  });
  let j2 = null;
  try { j2 = await r2.json(); } catch {}
  if (!r2.ok || !j2) return { loggedIn: true, bound: null, user: null };
  return {
    loggedIn: true,
    bound: Boolean(j2.bound),
    user: j2.user || null,
  };
}

async function main() {
  const rdir = runnerDirFor(acc);
  const authFile = join(rdir, "storage", "huaweicloud-auth.json");
  const metaFile = join(rdir, "storage", "session-meta.json");
  const base = {
    ok: true,
    acc,
    repoUrl: GRAPE_REPO_URL,
    bindUrl: AGENT_BIND_URL,
  };

  if (!existsSync(authFile)) {
    return out({ ...base, loggedIn: false, finished: false, githubBound: false, githubUser: null, message: "尚未登录华为云" });
  }
  let cookies = [];
  try {
    const st = JSON.parse(readFileSync(authFile, "utf8"));
    cookies = Array.isArray(st?.cookies) ? st.cookies : [];
  } catch {
    return out({ ...base, loggedIn: false, finished: false, githubBound: false, githubUser: null, message: "登录态文件不可读" });
  }
  let ua = DEFAULT_UA;
  if (existsSync(metaFile)) {
    try { ua = JSON.parse(readFileSync(metaFile, "utf8"))?.user_agent || DEFAULT_UA; } catch {}
  }

  const [grow, gh] = await Promise.all([
    probeGrowGrape(cookies, ua).catch((e) => ({ loggedIn: null, finished: false, err: String(e?.message || e).slice(0, 80) })),
    probeAgentGitHub(cookies, ua).catch((e) => ({ loggedIn: null, bound: null, user: null, err: String(e?.message || e).slice(0, 80) })),
  ]);

  const loggedIn = grow.loggedIn === false ? false : (grow.loggedIn === true || gh.loggedIn === true);
  let message = "";
  if (!loggedIn) {
    message = "华为云登录态失效，请先扫码登录";
  } else if (grow.finished) {
    message = "成长中心已确认完成（+50 已结算）";
  } else if (gh.bound === true) {
    message = `GitHub 已绑定（${gh.user || "已关联"}），点右侧去 Star 仓库后稍等几分钟点核验`;
  } else if (gh.bound === false) {
    message = "需先在 Agent 实践中心绑定 GitHub 账号，再给 grape-dev/grape 点 Star";
  } else {
    message = "暂未确认 GitHub 绑定状态，可前往 Agent 实践中心核对后点核验";
  }

  out({
    ...base,
    loggedIn,
    finished: Boolean(grow.finished),
    githubBound: gh.bound,
    githubUser: gh.user || null,
    message,
  });
}

main().catch((e) => {
  out({ ok: false, acc, error: String(e?.message || e).slice(0, 160) });
  process.exit(1);
});
