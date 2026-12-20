#!/usr/bin/env node
/**
 * 常驻扫码登录服务
 *
 * 解决的问题：华为云登录态会在一段时间不活跃后被服务端回收，导致定时任务
 * 因「登录失败」中断，每次都要人肉找二维码重扫。
 *
 * 本脚本常驻运行，提供三件事：
 *   1. 保活：定时以已保存的登录态访问成长中心，维持会话活跃（降低被回收概率）
 *   2. 自检：登录失效时自动拉起二维码，并把状态写到 HTTP 可访问的 JSON
 *   3. 状态页：由同目录下的 scan-portal.html 呈现，随时查看/扫码/确认结果
 *
 * 状态文件（供 HTTP 服务托管）：
 *   /usr/share/novnc/scan-status.json   { status, round, ok, at, message, checkedAt }
 *   /usr/share/novnc/scan-qr.png        当前二维码图片
 *
 * 用法:
 *   node scripts/login-daemon.mjs              # 常驻
 *   node scripts/login-daemon.mjs --once       # 只做一次自检（供 cron 调用）
 */
import { launchPersistentBrowser } from "./browser-utils.mjs";
import { acquire, release } from "./browser-lock.mjs";
import QRCode from "qrcode";
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync, renameSync, rmSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { GROW_URL, authPathsFor } from "./auth-path.mjs";
import { ensureStorageDir, saveAuthState, saveSessionMeta, resolveAuthFile, gotoWithRetry, dataDir } from "./auth-utils.mjs";
import {
  refreshSessionHttp,
  AUTH_CAS_CONSOLE_URL,
  AUTH_CAS_GROW_URL,
  AUTH_CAS_DEVELOPER_URL,
} from "./session-refresh.mjs";
import { checkIdentity } from "./identity-guard.mjs";
import { resolveAccountId, suffixFor } from "./accounts.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = process.env.HWCLOUD_ROOT ? resolve(process.env.HWCLOUD_ROOT) : resolve(__dirname, "..", "..");
const STATE_DIR = process.env.HWCLOUD_STATE_DIR || join(PROJECT_ROOT, "state");
const KEEPALIVE_CONFIG_FILE = process.env.HWCLOUD_KEEPALIVE_CONFIG || join(STATE_DIR, "keepalive.json");

// 多账号：两个守护进程各写各的二维码与状态文件，互不覆盖。
// 主号沿用原文件名，新号带 -acct2 后缀。
const ACCOUNT_ID = resolveAccountId();
/**
 * 该账号的登录态文件与持久化 Chrome Profile 目录。
 * 必须按 ACCOUNT_ID 派生，避免多账号互相覆盖。
 */
const AUTH_FILE = resolveAuthFile(ACCOUNT_ID);
const PROFILE_DIR = authPathsFor(ACCOUNT_ID).profileDir;
const QR_PNG_PATH = `${dataDir()}/${suffixFor(ACCOUNT_ID, "scan-qr", ".png")}`;
const QR_STATUS_PATH = `${dataDir()}/${suffixFor(ACCOUNT_ID, "scan-status", ".json")}`;
const LOGIN_URL = `https://auth.huaweicloud.com/authui/login?service=${encodeURIComponent(GROW_URL)}&locale=zh-cn`;

const POLL_INTERVAL_MS = 3000;
/** 单个二维码的有效期（华为云侧约 2 分钟过期，到点即换新） */
const QR_TTL_MS = Number(process.env.HWCLOUD_QR_TTL_MS || 110_000);
/**
 * 扫码状态页地址（仅用于日志提示）。
 * 通过 HWCLOUD_SCAN_PORTAL 配置，例如 https://scan.example.com/scan.html；
 * 未配置时只提示本机端口，避免把具体部署地址写进公开仓库。
 */
const SCAN_PORTAL = process.env.HWCLOUD_SCAN_PORTAL || "http://127.0.0.1:6080/scan.html";

/** 保活默认 20 分钟（卡在华为云 60 分钟默认空闲超时前），支持 state/keepalive.json 动态自定义 */
const DEFAULT_KEEPALIVE_MIN = 20;
const MIN_KEEPALIVE_MIN = 10;
const MAX_KEEPALIVE_MIN = 180;
/** 每经过多少轮纯 HTTP 保活后顺带跑一次无头浏览器控制台心跳（默认 3 轮 ≈ 60 分钟） */
const BROWSER_HEARTBEAT_EVERY = Math.max(1, Number(process.env.HWCLOUD_BROWSER_HEARTBEAT_EVERY) || 3);

function getKeepaliveMs() {
  try {
    if (existsSync(KEEPALIVE_CONFIG_FILE)) {
      const j = JSON.parse(readFileSync(KEEPALIVE_CONFIG_FILE, "utf8"));
      const mins = Number(j?.intervalMinutes);
      if (Number.isFinite(mins) && mins >= MIN_KEEPALIVE_MIN && mins <= MAX_KEEPALIVE_MIN) {
        return Math.round(mins) * 60 * 1000;
      }
    }
  } catch {
    /* 配置读取失败时回退到环境变量或默认值 */
  }
  const envMs = Number(process.env.HWCLOUD_KEEPALIVE_MS);
  if (Number.isFinite(envMs) && envMs >= 60_000) return envMs;
  return DEFAULT_KEEPALIVE_MIN * 60 * 1000;
}

/** 分片休眠：每 30 秒复读一次配置，面板修改间隔后无需重启守护即可热生效 */
async function sleepKeepalive(getTargetMs) {
  const start = Date.now();
  let lastTarget = getTargetMs();
  for (;;) {
    const target = getTargetMs();
    if (target !== lastTarget) {
      log(`⏱ 保活间隔已热更新：${Math.round(lastTarget / 60000)} 分钟 → ${Math.round(target / 60000)} 分钟`);
      lastTarget = target;
    }
    const remain = target - (Date.now() - start);
    if (remain <= 0) return;
    await new Promise((r) => setTimeout(r, Math.min(remain, 30_000)));
  }
}

/**
 * 扫码成功后的首次复检间隔。
 *
 * 扫码后会话往往还需要几秒到几十秒才真正稳定（服务端票据下发、各子站换票）。
 * 若此时直接睡满一个保活间隔，一旦这期间票据没稳住，用户要等到下个间隔
 * 才会看到「又掉线了」，体感就是「刚扫完没多久又要扫」。
 * 因此扫码成功后先按这个短间隔复检一次，通过后才转入正常保活节奏。
 */
const POST_LOGIN_RECHECK_MS = Number(process.env.HWCLOUD_POST_LOGIN_RECHECK_MS) || 60_000;

/**
 * 保活判定容错次数：浏览器被其它任务占用（"browser has been closed"）
 * 属于环境冲突，不代表登录态失效，不应立即拉起扫码。
 */
const KEEPALIVE_MAX_ENV_ERRORS = Number(process.env.HWCLOUD_KEEPALIVE_MAX_ENV_ERRORS) || 3;

const once = process.argv.includes("--once");
/**
 * --force-scan：即使当前登录态有效，也立即拉起扫码。
 *
 * 用途：用户想主动换账号 / 重新登录时，不必等"失效了才会出码"。
 * 面板的「扫码登录」入口在登录有效时默认只读状态，配这个开关才能主动出码。
 * 注意：强制扫码会覆盖当前账号的登录态（扫码者是谁就是谁），
 * 所以只在用户明确点击时使用。
 */
