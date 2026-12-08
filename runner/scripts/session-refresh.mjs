#!/usr/bin/env node
/**
 * 华为云纯 HTTP 主动续期层（不开浏览器）。
 *
 * 原理：华为云 IAM 默认 60 分钟空闲超时回收 SSOTGC，仅探成长中心 /user/info
 * 不会刷新主 SSO 倒计时。本模块用现有 storageState 里的 Cookie 直接访问：
 *   1. auth.huaweicloud.com/authui/isLogin（探测并续活主 SSO）
 *   2. 控制台 / 成长中心 / 开发者中心 CAS 换票入口 + devdata islogin
 *   3. grow-dataset /user/info 校验成长中心会话与账号身份
 * 手动跟随每一次 302 跳转并捕获全部 Set-Cookie，按精确 (name, domain, path)
 * 合并回 huaweicloud-auth.json，避免跨子域污染。
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  chmodSync,
  mkdirSync,
  openSync,
  closeSync,
  unlinkSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";
import { GROW_API_ORIGIN, GROW_PATHS } from "./grow-api.mjs";
import { GROW_URL } from "./auth-path.mjs";
import { loadSessionMeta, resolveAuthFile, rotateAuthSnapshot } from "./auth-utils.mjs";
import { checkIdentity } from "./identity-guard.mjs";
import { resolveAccountId } from "./accounts.mjs";

export const AUTH_IS_LOGIN_URL = "https://auth.huaweicloud.com/authui/isLogin";
export const AUTH_CAS_CONSOLE_URL =
  "https://auth.huaweicloud.com/authui/login?service=https%3A%2F%2Fconsole.huaweicloud.com%2Fconsole%2F&locale=zh-cn";
export const AUTH_CAS_GROW_URL =
  "https://auth.huaweicloud.com/authui/login?service=https%3A%2F%2Fgrow.developer.huaweicloud.com&locale=zh-cn";
export const AUTH_CAS_DEVELOPER_URL =
  "https://auth.huaweicloud.com/authui/login?service=https%3A%2F%2Fdeveloper.huaweicloud.com%2F&locale=zh-cn";
export const DEV_IS_LOGIN_URL =
  "https://devdata.huaweicloud.com/index/islogin?callback=checklogin";

const DEFAULT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SSO_TICKET_NAMES = new Set(["SSOTGC", "SSOJTC"]);
const REQUEST_TIMEOUT_MS = 25_000;
const MAX_REDIRECTS = 10;

function defaultCookiePath(reqPath) {
  if (!reqPath || !reqPath.startsWith("/")) return "/";
  const idx = reqPath.lastIndexOf("/");
  return idx <= 0 ? "/" : reqPath.slice(0, idx);
}

function cookieKey(name, domain, path) {
  return `${name}|${String(domain || "").toLowerCase()}|${path || "/"}`;
}

function normalizeSameSite(raw, fallback = "Lax") {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "strict") return "Strict";
  if (s === "lax") return "Lax";
  if (s === "none") return "None";
  return fallback || "Lax";
}

function domainMatches(cookieDomain, host) {
  const cd = String(cookieDomain || "").toLowerCase();
  const h = String(host || "").toLowerCase();
  if (!cd || !h) return false;
  if (cd.startsWith(".")) {
    const bare = cd.slice(1);
    return h === bare || h.endsWith(cd);
  }
  return h === cd;
}

function pathMatches(cookiePath, reqPath) {
  const cp = cookiePath || "/";
  const rp = reqPath || "/";
  if (cp === "/") return true;
  if (rp === cp) return true;
  if (cp.endsWith("/")) return rp.startsWith(cp);
  return rp.startsWith(cp + "/");
}

/** 解析单条 Set-Cookie 头 */
function parseSetCookie(headerLine, reqUrl, nowMs) {
  const parts = String(headerLine || "").split(";").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const eqIdx = parts[0].indexOf("=");
  if (eqIdx <= 0) return null;
  const name = parts[0].slice(0, eqIdx).trim();
  const value = parts[0].slice(eqIdx + 1).trim();
  if (!name) return null;

  let domain = "";
  let path = "";
  let expires = -1;
  let maxAge = null;
  let httpOnly = false;
  let secure = false;
  let sameSite = "";

  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    const kEq = seg.indexOf("=");
    const k = (kEq === -1 ? seg : seg.slice(0, kEq)).trim().toLowerCase();
    const v = kEq === -1 ? "" : seg.slice(kEq + 1).trim();
    if (k === "domain" && v) {
      const clean = v.toLowerCase();
      domain = clean.startsWith(".") ? clean : `.${clean}`;
    } else if (k === "path" && v) {
      path = v;
    } else if (k === "max-age") {
      const n = Number(v);
      if (Number.isFinite(n)) maxAge = n;
    } else if (k === "expires" && v) {
      const ts = Date.parse(v);
      if (!Number.isNaN(ts)) expires = Math.floor(ts / 1000);
    } else if (k === "httponly") {
      httpOnly = true;
    } else if (k === "secure") {
      secure = true;
    } else if (k === "samesite") {
      sameSite = v;
    }
  }

  if (!domain) domain = reqUrl.hostname.toLowerCase();
  if (!path) path = defaultCookiePath(reqUrl.pathname);

  let deleted = false;
  if (maxAge !== null) {
    if (maxAge <= 0) deleted = true;
    else expires = Math.floor(nowMs / 1000) + Math.floor(maxAge);
  } else if (expires > 0 && expires <= Math.floor(nowMs / 1000)) {
    deleted = true;
  }

  return {
    name,
    value,
    domain,
    path,
    expires,
    httpOnly,
    secure,
    sameSite,
    deleted,
  };
}