const forceScan = process.argv.includes("--force-scan");

/**
 * 登录成功后要「顺带踩一遍」的子站，让 SSO 把各站点自己的会话票据种下来，
 * 再统一存进 storageState。
 *
 * 原因：华为云各子站是**独立会话**。只访问成长中心时，存下来的 storageState
 * 里没有 bbs.huaweicloud.com / devstation 的登录票据，
 * 表现为「成长中心能拿积分，但 BBS 提交建议、论坛回答一律跳登录页」
 * （get-personal-info 返回 403 not login）。
 * 在同一浏览器 context 内依次访问这些站点，SSO 会自动完成静默登录并种 cookie。
 */
const SSO_WARMUP_URLS = (process.env.HWCLOUD_SSO_WARMUP || [
  "https://bbs.huaweicloud.com/forum/",
  "https://devstation.developer.huaweicloud.com/",
  "https://edu.huaweicloud.com/",
].join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/** 依次访问子站完成 SSO 落地；失败不影响主流程 */
async function warmupSubSites(page) {
  for (const url of SSO_WARMUP_URLS) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForTimeout(2500);
      log(`SSO 预置：${url} → ${page.url().slice(0, 80)}`);
    } catch (e) {
      log(`SSO 预置失败（忽略）：${url} ${String(e).slice(0, 80)}`);
    }
  }
}

/**
 * 子站登录态探针：BBS 的 get-personal-info 需要登录，
 * 未登录返回 403 {"note":"not login"}，已登录返回 200。
 *
 * 为什么必须单独探：成长中心的 bonus-beans 探针只代表开发者站会话活着，
 * 而 BBS 走的是另一套会话（devdata.huaweicloud.com）。
 * 实测出现过「成长中心 200、BBS 403 not login」的状态，
 * 此时建议提交与论坛回答都会静默跳登录页。
 */
async function probeSubSites(page) {
  try {
    await page.goto("https://bbs.huaweicloud.com/forum/", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await page.waitForTimeout(2500);
    let csrf = null;
    const onReq = (req) => {
      const t = req.headers()["csrf"];
      if (t && !csrf) csrf = t;
    };
    page.on("request", onReq);
    await page.goto("https://bbs.huaweicloud.com/forum/forum-0120157023154615007-1.html", {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    }).catch(() => {});
    await page.waitForTimeout(4000);
    page.off("request", onReq);

    const r = await page.evaluate(async (csrf) => {
      const headers = { "content-type": "application/json" };
      if (csrf) headers.csrf = csrf;
      try {
        const res = await fetch(
          "https://devdata.huaweicloud.com/rest/developer/fwdu/rest/developer/user/hdcnforumservice/v1/get-personal-info",
          { method: "POST", credentials: "include", headers, body: "{}" },
        );
        return { status: res.status, body: (await res.text()).slice(0, 80) };
      } catch (e) {
        return { status: 0, body: String(e) };
      }
    }, csrf);

    if (r.status === 200) return { ok: true };
    if (/not login/i.test(r.body)) return { ok: false, detail: "BBS not login" };
    // 缺 csrf 的 403 说明会话在、只是没截到 token，不算掉线
    if (r.status === 403 && /csrf/i.test(r.body)) return { ok: true };
    // 探针本身失败（fetch 抛错=网络层问题）不算掉线
    if (r.status === 0) return { ok: true, detail: "probe-network-error(不计失效)" };
    return { ok: false, detail: `BBS 探针 HTTP ${r.status}` };
  } catch (e) {
    // page.goto 网络抖动（ERR_NETWORK_CHANGED 等）≠ 子站掉线，不下失效结论
    const msg = String(e?.message || e);
    if (/ERR_NETWORK_CHANGED|ERR_TIMED_OUT|ERR_CONNECTION_RESET|ERR_ABORTED|Timeout|timeout|net::/i.test(msg)) {
      return { ok: true, detail: `subsite-network-flap(不计失效):${msg.split("\n")[0].slice(0, 50)}` };
    }
    return { ok: false, detail: String(e).slice(0, 80) };
  }
}

const log = (...a) =>
  console.log(new Date().toISOString().slice(11, 19), ...a);

/** 扫码成功后立即把账号登记进 points-index.json（增量合并，避免新装面板看不到账号） */
function registerAccountInIndex(id) {
  const file = `${dataDir()}/points-index.json`;
  const lock = `${file}.lock`;
  let acquired = false;
  for (let i = 0; i < 50; i++) {
    try { mkdirSync(lock); acquired = true; break; }
    catch (e) {
      if (e.code !== "EEXIST") break;
      const waitUntil = Date.now() + 80;
      while (Date.now() < waitUntil) { /* brief spin */ }
    }
  }
  try {
    let idx = { accounts: {}, accountOrder: [] };
    try { if (existsSync(file)) idx = JSON.parse(readFileSync(file, "utf8")); } catch {}
    if (!idx.accounts || typeof idx.accounts !== "object") idx.accounts = {};
    if (!Array.isArray(idx.accountOrder)) idx.accountOrder = [];
    const label = id === "main" ? "账号 1" : `账号 ${id}`;
    idx.accounts[id] = {
      ...(idx.accounts[id] || {}),
      label,
      nickname: (idx.accounts[id] || {}).nickname || label,
    };
    if (!idx.accountOrder.includes(id)) idx.accountOrder.push(id);
    idx.updatedAt = new Date().toISOString();
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(idx, null, 2), "utf8");
    renameSync(tmp, file);
    log(`已登记到面板账号清单：${id}`);
  } catch (e) {
    log(`⚠️ 登记账号清单失败（忽略）：${String(e).slice(0, 60)}`);
  } finally {
    if (acquired) {
      try { rmSync(lock, { recursive: true, force: true }); } catch {}
    }
  }
}

function writeStatus(patch) {
  let cur = {};
  try {
    if (existsSync(QR_STATUS_PATH)) {
      cur = JSON.parse(readFileSync(QR_STATUS_PATH, "utf8"));
    }
  } catch {
    /* ignore */
  }
  const next = { ...cur, ...patch, at: Date.now() };
  try {
    writeFileSync(QR_STATUS_PATH, JSON.stringify(next), "utf8");
  } catch {
    /* ignore */
  }
}

/** 用已保存登录态检查是否仍有效 */
function hasExistingProfile(dir) {
  return existsSync(join(dir, "Default")) || existsSync(join(dir, "Local State"));
}

async function seedCookiesIntoContext(ctx, authFile) {
  if (!existsSync(authFile)) return false;
  try {
    const data = JSON.parse(readFileSync(authFile, "utf8"));
    const list = (data?.cookies || []).filter((c) => c?.name && c?.domain);
    if (!list.length) return false;
    await ctx.addCookies(list);
    return true;
  } catch {
    return false;
  }
}

/** 自动检测并点击登录后的「信任此浏览器/设备」弹窗（若出现在浏览器端） */
async function tryClickTrustConfirm(page) {
  try {
    return await page.evaluate(() => {
      const txt = (document.body?.innerText || "").trim();
      if (!/信任此浏览器|信任此设备|信任该设备/.test(txt)) return { clicked: false };
      // 若有勾选框先勾选
      for (const cb of document.querySelectorAll('input[type="checkbox"]')) {
        const lbl = cb.closest("label")?.innerText || cb.parentElement?.innerText || "";
        if (/信任/.test(lbl) && !cb.checked) cb.click();
      }
      const btns = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')];
      for (const el of btns) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const label = (el.innerText || el.value || "").trim();
        if (/^(信任|确认信任|信任此浏览器|信任此设备|信任该设备|是|确定)$/.test(label)) {
          el.click();
          return { clicked: true, label };
        }
      }
      return { clicked: false, sawPrompt: true };
    });
  } catch {
    return { clicked: false };
  }
}

/** 在同一浏览器上下文内顺带踩控制台与开发者中心 CAS，触发 IAM 官方活跃心跳并同步子站票据 */
async function touchConsoleAndDeveloperCas(ctx, { consoleWaitMs = 5000 } = {}) {
  const targets = [
    { name: "控制台 CAS", url: AUTH_CAS_CONSOLE_URL, waitMs: consoleWaitMs },
    { name: "开发者中心 CAS", url: AUTH_CAS_DEVELOPER_URL, waitMs: 2000 },
  ];
  for (const t of targets) {
    let p = null;
    try {
      p = await ctx.newPage();
      await p.goto(t.url, { waitUntil: "domcontentloaded", timeout: 25_000 });
      if (t.waitMs > 0) await p.waitForTimeout(t.waitMs);
    } catch (e) {
      log(`  ⚠️ ${t.name} 续活跳过: ${String(e?.message || e).split("\n")[0].slice(0, 60)}`);
    } finally {
      if (p) await p.close().catch(() => {});
    }
  }
}

async function checkSession({ forceBrowserHeartbeat = false } = {}) {
  if (!existsSync(AUTH_FILE) && !hasExistingProfile(PROFILE_DIR)) {
    return { ok: false, reason: "no-auth-file" };
  }
  if (!(await acquireBrowserLock("保活探测"))) {
    // 另有进程正在访问华为云：不并发，本次不作结论（等下一轮）。
    // 并发访问会让 SSOTGC 被别处消费掉，反而制造「掉线」假象。
    return { ok: null, reason: "busy" };
  }
  try {
    // Layer 1：纯 HTTP 主动续期（authui/isLogin + 控制台/成长中心/开发者中心 CAS + /user/info）
    if (existsSync(AUTH_FILE)) {
      const hr = await refreshSessionHttp({ authFile: AUTH_FILE, accountId: ACCOUNT_ID, log });
      if (hr.ok === true && hr.ssoAlive && !forceBrowserHeartbeat) {
        log(`  [http-refresh] ✅ 纯 HTTP 续期成功（sso=${hr.ssoCode}, 捕获Set-Cookie=${hr.updatedCookies}）`);
        return { ok: true, iamId: hr.iamId, via: "http", ssoCode: hr.ssoCode };
      }
      if (hr.ok === false && hr.identity) {
        return hr;
      }
      if (hr.ok === null) {
        return hr;
      }
      if (hr.ok === true && forceBrowserHeartbeat) {
        log(`  [keepalive] 纯 HTTP 通过（sso=${hr.ssoCode}），本轮按周期顺带执行浏览器控制台心跳…`);
      } else {
        log(`  [keepalive] 纯 HTTP 未能完全续活（ok=${hr.ok}, sso=${hr.ssoCode ?? "-"}, reason=${hr.reason || "sso-not-201"}），转入持久化浏览器兜底…`);
      }
    }
    // Layer 2：持久化 Chrome Profile 兜底续期 + 控制台真实活跃心跳
    // 浏览器层任何异常都只降级为「本轮未完成」，绝不能冒泡把守护进程带崩。
    // 2026-12-13 踩坑：Playwright 浏览器二进制被换掉后 launchPersistentBrowser 抛错，
    // 异常一路冒到 main 导致 uncaughtException 退出，systemd 拉起后立刻又巡检，
    // 形成「崩溃→重启→补跑失败→再崩溃」每小时一轮的死循环。
    try {
      return await checkSessionBrowserInner();
    } catch (e) {
      const msg = String(e?.message || e).split("\n")[0].slice(0, 160);
      const browserBroken = /Executable doesn't exist|Looks like Playwright|browserType\.launch/i.test(msg);
      if (browserBroken) {
        log(`  ⚠️ 浏览器不可用（${msg}），本轮跳过浏览器兜底。纯 HTTP 续期正常时不影响登录态`);
        log("     修复：在 runner/ 下执行 npx playwright install chromium");
      } else {
        log(`  ⚠️ 浏览器兜底异常（${msg}），本轮按未完成处理，下轮再试`);
      }
      return { ok: null, reason: "browser-error" };
    }
  } finally {
    releaseBrowserLock();
  }
}

/** 取浏览器互斥锁；拿不到返回 false（等不到就跳过本轮，不硬挤） */
async function acquireBrowserLock(note, timeoutMs = 120_000) {
  const got = await acquire(ACCOUNT_ID, { timeoutMs, note });
  if (got) _holdingBrowserLock = true;
  return got;
}
function releaseBrowserLock() {
  if (_holdingBrowserLock) {
    release(ACCOUNT_ID);
    _holdingBrowserLock = false;
  }
}
let _holdingBrowserLock = false;