/** 内存 CookieJar：支持精准匹配与每跳 Set-Cookie 捕获 */
class MemoryCookieJar {
  constructor(initialCookies = []) {
    /** @type {Map<string, any>} */
    this.map = new Map();
    this.order = [];
    this.captured = [];
    const nowSec = Math.floor(Date.now() / 1000);
    for (const c of initialCookies) {
      if (!c?.name || !c?.domain) continue;
      if (typeof c.expires === "number" && c.expires > 0 && c.expires <= nowSec) continue;
      const item = { ...c, path: c.path || "/" };
      const k = cookieKey(item.name, item.domain, item.path);
      if (!this.map.has(k)) this.order.push(k);
      this.map.set(k, item);
    }
  }

  headerFor(urlObj) {
    const nowSec = Math.floor(Date.now() / 1000);
    const isHttps = urlObj.protocol === "https:";
    const matched = [];
    for (const k of this.order) {
      const c = this.map.get(k);
      if (!c) continue;
      if (typeof c.expires === "number" && c.expires > 0 && c.expires <= nowSec) continue;
      if (c.secure && !isHttps) continue;
      if (!domainMatches(c.domain, urlObj.hostname)) continue;
      if (!pathMatches(c.path, urlObj.pathname)) continue;
      matched.push(c);
    }
    // 路径越长越优先，同名靠前
    matched.sort((a, b) => (b.path?.length || 1) - (a.path?.length || 1));
    return matched.map((c) => `${c.name}=${c.value}`).join("; ");
  }

  absorb(resp, reqUrl) {
    const rawList = typeof resp.headers.getSetCookie === "function"
      ? resp.headers.getSetCookie()
      : [];
    if (!rawList.length) return;
    const nowMs = Date.now();
    for (const line of rawList) {
      const parsed = parseSetCookie(line, reqUrl, nowMs);
      if (!parsed) continue;
      this.captured.push(parsed);
      const k = cookieKey(parsed.name, parsed.domain, parsed.path);
      if (parsed.deleted) {
        this.map.delete(k);
        continue;
      }
      const prev = this.map.get(k);
      const next = {
        name: parsed.name,
        value: parsed.value,
        domain: parsed.domain,
        path: parsed.path,
        expires: parsed.expires,
        httpOnly: parsed.httpOnly,
        secure: parsed.secure,
        sameSite: normalizeSameSite(parsed.sameSite, prev?.sameSite || "Lax"),
      };
      if (!prev) this.order.push(k);
      this.map.set(k, next);
    }
  }

  exportCookies() {
    const nowSec = Math.floor(Date.now() / 1000);
    const out = [];
    for (const k of this.order) {
      const c = this.map.get(k);
      if (!c) continue;
      if (typeof c.expires === "number" && c.expires > 0 && c.expires <= nowSec) continue;
      out.push(c);
    }
    return out;
  }
}

function isNetworkError(err) {
  const msg = String(err?.cause?.code || err?.code || err?.name || "") + " " + String(err?.message || err);
  return /AbortError|Timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR|fetch failed|network/i.test(msg);
}

async function fetchOnce(jar, urlStr, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const u = new URL(urlStr);
  const cookieHdr = jar.headerFor(u);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(u, {
      method: "GET",
      redirect: "manual",
      signal: ctrl.signal,
      headers: {
        ...headers,
        ...(cookieHdr ? { Cookie: cookieHdr } : {}),
      },
    });
    jar.absorb(resp, u);
    return resp;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFollow(jar, startUrl, headers = {}) {
  let cur = startUrl;
  let lastResp = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const resp = await fetchOnce(jar, cur, headers);
    lastResp = resp;
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      await resp.body?.cancel?.().catch(() => {});
      if (!loc) break;
      cur = new URL(loc, cur).toString();
      continue;
    }
    return { resp, finalUrl: cur };
  }
  return { resp: lastResp, finalUrl: cur };
}