async function checkSessionBrowserInner() {
  const hadProfile = hasExistingProfile(PROFILE_DIR);
  const ctx = await launchPersistentBrowser(PROFILE_DIR, { headless: true });
  try {
    let seeded = false;
    if (!hadProfile && existsSync(AUTH_FILE)) {
      seeded = await seedCookiesIntoContext(ctx, AUTH_FILE);
    }
    const page = ctx.pages()[0] || (await ctx.newPage());
    // 先走成长中心 CAS 换票入口，让服务端校验 SSOTGC 并重置票据
    await page.goto(AUTH_CAS_GROW_URL, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    const { probeGrowSession } = await import("./grow-session.mjs");

    const probeLoops = async () => {
      let res = { ok: null, reason: "network-or-api-error" };
      for (let i = 0; i < 4; i++) {
        await page.waitForTimeout(3000);
        const curUrl = page.url();
        if (/auth\.huaweicloud\.com|id[0-9]*\.cloud\.huawei\.com/i.test(curUrl)) {
          if (i >= 1) return { ok: false, reason: "logged-out" };
          continue;
        }
        res = await probeGrowSession(page);
        if (res.ok === true) return res;
        if (res.ok === null && /Execution context was destroyed/i.test(String(res.reason || ""))) {
          continue;
        }
        if (res.ok === null) return res;
      }
      if (/auth\.huaweicloud\.com|id[0-9]*\.cloud\.huawei\.com/i.test(page.url())) {
        return { ok: false, reason: "logged-out" };
      }
      return res;
    };

    let result = await probeLoops();

    // 若已有 Profile 落在登录页且尚未从 AUTH_FILE 预热，补注入一次再走 CAS
    if (result.ok === false && !seeded && existsSync(AUTH_FILE) && page.url().includes("auth.huaweicloud.com")) {
      seeded = await seedCookiesIntoContext(ctx, AUTH_FILE);
      if (seeded) {
        await page.goto(AUTH_CAS_GROW_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
        result = await probeLoops();
      }
    }

    if (result.ok === true) {
      const idc = checkIdentity(ACCOUNT_ID, result.iamId);
      if (!idc.ok) {
        // 身份不对的会话绝不能续命/覆盖，否则「保活成功」会掩盖串号
        log(`🚫 身份校验失败（${idc.reason}）：${idc.detail}`);
        return { ok: false, reason: `identity-${idc.reason}`, identity: true };
      }
      const ua = await page.evaluate(() => navigator.userAgent).catch(() => "");
      // 顺带访问控制台与开发者中心 CAS，触发 IAM 官方活跃心跳重置 60 分钟倒计时
      await touchConsoleAndDeveloperCas(ctx, { consoleWaitMs: 5000 });
      await saveAuthState(ctx, AUTH_FILE);
      chmodSync(AUTH_FILE, 0o600);
      if (ua) saveSessionMeta({ user_agent: ua, refreshed_by: "keepalive-browser" }, ACCOUNT_ID);
      return { ...result, via: "browser" };
    }
    return result;
  } catch (e) {
    // 关键（2026-11-04）：网络抖动 ≠ 登录失效。
    const msg = String(e?.message || e);
    if (/ERR_NETWORK_CHANGED|ERR_TIMED_OUT|ERR_CONNECTION_RESET|ERR_ABORTED|Timeout|timeout|net::/i.test(msg)) {
      return { ok: null, reason: `network-flap:${msg.split("\n")[0].slice(0, 80)}` };
    }
    return { ok: false, reason: String(e).slice(0, 120) };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * 扫码/保活成功后自动跑当日任务。
 * 设计要点：
 *   - 用锁文件+运行标记防重入：一轮保活周期（acct2=30min）触发一次足矣；
 *   - daily-run.sh 自带幂等（签到/发文/DevSpace 均先查今日明细，已到账即跳过），
 *     所以「多跑」没有副作用，跑空了也只是几条「已到账，跳过」日志；
 *   - 不等待、不阻塞保活循环：后台执行，日志进 runner 自己的 logs 目录。
 */
let lastDailyRunAt = 0;
/**
 * 触发当日 + 当周任务。
 *
 * 2026-12-06 修：此前扫码/保活成功只拉 daily-run.sh，weekly-run.sh 从不由守护触发，
 * 只能等 cron 周一 09:00。用户扫完码当天每周任务（Agent Star / Agent Issue）就一直没做，
 * 面板上看着「已登录却停在未完成」。现在两个都拉：
 *   - daily-run.sh / weekly-run.sh 各自带 flock 锁 + schedule-gate 开关 + grow-v2-run 内部
 *     逐项按官方 isFinish/流水幂等，已完成的项会跳过，所以多跑没有副作用；
 *   - 两者用不同的锁文件（grow-v2-<acc>.lock 是同一个？见下），因此串行拉起，
 *     避免同一账号并发开两个浏览器会话互相抢登录态。
 */
function triggerDailyRun({ force = false } = {}) {
  if (process.env.HWCLOUD_AUTO_TASKS === '0') return false;
  const now = Date.now();
  // 保活周期内至少间隔 5 小时触发一次；扫码刚重新登录（force=true）时允许立刻补跑当日漏掉的任务
  if (!force && now - lastDailyRunAt < 5 * 3600 * 1000) return false;
  lastDailyRunAt = now;
  const dir = process.cwd();
  const logFile = `${dir}/logs/auto-daily-${ACCOUNT_ID}-${new Date().toISOString().slice(0, 10)}.log`;
  try {
    // 串行执行：先日任务再周任务。两个脚本共用 logs/grow-v2-<acc>.lock，必须串行。
    // 优先通过 systemd-run 放进独立 transient unit，避免登录守护重启（如 apt 升级）时
    // 连同 cgroup 把正在跑的任务拦腰杀掉并留下未结束的历史记录。
    const env = { ...process.env, HWCLOUD_ACCOUNT: ACCOUNT_ID };
    const unitName = `hwcloud-postscan-${ACCOUNT_ID}-${Date.now()}`;
    const KEEP_ENV = ["PATH", "HOME", "LANG", "DISPLAY", "HWCLOUD_ACCOUNT", "HWCLOUD_DATA_DIR", "PANEL_STATIC_DIR"];
    const setenv = KEEP_ENV.filter((k) => env[k]).map((k) => `--setenv=${k}=${env[k]}`);
    let child;
    try {
      child = spawn("systemd-run", [
        "--collect", "--quiet", `--unit=${unitName}`,
        `--working-directory=${dir}`,
        ...setenv,
        "--", "/bin/bash", "-c", "bash scripts/daily-run.sh; bash scripts/weekly-run.sh",
      ], { cwd: dir, detached: true, stdio: ["ignore", "ignore", "ignore"], env });
    } catch {
      child = spawn("/bin/bash", ["-c",
        "bash scripts/daily-run.sh; bash scripts/weekly-run.sh",
      ], { cwd: dir, detached: true, stdio: ["ignore", "ignore", "ignore"], env });
    }
    child.unref();
    log(`🚀 已后台触发每日+每周任务（账号 ${ACCOUNT_ID}，详见 ${dir}/logs/daily-*.log 与 weekly-*.log）`);
    return true;
  } catch (e) {
    log(`⚠️ 触发每日/每周任务失败: ${String(e).slice(0, 80)}`);
    return false;
  }
}

/**
 * 当日任务兜底巡检。
 *
 * 准点触发交给 cron（每天 07:30 北京时间），但机器重启、cron 漏跑、
 * 或当天任务跑到一半被杀时，会整天没有分数。所以在登录守护里加一层巡检：
 *
 *   · 从 07:30 起，每 5 小时巡检一次（≈12:30 / 17:30 / 22:30，跨天重置）；
 *   · 巡检只回答一个问题：今天有没有一条成功的完整每日流程；
 *   · 有 → 什么都不做；没有 → 补跑一次；
 *   · 该账号的锁仍被活进程持有时跳过，绝不和正在跑的任务抢浏览器。
 *
 * 补跑用的是 daily-run.sh，脚本内部按官方 isFinish 逐项幂等，
 * 万一判断有偏差，最坏也只是多几行「本周期已完成，跳过」。
 */
const DAILY_START_MINUTES = Number(process.env.HWCLOUD_DAILY_START_MINUTES || 7 * 60 + 30); // 07:30
const CATCHUP_INTERVAL_MS = Number(process.env.HWCLOUD_CATCHUP_INTERVAL_H || 5) * 3600 * 1000;

function cstDateOf(iso) {
  try {
    return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  } catch {
    return "";
  }
}

function cstToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
}

/** 当前北京时间的「当天第几分钟」，用于和 07:30 比较 */
function cstMinutesNow() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return h * 60 + m;
}

/** 今天是否已有一条成功结束的完整每日流程 */
function hasSuccessfulDailyToday() {
  try {
    const dir = join(STATE_DIR, "runs");
    const today = cstToday();
    for (const f of readdirSync(dir)) {
      if (!f.startsWith(`run-${ACCOUNT_ID}-`) || !f.endsWith(".json")) continue;
      let j;
      try {
        j = JSON.parse(readFileSync(join(dir, f), "utf8"));
      } catch {
        continue;
      }
      if (j.key !== "full-daily") continue;
      if (cstDateOf(j.startedAt) !== today) continue;
      if (j.exitCode === 0) return true;
    }
  } catch {}
  return false;
}

/**
 * 巡检节流时间戳落盘。
 * 只放内存的话，守护进程一旦重启（崩溃、systemd 重启、机器重启）就归零，
 * 重启后第一轮保活立刻又巡检一次，形成「崩→重启→立刻补跑→再崩」的循环。
 */
function catchupStampFile() {
  return join(STATE_DIR, `catchup-${ACCOUNT_ID}.json`);
}

function readLastCatchupAt() {
  try {
    const j = JSON.parse(readFileSync(catchupStampFile(), "utf8"));
    const v = Number(j?.lastCatchupAt || 0);
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function writeLastCatchupAt(ts) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(catchupStampFile(), JSON.stringify({ lastCatchupAt: ts, updatedAt: new Date().toISOString() }, null, 2));
  } catch {}
}

/** 该账号是否已有活进程持锁（cron 记账或面板执行器写的锁） */
function accountLockLive() {
  try {
    const f = join(STATE_DIR, "locks", `${ACCOUNT_ID}.lock`);
    if (!existsSync(f)) return false;
    const j = JSON.parse(readFileSync(f, "utf8"));
    if (!j?.pid) return false;
    process.kill(j.pid, 0);
    return true;
  } catch {
    return false;
  }
}

let lastCatchupAt = 0;

function catchUpMissedDaily() {
  // 上游停服等场景的总开关：关闭后连兜底巡检也不跑（保活不受影响）
  if (process.env.HWCLOUD_AUTO_TASKS === "0") return false;
  try {
    const gateFile = join(PROJECT_ROOT, "control", "schedule.mjs");
    if (existsSync(gateFile)) {
      const schedule = JSON.parse(readFileSync(join(STATE_DIR, "schedule.json"), "utf8"));
      if (schedule?.autoRun === false) return false;
    }
  } catch {}

  // 07:30 之前不巡检：还没到今天的起跑点，抢跑会和 cron 撞车
  if (cstMinutesNow() < DAILY_START_MINUTES) return false;

  const now = Date.now();
  // 巡检节奏：每 5 小时一次，时间戳落盘，守护重启也不会重置节流
  const last = Math.max(lastCatchupAt, readLastCatchupAt());
  if (now - last < CATCHUP_INTERVAL_MS) return false;
  lastCatchupAt = now;
  writeLastCatchupAt(now);

  // 已有活进程在跑（cron 或面板触发），别插一脚
  if (accountLockLive()) return false;

  if (hasSuccessfulDailyToday()) {
    log("🗓 巡检：今日每日任务已跑过，跳过");
    return false;
  }

  const today = cstToday();
  log(`🗓 巡检：今日（${today}）还没有成功的每日任务，兜底补跑一次`);
  return triggerDailyRun({ force: true });
}

/** 扫码登录成功并释放浏览器锁后，立刻后台拉起一次积分采集，避免面板一直停在「待采集」 */
function triggerPointsRefresh() {
  const dir = process.cwd();
  try {
    const child = spawn("/bin/bash", ["scripts/refresh-points.sh"], {
      cwd: dir,
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
      env: { ...process.env, HWCLOUD_ACCOUNT: ACCOUNT_ID },
    });
    child.unref();
    log(`🔄 已后台触发首次积分采集（refresh-points.sh，账号 ${ACCOUNT_ID}）`);
  } catch (e) {
    log(`⚠️ 触发积分采集失败: ${String(e).slice(0, 80)}`);
  }
}

/** 拉起扫码流程：无限刷新二维码，直到扫码成功（进程被终止才结束）
 *
 *  例外：--once（cron 的单次自检）下必须有上限。
 *  2026-11-07 踩坑：daily-run 调 `login-daemon.mjs --once` 自愈，登录态失效时
 *  这里的无限循环把整轮 daily-run 挂住了一整天——11-07 那轮一直等到 11-08
 *  用户扫码才继续，期间和 11-08 的正常轮次并发跑，重复发文。
 *  所以 once 模式只等 MAX_ONCE_SCAN_MS，超时即返回 false，让 daily-run 按
 *  「登录态仍失效」正常收尾（exit 2），而不是挂到天荒地老。
 *  常驻守护（非 once）不受影响，仍无限等待。
 */
async function runQrLogin() {
  ensureStorageDir();
  // 扫码要开有头浏览器，同样占用华为云会话，必须与其它组件串行。
  //
  // ⚠️ 2026-11-12 踩到的大坑：常驻守护的扫码流程是**无限等待**（用户可能睡觉后才扫），
  //   而它一直持着浏览器锁 → 每轮保活都拿不到锁 → 登录态无人维护 → 最终失效。
  //   主号因此 14 小时没保活、当天 0 分（账号2 恰好没触发扫码，所以正常）。
  //
  //   修法：
  //     ① 取锁改成短超时（拿不到就跳过本轮，绝不长等）；
  //     ② 用**外层循环**限制单次持锁时长，到点放锁让保活跑一轮，再重新来过。
  for (;;) {
    if (!(await acquireBrowserLock("扫码登录", 60_000))) {
      log("⚠️ 未能取得浏览器互斥锁（另有进程在访问华为云），本次不拉起扫码");
      return false;
    }
    let r;
    try {
      r = await runQrLoginInner();
      // "yield" = 该放锁让位给保活了，外层循环会重新取锁继续
      if (r === "yield") continue;
    } finally {
      releaseBrowserLock();
    }
    // 扫码成功后：优先直接触发当周+当日任务（两个脚本都幂等且末尾自带 points-snapshot 刷看板），
    // 避免和 refresh-points.sh 抢锁；仅当关闭自动任务时回落到只刷看板。
    if (r === true) {
      if (!triggerDailyRun({ force: true })) triggerPointsRefresh();
    }
    return r;
  }
}

async function runQrLoginInner() {
  // once 模式下最多等这么久就放弃；常驻守护为 Infinity
  const MAX_ONCE_SCAN_MS = Number(process.env.HWCLOUD_ONCE_SCAN_LIMIT_MS) || 8 * 60 * 1000;
  const deadline = once ? Date.now() + MAX_ONCE_SCAN_MS : Infinity;
  // 持锁时长上限：到点就**主动放锁并结束本轮**，让保活有机会跑一次。
  //
  // 为什么需要（2026-11-12 实际踩到）：常驻守护的扫码是无限等待的，
  // 若一直持锁，保活永远拿不到锁 → 登录态彻底没人维护 → 失效。
  // 主号因此掉了 14 小时、当天 0 分。
  // 折中：每持锁 10 分钟就放一次锁（二维码也顺带刷新），
  // 保活最多被推迟 10 分钟——远好过被无限期挡住。
  const LOCK_HOLD_MAX_MS = Number(process.env.HWCLOUD_LOCK_HOLD_MAX_MS) || 10 * 60 * 1000;
  const lockDeadline = Date.now() + LOCK_HOLD_MAX_MS;
  // 使用持久化 Chrome Profile 执行扫码（保留 IndexedDB、浏览器指纹与信任设备状态），
  // 且 launchPersistentBrowser 内置 --disable-gpu 适配 Xvfb。
  const ctx = await launchPersistentBrowser(PROFILE_DIR, { headless: false });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 90000 }).catch((e) => {
      log(`⚠️ 打开登录页网络失败（${String(e?.message || e).split("\n")[0].slice(0, 80)}），继续生成二维码`);
    });

    // 无限循环刷新二维码：直到扫码成功或进程被外部终止。
    // 不设轮次上限——用户可能隔很久才看到（例如睡觉/外出），
    // 旧实现 20 轮（约 37 分钟）后放弃并写 failed，导致「醒来二维码已过期」。
    let round = 0;
    for (;;) {
      // once 模式到达上限即放弃，避免把 daily-run 挂住（见函数头说明）
      if (Date.now() >= deadline) {
        log(`⏱ once 模式等待扫码超过 ${Math.round(MAX_ONCE_SCAN_MS / 60000)} 分钟，放弃本次自愈`);
        writeStatus({
          status: "need-scan",
          ok: false,
          message: "等待扫码超时（cron 单次自检已退出，常驻守护仍在等待）",
        });
        await ctx.close().catch(() => {});
        return false;
      }
      round++;
      // 持锁超时 → 交给外层放锁，让保活有机会跑一轮，然后重新取锁继续。
      // 返回 "yield" 是本函数与 runQrLogin 约定的信号（见那里的外层循环）。
      if (Date.now() >= lockDeadline && !once) {
        log(`⏱ 持锁已达 ${Math.round(LOCK_HOLD_MAX_MS / 60000)} 分钟，放锁让保活跑一轮后继续`);
        writeStatus({
          status: "need-scan", ok: false,
          message: "已释放浏览器锁以执行保活，稍后自动恢复扫码",
        });
        return "yield";
      }
          if (new URL(page.url()).hostname !== 'auth.huaweicloud.com') {
        await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => {
          log(`⚠️ 回登录页网络失败（${String(e?.message || e).split("\n")[0].slice(0, 80)}），5 秒后重试`);
        });
      }
      const data = await page
        .evaluate(async () => {
          const r = await fetch("/authui/qrcode", {
            credentials: "include",
            cache: "no-store",
            headers: { accept: "application/json" },
          });
          return await r.json();
        })
        .catch((e) => ({ error: String(e) }));

      if (data?.error || !data?.qrcode_content) {
        log(`第 ${round} 轮取码失败: ${data?.error || "无 qrcode_content"}`);
        await page.waitForTimeout(5000);
        continue;
      }

      const png = await QRCode.toBuffer(data.qrcode_content, {
        width: 420,
        margin: 1,
      });
      writeFileSync(QR_PNG_PATH, png);
      writeStatus({
        status: "waiting",
        round,
        ok: null,
        qrAt: Date.now(),
        message: "等待扫码…",
      });
      log(`第 ${round} 轮二维码已生成，等待扫码…`);

      const clientKey = data.client_key;
      log(`第 ${round} 轮 client_key=${String(clientKey).slice(0, 8)}…`);
      writeFileSync(
        "/tmp/qr-current-key.txt",
        `${round}\t${clientKey}\t${Date.now()}\n`,
      );
      const qrDeadline = Date.now() + QR_TTL_MS; // 二维码有效期
      let lastCode = "";
      while (Date.now() < qrDeadline) {
        await page.waitForTimeout(POLL_INTERVAL_MS);
        const st = await page
          .evaluate(
            async ({ ck, service }) => {
              // ⚠️ 必须带 service 参数（与已验证可用的 qr-login.mjs 一致）：
              // 服务端据此判断登录成功后的跳转目标，缺了它状态永远停在 "new"，
              // 表现为「扫码了但一直显示等待/失效」。
              const qs = new URLSearchParams({ client_key: ck, service });
              const r = await fetch("/authui/qrcode/status?" + qs.toString(), {
                credentials: "include",
                cache: "no-store",
                headers: { accept: "application/json" },
              });
              return await r.json();
            },
            { ck: clientKey, service: GROW_URL },
          )
          .catch(() => null);

        const code = st?.status ?? st?.qrcode_status ?? "";
        // 状态变化时记日志，便于排查「扫了但没反应」
        if (code && code !== lastCode) {
          log(`  轮询状态变化: ${lastCode || "(初始)"} → ${code}`);
          lastCode = code;
        }
        // ⚠️ 接口实际返回的状态名是小写的 authorizing/authorized/expired，
        // 与 qr-login.mjs 保持一致；大写写法永远匹配不上（曾导致「扫码不认」）。
        if (code === "authorizing") {
          writeStatus({ status: "scanned", message: "已扫描，请在手机上确认" });
        } else if (code === "authorized") {
          writeStatus({ status: "confirmed", message: "已确认，正在登录…" });
          // 关键：必须跳转到接口给出的 redirect_url 才能完成换票，
          // 少了这步即使手机上点了确认也登不进去。
          if (st?.redirect_url) {
            await gotoWithRetry(page, st.redirect_url).catch((e) => {
              log(`⚠️ redirect_url 换票网络失败（${String(e?.message || e).split("\n")[0].slice(0, 80)}），稍后复检`);
            });
            await page.waitForTimeout(4000);
            const trust1 = await tryClickTrustConfirm(page);
            if (trust1.clicked) {
              log(`✅ 检测到「信任此浏览器/设备」弹窗，已自动点击：${trust1.label}`);
              await page.waitForTimeout(2000);
            } else if (trust1.sawPrompt) {
              log("ℹ️ 检测到信任设备提示文案，但未命中可点击确认按钮");
            }
          } else {
            log("⚠️ authorized 但未返回 redirect_url");
          }
          await gotoWithRetry(page, GROW_URL).catch((e) => {
            log(`⚠️ 回成长中心网络失败（${String(e?.message || e).split("\n")[0].slice(0, 80)}），稍后复检`);
          });
          await page.waitForTimeout(4000);
          const trust2 = await tryClickTrustConfirm(page);
          if (trust2.clicked) {
            log(`✅ 跳转后检测到「信任此浏览器/设备」弹窗，已自动点击：${trust2.label}`);
            await page.waitForTimeout(2000);
          }
          // 判定与保存顺序完全沿用 qr-login.mjs（已验证可用）：
          // 先 storageState 落盘，再翻页面文案判定，避免「判失败就不存」导致
          // 明明登录成功却丢登录态。
          // 落盘前先滚一遍子站，让 BBS / devstation / edu 的会话票据也进 storageState。
          // 新成长中心先完成身份核验，避免无关旧子站预热打断换票。
          // 保存失败不能把守护整个炸掉：以前异常会一路冒到 main，systemd 重启后
          // 状态页又回到「等待扫码」，用户看到的就是「扫了、确认了，却毫无反应」。
          // 现在改为就地兜住、写清状态，然后继续换新码让用户重试。
          try {
            const { probeGrowSession: _probe } = await import('./grow-session.mjs');
            const pre = await _probe(page).catch(() => ({ ok: null }));
            if (pre.ok === true) {
              const idc = checkIdentity(ACCOUNT_ID, pre.iamId, { pin: false });
              if (!idc.ok) {
                log(`🚫 扫码身份不符，已拒绝保存（${idc.reason}）：${idc.detail}`);
                writeStatus({
                  status: "error",
                  ok: false,
                  message: `扫的不是这个账号：${idc.detail}。请用「${ACCOUNT_ID}」对应的华为云账号重新扫码。`,
                });
                await page.waitForTimeout(3000);
                continue;
              }
            }
            await saveAuthState(ctx, AUTH_FILE);
            chmodSync(AUTH_FILE, 0o600);
          } catch (e) {
            const msg = String(e?.message || e).slice(0, 160);
            log(`❌ 登录态保存失败：${msg}`);
            writeStatus({
              status: "error",
              ok: false,
              message: `手机已确认，但登录态保存失败：${msg}。请重新扫码。`,
            });
            // 不 break：break 会结束扫码让 main 返回、systemd 重启，状态随之被
            // 覆盖成「等待扫码」，用户完全看不出刚才失败过。这里稍等后继续换新码。
            await page.waitForTimeout(3000);
            continue;
          }
                    const { probeGrowSession } = await import('./grow-session.mjs');
          await page.goto(GROW_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
          const loginProbe = await probeGrowSession(page);
          const ok = loginProbe.ok === true;
          if (ok) {
            const idc = checkIdentity(ACCOUNT_ID, loginProbe.iamId);
            if (!idc.ok) {
              log(`🚫 扫码身份不符（${idc.reason}）：${idc.detail}`);
              writeStatus({ status: "error", ok: false, message: `扫的不是这个账号：${idc.detail}` });
              await page.waitForTimeout(3000);
              continue;
            }
            const ua = await page.evaluate(() => navigator.userAgent).catch(() => "");
            // 登录成功后顺带踩一遍控制台与开发者中心 CAS，确保初始 storageState 带齐各子站票据
            await touchConsoleAndDeveloperCas(ctx, { consoleWaitMs: 4000 });
            await saveAuthState(ctx, AUTH_FILE);
            chmodSync(AUTH_FILE, 0o600);
            if (ua) saveSessionMeta({ user_agent: ua, refreshed_by: "qr-login" }, ACCOUNT_ID);
            registerAccountInIndex(ACCOUNT_ID);
            writeStatus({
              status: "done",
              ok: true,
              message: "登录成功",
              loginAt: Date.now(),
            });
            log("✅ 登录成功，持久化 Profile 与登录态已保存");
            return true;
          }
          if (loginProbe.ok === null) {
            writeStatus({ status: 'error', ok: null,
              message: '授权已保存，但新版接口暂无法确认，请检查参与资格或稍后重试' });
            return false;
          }
          log(`⚠️ 已确认但登录态未生效（页面文案未命中，原因 ${loginProbe.reason}），换新码重试`);
          writeStatus({ status: "waiting", message: "授权未生效，请重新扫码" });
          break;
        } else if (code === "expired") {
          writeStatus({ status: "expired", message: "二维码已过期，正在刷新" });
          log("二维码已过期，换新");
          break;
        }
      }
      // 本轮二维码到期未扫：不再写 failed（那会让用户以为要重来），
      // 直接进入下一轮生成新码，状态页继续显示 waiting。
      log(`第 ${round} 轮二维码超时未扫，自动换新`);
    }
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * 上游维护期（grow-dataset 502 等）的登录态兜底判据：
 * 不走浏览器、不走成长中心接口，直接拿 storageState 的 cookie 查华为云主 SSO。
 * 返回 { ok: true|false|null, cookie }：true=确认在线，false=确认未登录，null=查不清（维持「网络抖动」处理）。
 * 起因（2026-12-20）：成长中心停服公告当天 grow-dataset 全量 502，保活每轮都按「网络抖动」不下结论，
 * 重启后 ok=false 的初始值被面板如实显示成「等待扫码」，看起来像登录态没保住，实际主 SSO 一直在线。
 */
async function probeSsoLogin(accId) {
  const out = { ok: null, cookie: "" };
  try {
    const file = resolveAuthFile(accId);
    if (!existsSync(file)) return out;
    const st = JSON.parse(readFileSync(file, "utf8"));
    const cookie = (st.cookies || [])
      .filter((c) => /huaweicloud\.com$/i.test(String(c.domain || "")))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    out.cookie = cookie;
    if (!cookie) return out;
    const r = await fetch("https://auth.huaweicloud.com/authui/isLogin", {
      headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return out;
    const j = await r.json().catch(() => null);
    if (!j) return out;
    if (j.result === "islogin") out.ok = true;
    else if (typeof j.result === "string" && /not\s*login/i.test(j.result)) out.ok = false;
    return out;
  } catch {
    return out;
  }
}

/** 成长中心接口维护期间正常保活走不通，用同一份 cookie 踩控制台首页补 IAM 活跃心跳 */
async function touchConsoleHeartbeat(cookie) {
  if (!cookie) return;
  try {
    await fetch("https://console.huaweicloud.com/", {
      headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" },
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    });
  } catch {}
}

async function main() {
  log("登录守护启动");

  // --force-scan：用户主动要求重新登录，跳过"先查是否有效"直接出码
  if (forceScan) {
    log("⏩ --force-scan：直接拉起扫码（忽略当前登录态）");
    writeStatus({ status: "need-scan", ok: false, message: "已按请求拉起扫码，请扫码登录" });
    const okScan = await runQrLogin();
    log(okScan ? "✅ 扫码登录成功" : "⚠️ 扫码未完成");
    return;
  }

  writeStatus({ status: "checking", message: "正在检查登录态…" });

  let { ok, reason } = await checkSession();
  if (ok) {
    log("✅ 登录态有效");
    writeStatus({
      status: "valid",
      ok: true,
      message: "登录态有效",
      checkedAt: Date.now(),
    });
    // 守护重启且登录态有效：进入循环后由 5 小时巡检决定是否补跑，这里不额外触发
  } else if (ok === null || ok === undefined) {
    // 网络抖动：不下失效结论，进入常驻循环按当前「未知」状态处理。
    // 下一轮保活（或复检）会重新判定；期间不拉扫码，避免误伤有效登录。
    log(`⚠️ 启动自检遇网络抖动（${reason}），暂不下结论`);
    writeStatus({ status: "checking", ok: false, message: "网络抖动，稍后自动复检" });
    ok = false;
    if (once) return;
  } else {
    log(`❌ 登录态失效（${reason}），拉起扫码…`);
    log(`   状态页: ${SCAN_PORTAL}`);
    writeStatus({ status: "need-scan", ok: false, message: `登录已失效（${reason}），请扫码` });
    ok = await runQrLogin();
  }

  if (once) return;

  // 常驻保活。
  // 刚扫码成功后**不能**干等一整个保活间隔——那段时间里任何一次会话劣化都会
  // 被拖到间隔结束才发现，用户看到的就是「刚扫完没多久又失效、又要扫」。
  // 因此扫码后先做一次快速复检，确认票据真的稳住了，再进入长期间隔。
  let netFlapCount = 0;
  let busyCount = 0;
  let httpOnlyRounds = 0;
  log(`⏱ 当前保活间隔：${Math.round(getKeepaliveMs() / 60000)} 分钟（每 ${BROWSER_HEARTBEAT_EVERY} 轮顺带一次浏览器控制台心跳）`);
  for (;;) {
    if (ok) {
      await sleepKeepalive(getKeepaliveMs);
    } else {
      await new Promise((r) => setTimeout(r, POST_LOGIN_RECHECK_MS));
    }

    const forceBrowserHeartbeat = ok && httpOnlyRounds >= BROWSER_HEARTBEAT_EVERY - 1;
    log(ok ? `定期保活检查（间隔 ${Math.round(getKeepaliveMs() / 60000)} 分钟）…` : "扫码后快速复检…");
    let r;
    try {
      r = await checkSession({ forceBrowserHeartbeat });
    } catch (e) {
      // 兜底：单轮保活的任何未预期异常都不许终止守护，按网络抖动处理等下轮
      const msg = String(e?.message || e).split("\n")[0].slice(0, 160);
      log(`⚠️ 本轮保活抛异常（${msg}），不下结论，等下一轮`);
      r = { ok: null, reason: "unexpected-error" };
    }
    if (r.ok === false) {
      ok = false;
      busyCount = 0;
      log(`❌ 保活时发现失效（${r.reason}），拉起扫码`);
      log(`   状态页: ${SCAN_PORTAL}`);
      writeStatus({ status: "need-scan", ok: false, message: `登录已失效（${r.reason}），请扫码` });
      ok = await runQrLogin();
    } else if (r.ok === null && r.reason === "busy") {
      // 「拿不到浏览器锁」与「网络抖动」是**两回事**，必须分开统计与提示。
      // 2026-11-12 踩坑：这里原本把 busy 也归到"网络抖动"分支，
      // 于是主号锁被占死 14 小时，日志一直打印"本机网络异常，请检查 tun 接口"
      // ——把排查方向带到了网络上，真凶（锁泄漏）完全被掩盖。
      busyCount++;
      netFlapCount = 0;
      log(`⚠️ 未取得浏览器互斥锁（另有进程持锁），本轮跳过（连续 ${busyCount} 次）`);
      writeStatus({
        status: ok ? "valid" : "need-scan",
        ok,
        message: ok ? "登录态有效（未取得浏览器锁，未复检）" : "等待扫码（未取得浏览器锁）",
        checkedAt: Date.now(),
      });
      if (busyCount === 6) {
        // 连续多轮拿不到锁 = 极可能有进程持锁不放（锁泄漏）。
        // 这时候要主动查一次持锁者是否真的还活着，并给出可操作的提示。
        const holder = describeLockHolder(ACCOUNT_ID);
        log(`⚠️ 连续 6 轮未取得浏览器锁，持锁者：${holder}`);
        writeStatus({
          status: ok ? "valid" : "need-scan",
          ok,
          message: `连续多轮未取得浏览器锁，持锁者：${holder}。若非本机正在扫码，可执行 node scripts/browser-lock.mjs release ${ACCOUNT_ID} 清理`,
          checkedAt: Date.now(),
        });
        busyCount = 0;
      }
    } else if (r.ok === null) {
      // 网络抖动：会话未知，绝不能当失效处理（2026-11-04 根因修复）。
      // 保持当前 ok 状态不变，等下一轮保活再查；连续多次网络失败才降级报警。
      netFlapCount = (netFlapCount || 0) + 1;
      busyCount = 0;
      log(`⚠️ 保活因网络抖动未完成（${r.reason}），不下结论，等下一轮（连续${netFlapCount}次）`);
      // 兜底（2026-12-20）：成长中心接口整体 502/维护时每轮都会到这里，面板会一直
      // 显示「等待扫码（网络抖动）」吓人。用主 SSO 直查校准：确认在线就如实显示有效，
      // 确认掉线才拉扫码；SSO 也查不清才维持原「网络抖动」文案。
      const sso = await probeSsoLogin(ACCOUNT_ID);
      if (sso.ok === true) {
        ok = true;
        await touchConsoleHeartbeat(sso.cookie);
        writeStatus({
          status: "valid",
          ok: true,
          message: "登录态有效（成长中心接口维护中，主 SSO 确认在线）",
          checkedAt: Date.now(),
        });
        log("✅ 成长中心接口暂不可用，主 SSO 直查确认登录态有效（已补控制台心跳）");
      } else if (sso.ok === false) {
        ok = false;
        log("❌ 主 SSO 直查确认未登录，拉起扫码");
        writeStatus({ status: "need-scan", ok: false, message: "登录已失效（主 SSO 确认），请扫码" });
        ok = await runQrLogin();
      } else {
        writeStatus({
          status: ok ? "valid" : "need-scan",
          ok,
          message: ok ? "登录态有效（网络抖动，未复检）" : "等待扫码（网络抖动）",
          checkedAt: Date.now(),
        });
      }
      if (netFlapCount >= 6) {
        log("⚠️ 连续 6 轮网络抖动，本机网络异常，请检查 tun 接口/出口");
        netFlapCount = 0;
      }
    } else {
      netFlapCount = 0;
      busyCount = 0;
      ok = true;
      if (r.via === "browser") httpOnlyRounds = 0;
      else httpOnlyRounds++;
      const viaLabel = r.via === "http" ? "纯HTTP续期" : "浏览器Profile续期";
      log(`✅ 保活成功（${viaLabel}）`);
      writeStatus({ status: "valid", ok: true, message: `登录态有效（${viaLabel}）`, checkedAt: Date.now() });
      // 常规保活本身只维护登录态；但每轮顺带检查「今天是否还没跑过每日任务」，
      // 漏跑（cron 未触发 / 机器重启错过时间窗）时补一次，已跑过则完全不动。
      catchUpMissedDaily();
    }
  }
}

/** 描述当前持锁者（pid 是否还活着），用于诊断锁泄漏 */
function describeLockHolder(acc) {
  try {
    const f = `/tmp/.huaweicloud-browser-${acc}.lock`;
    if (!existsSync(f)) return "无锁文件";
    const j = JSON.parse(readFileSync(f, "utf8"));
    let alive = false;
    try {
      process.kill(j.pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    const mins = j.at ? Math.round((Date.now() - j.at) / 60000) : null;
    return `pid=${j.pid} note=${j.note || "-"} 存活=${alive ? "是" : "否"} 持有${mins != null ? mins + "分钟" : ""}`;
  } catch (e) {
    return "读取失败: " + String(e).slice(0, 60);
  }
}

// 进程级兜底：宁可让守护「带病运行」并在状态里暴露错误，
// 也不要 exit 让 systemd 反复重启（重启会把巡检节流、保活节奏全部打乱）。
process.on("uncaughtException", (e) => {
  const msg = String(e?.stack || e).slice(0, 400);
  console.error("[uncaughtException]", msg);
  try {
    writeStatus({ status: "error", ok: false, message: `未捕获异常：${String(e?.message || e).slice(0, 160)}` });
  } catch {}
});

process.on("unhandledRejection", (e) => {
  const msg = String(e?.stack || e).slice(0, 400);
  console.error("[unhandledRejection]", msg);
  try {
    writeStatus({ status: "error", ok: false, message: `未处理 Promise 拒绝：${String(e?.message || e).slice(0, 160)}` });
  } catch {}
});

main().catch((e) => {
  console.error(e);
  writeStatus({ status: "error", ok: false, message: String(e).slice(0, 200) });
  process.exit(1);
});