async function checkAuthIsLogin(jar, ua) {
  const resp = await fetchOnce(jar, AUTH_IS_LOGIN_URL, {
    "User-Agent": ua,
    Accept: "application/json, text/javascript, */*; q=0.01",
    Referer: "https://auth.huaweicloud.com/authui/login.html",
    "X-Requested-With": "XMLHttpRequest",
  });
  const text = await resp.text();
  try {
    const j = JSON.parse(text);
    return { alive: j.result === "islogin" && Number(j.code) === 201, code: Number(j.code) || resp.status };
  } catch {
    return { alive: false, code: resp.status };
  }
}

/** 与 auth-utils.mjs 保持一致的文件写锁 */
async function withAuthFileLock(filePath, fn) {
  const lockFile = `${filePath}.lock`;
  mkdirSync(dirname(filePath), { recursive: true });
  const deadline = Date.now() + 30_000;
  let locked = false;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockFile, "wx");
      writeFileSync(fd, `${process.pid}\n${new Date().toISOString()}\n`);
      closeSync(fd);
      locked = true;
      break;
    } catch (e) {
      if (e.code !== "EEXIST") break;
      try {
        if (Date.now() - statSync(lockFile).mtimeMs > 120_000) {
          unlinkSync(lockFile);
          continue;
        }
      } catch {
        continue;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  if (!locked) throw new Error("等待登录态写锁超时，未覆盖其他进程的会话");
  try {
    return await fn();
  } finally {
    try { unlinkSync(lockFile); } catch {}
  }
}

function extractGrowBearerToken(state) {
  for (const o of state?.origins || []) {
    if (!String(o?.origin || "").includes("grow.developer.huaweicloud.com")) continue;
    for (const item of o.localStorage || []) {
      if (item?.name === "token" && item?.value) return String(item.value);
    }
  }
  return "";
}

/**
 * 纯 HTTP 主动续期入口。
 * 返回值：
 *   { ok: true, iamId, ssoAlive, ssoCode, updatedCookies }
 *   { ok: false, reason, ssoAlive?, ssoCode?, identity? }
 *   { ok: null, reason }   // 网络抖动或临时异常，不能当掉线
 */
export async function refreshSessionHttp({
  authFile,
  accountId = resolveAccountId(),
  dryRun = false,
  log = () => {},
} = {}) {
  const targetFile = authFile || resolveAuthFile(accountId);
  if (!existsSync(targetFile)) {
    return { ok: false, reason: "no-auth-file" };
  }
  let state;
  try {
    state = JSON.parse(readFileSync(targetFile, "utf8"));
  } catch {
    return { ok: false, reason: "auth-file-corrupt" };
  }
  if (!Array.isArray(state?.cookies) || !state.cookies.length) {
    return { ok: false, reason: "empty-cookies" };
  }

  const meta = loadSessionMeta(accountId);
  const ua = meta?.user_agent || DEFAULT_UA;
  const jar = new MemoryCookieJar(state.cookies);

  let sso;
  try {
    sso = await checkAuthIsLogin(jar, ua);
  } catch (e) {
    if (isNetworkError(e)) {
      return { ok: null, reason: `network-flap:${String(e?.message || e).slice(0, 80)}` };
    }
    return { ok: null, reason: `auth-probe-error:${String(e?.message || e).slice(0, 80)}` };
  }

  const navHeaders = {
    "User-Agent": ua,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };

  // SSO 存活时依次踩控制台 / 成长中心 / 开发者中心 CAS 入口，主动重置 60 分钟空闲超时；
  // devdata/index/islogin 必须带 Referer 才会 302 走 CAS 下发全新的 ECO_CN_ID 与 csrf-eco。
  const targets = [];
  if (sso.alive) {
    targets.push(
      { url: AUTH_CAS_CONSOLE_URL, headers: navHeaders },
      { url: AUTH_CAS_GROW_URL, headers: navHeaders },
      { url: AUTH_CAS_DEVELOPER_URL, headers: navHeaders },
      { url: DEV_IS_LOGIN_URL, headers: { ...navHeaders, Accept: "*/*", Referer: GROW_URL } },
    );
  }
  targets.push({ url: GROW_URL, headers: navHeaders });

  let targetNetErrors = 0;
  for (const t of targets) {
    try {
      const { resp } = await fetchFollow(jar, t.url, t.headers);
      await resp?.body?.cancel?.().catch(() => {});
    } catch (e) {
      if (isNetworkError(e)) targetNetErrors++;
      log(`  [http-refresh] 访问 ${t.url.slice(0, 60)} 异常: ${String(e?.message || e).slice(0, 60)}`);
    }
  }

  // 换票后复检一次 authui/isLogin
  let postSso = sso;
  try {
    const r2 = await checkAuthIsLogin(jar, ua);
    if (r2.alive || r2.code) postSso = r2;
  } catch {
    /* 保留第一次结果 */
  }

  // 验证新版成长中心 /user/info
  const bearer = extractGrowBearerToken(state);
  let infoResp;
  let infoText = "";
  try {
    infoResp = await fetchOnce(jar, `${GROW_API_ORIGIN}${GROW_PATHS.bonusBeans}`, {
      "User-Agent": ua,
      Accept: "application/json, text/plain, */*",
      Origin: "https://grow.developer.huaweicloud.com",
      Referer: GROW_URL,
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    });
    infoText = await infoResp.text();
  } catch (e) {
    if (isNetworkError(e)) {
      return { ok: null, reason: `network-flap:${String(e?.message || e).slice(0, 80)}`, ssoAlive: postSso.alive, ssoCode: postSso.code };
    }
    return { ok: null, reason: `grow-info-error:${String(e?.message || e).slice(0, 80)}`, ssoAlive: postSso.alive, ssoCode: postSso.code };
  }

  let infoJson = null;
  try { infoJson = JSON.parse(infoText); } catch {}

  if (infoResp.status === 401 || infoJson?.code === 10001) {
    return {
      ok: false,
      reason: "logged-out",
      ssoAlive: postSso.alive,
      ssoCode: postSso.code,
    };
  }

  const iamId = infoJson?.data?.iam_id || infoJson?.data?.domain_id;
  if (infoResp.status >= 200 && infoResp.status < 300 && infoJson?.code === 0 && iamId) {
    const idc = checkIdentity(accountId, iamId);
    if (!idc.ok) {
      log(`🚫 [http-refresh] 身份校验失败（${idc.reason}）：${idc.detail}`);
      return { ok: false, reason: `identity-${idc.reason}`, identity: true, ssoAlive: postSso.alive, ssoCode: postSso.code };
    }

    const updatedCookies = jar.captured.length;
    if (!dryRun && updatedCookies > 0) {
      await withAuthFileLock(targetFile, async () => {
        // 读取磁盘最新内容再次合并，避免覆盖并行任务刚写入的其它域 cookie
        let disk = state;
        if (existsSync(targetFile)) {
          try { disk = JSON.parse(readFileSync(targetFile, "utf8")); } catch {}
        }
        const mergeJar = new MemoryCookieJar(disk.cookies || []);
        for (const p of jar.captured) {
          const k = cookieKey(p.name, p.domain, p.path);
          if (p.deleted) {
            mergeJar.map.delete(k);
            continue;
          }
          const prev = mergeJar.map.get(k);
          if (!prev) mergeJar.order.push(k);
          mergeJar.map.set(k, {
            name: p.name,
            value: p.value,
            domain: p.domain,
            path: p.path,
            expires: p.expires,
            httpOnly: p.httpOnly,
            secure: p.secure,
            sameSite: normalizeSameSite(p.sameSite, prev?.sameSite || "Lax"),
          });
        }
        const outCookies = mergeJar.exportCookies();
        const freshKeys = new Set(outCookies.map((c) => `${c.domain}|${c.name}`));
        const carried = (disk.cookies || []).filter(
          (c) => SSO_TICKET_NAMES.has(c.name) && !freshKeys.has(`${c.domain}|${c.name}`),
        );
        const merged = {
          cookies: [...outCookies, ...carried],
          origins: disk.origins || state.origins || [],
        };
        const tmp = `${targetFile}.tmp`;
        writeFileSync(tmp, JSON.stringify(merged, null, 2), "utf8");
        renameSync(tmp, targetFile);
        chmodSync(targetFile, 0o600);
        try { rotateAuthSnapshot(targetFile, merged); } catch {}
      });
    }

    return {
      ok: true,
      iamId,
      ssoAlive: postSso.alive,
      ssoCode: postSso.code,
      updatedCookies,
    };
  }

  if (targetNetErrors > 0) {
    return { ok: null, reason: `network-flap:targets=${targetNetErrors}`, ssoAlive: postSso.alive, ssoCode: postSso.code };
  }
  return {
    ok: null,
    reason: `api-error:${infoJson?.code ?? infoResp.status}`,
    ssoAlive: postSso.alive,
    ssoCode: postSso.code,
  };
}

// 允许命令行直接执行：node scripts/session-refresh.mjs [--dry-run]
if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = process.argv.includes("--dry-run");
  const accountId = resolveAccountId();
  const res = await refreshSessionHttp({
    accountId,
    dryRun,
    log: (...a) => console.log(...a),
  });
  console.log(JSON.stringify({ accountId, dryRun, ...res }, null, 2));
  process.exit(res.ok === true ? 0 : res.ok === null ? 2 : 1);
}
