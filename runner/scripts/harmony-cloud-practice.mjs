#!/usr/bin/env node
/**
 * 鸿蒙开发实践中心 —— 每周任务「每周实践一次鸿蒙案例（云端编译实践）」+100
 *
 * 官方任务标识：hm_weekly_case_experience
 *
 * 实现路径（免费体验版，不消耗核时）：
 *   1. 先查成长中心任务状态，已完成则直接跳过（幂等）
 *   2. 打开鸿蒙实践中心版本选择页 /cloud/version-select，选择「体验版」→「立即进入」
 *      自动跳转 devstation.developer.huaweicloud.com/aidevspace
 *   3. 按安全规则处理弹窗：仅当 dialog 容器明确包含「临时凭据自动配置」且未显式禁用
 *      HWCLOUD_DEVSPACE_AUTO_AGREE_TEMP_CRED=0 时点击同意；若出现版本升级弹窗则关掉
 *   4. 等待工作区 iframe 就绪（最长 5 分钟，遇登录跳转或模板报错立刻早停）
 *   5. 在含「新建项目」的 iframe 中点击「创建 / 立即创建」，并视情况点击「进入开发环境」
 *   6. 轮询成长中心确认 hm_weekly_case_experience.isFinish 或本周 +100 流水入账
 */
import { chromium } from "playwright";
import { GrowApi } from "./grow-api.mjs";
import { resolveAuthFile, saveAuthState, gotoWithRetry } from "./auth-utils.mjs";
import { resolveAccountId } from "./accounts.mjs";
import { GROW_URL } from "./auth-path.mjs";

const ACCOUNT_ID = resolveAccountId(process.env.HWCLOUD_ACCOUNT);
const TASK_TAG = "hm_weekly_case_experience";
const HARMONY_VERSION_SELECT_URL =
  "https://harmonybp.developer.huaweicloud.com/cloud/version-select?repo_name=HarmonyOS-APPTMPL-Takeaway&repo_url=https%3A%2F%2Fgitcode.com%2Fharmony-practice-center%2FHarmonyOS-APPTMPL-Takeaway";
const DEVSPACE_EXPERIENCE_FALLBACK =
  "https://devstation.developer.huaweicloud.com/aidevspace?dc=fI-_SjNBFEdfZbn1Lkzy5d83rVUeQCwkxZ3ZG3dk584wM7ugy4JgpZVoZWNto1ZiCiEv40p8C0kewPIHPzjndMBoCSR83zwMn1fZz2a7u38cXp92H-9fm5dhe52dkDpeQg66iclZc4nJOI4gO0BTUhs9atovXSEz1SChpJZq5ylADqWzaHhZgoTpQqsRrcf_9HQy0Qv1fz4bkZqLsZ4IMZ9NIYcaG9YVyNMOvAsJ5GghhOhXOTBReeR4bYIFucY6Ug4xkY-Hc43qQB7u3obb5z8rnLXIe51zpwritrDIeEYha3xWYbCOLwofUCejqdDEiQL0q77vfwMAAP__&dc_sign=7e4ad04ecf1b8e334b2ecd0b45046913a9b8b48ceac5690b0d19313e98043717";

const AUTO_AGREE_TEMP_CRED = process.env.HWCLOUD_DEVSPACE_AUTO_AGREE_TEMP_CRED !== "0";
const ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--disable-features=NetworkServiceInProcess,NetworkChangeNotifier",
  "--disable-background-networking",
  "--no-first-run",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) =>
  console.log(
    `[${new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}]`,
    ...a,
  );

function isHuaweiLoginUrl(url) {
  return /auth\.huaweicloud\.com|id[0-9]*\.cloud\.huawei\.com/i.test(String(url || ""));
}

/** 仅当包含「同意」按钮的 dialog 容器明确属于「临时凭据自动配置」时自动点击 */
async function handleTempCredDialog(page) {
  const info = await page.evaluate(() => {
    const labels = new Set(["同意", "同意并继续"]);
    for (const b of document.querySelectorAll('button, .el-button, [role="button"]')) {
      const txt = (b.innerText || "").trim();
      if (!labels.has(txt)) continue;
      const r = b.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      let box = b;
      let dialogText = "";
      for (let i = 0; i < 6 && box; i++) {
        const cls = String(box.className || "");
        if (/dialog|modal|popup|drawer/i.test(cls) || box.getAttribute?.("role") === "dialog") {
          const t = (box.innerText || "").trim();
          if (t.length > dialogText.length) dialogText = t;
        }
        box = box.parentElement;
      }
      if (!dialogText) dialogText = (b.parentElement?.parentElement?.innerText || "").trim();
      return {
        found: true,
        label: txt,
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        dialogText: dialogText.slice(0, 400),
      };
    }
    return { found: false };
  }).catch(() => ({ found: false }));

  if (!info.found) return { status: "none" };
  const isTempCred = /临时凭据自动配置|临时访问凭据/.test(info.dialogText);
  const isDangerous = /核时|计费|付费|实名认证|扣费|购买/.test(info.dialogText);
  if (isTempCred && !isDangerous && AUTO_AGREE_TEMP_CRED) {
    await page.mouse.move(info.x, info.y);
    await sleep(150);
    await page.mouse.down();
    await sleep(100);
    await page.mouse.up();
    log(`✅ 已自动同意「临时凭据自动配置」弹窗（按钮: ${info.label}）`);
    return { status: "agreed" };
  }
  if (isTempCred && !AUTO_AGREE_TEMP_CRED) {
    log("⚠️ 检测到「临时凭据自动配置」，但 HWCLOUD_DEVSPACE_AUTO_AGREE_TEMP_CRED=0，跳过自动同意");
    return { status: "blocked" };
  }
  log(`⚠️ 检测到非白名单授权弹窗，拒绝自动点击：${info.dialogText.replace(/\s+/g, " ").slice(0, 120)}`);
  return { status: "blocked" };
}

/** 关闭版本升级等遮挡弹窗（避开「新建项目」弹窗） */
async function tryDismissUpgradeModal(page) {
  const bodyText = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
  if (/新建项目/.test(bodyText)) return false;
  for (const label of ["取消", "稍后", "以后再说", "关闭"]) {
    for (const sel of [
      `[class*="dialog"] button:has-text("${label}")`,
      `[class*="modal"] button:has-text("${label}")`,
    ]) {
      const loc = page.locator(sel).first();
      if ((await loc.count().catch(() => 0)) === 0) continue;
      if (!(await loc.isVisible().catch(() => false))) continue;
      const ok = await loc.click({ timeout: 4000 }).then(() => true).catch(() => false);
      if (ok) {
        log(`已关闭遮挡弹窗（按钮: ${label}）`);
        return true;
      }
    }
  }
  return false;
}

async function checkTaskFinished(api) {
  const st = await api.myMissions().catch(() => null);
  if (!st || st.error) return { ok: null, error: st?.error || "query-failed" };
  const m = (st.missions || []).find((x) => x.type === TASK_TAG);
  if (!m) return { ok: false, missing: true };
  return { ok: m.isFinish === true, enabled: m.enabled !== false };
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ARGS });
  const ctx = await browser.newContext({
    storageState: resolveAuthFile(ACCOUNT_ID),
    locale: "zh-CN",
    viewport: { width: 1440, height: 900 },
  });
  const api = new GrowApi(ctx);
  try {
    // 1. 幂等前置校验
    let pre = null;
    for (let i = 0; i < 3; i++) {
      pre = await checkTaskFinished(api);
      if (pre.ok !== null) break;
      await sleep(5000);
    }
    if (pre?.ok === null) {
      log(`❌ 查询成长中心任务状态失败：${pre.error}`);
      return 2;
    }
    if (pre.missing) {
      log("⚠️ 成长中心未找到 hm_weekly_case_experience 任务，跳过");
      return 0;
    }
    if (pre.enabled === false) {
      log("⚠️ 该任务当前不可用（enabled=false），跳过");
      return 0;
    }
    if (pre.ok === true) {
      log("✅ 本周鸿蒙云端编译实践已完成，跳过");
      return 0;
    }

    // 2. 打开鸿蒙实践中心版本选择页，选择免费「体验版」→「立即进入」
    const page = await ctx.newPage();
    let enteredDevSpace = false;
    log("打开鸿蒙实践中心版本选择页（免费体验版）…");
    try {
      await gotoWithRetry(page, HARMONY_VERSION_SELECT_URL, { attempts: 3, timeout: 60_000 });
      await sleep(3000);
      if (isHuaweiLoginUrl(page.url())) {
        log("❌ 跳转到了登录页，请先扫码登录");
        return 3;
      }
      const expCard = page.locator('.ver-card:has-text("体验版")').first();
      if ((await expCard.count().catch(() => 0)) > 0) {
        await expCard.click({ timeout: 6000 }).catch(() => {});
        await sleep(600);
        const enterBtn = page.locator('button:has-text("立即进入")').first();
        if ((await enterBtn.count().catch(() => 0)) > 0) {
          await enterBtn.click({ timeout: 6000 }).catch(() => {});
          for (let i = 0; i < 15; i++) {
            await sleep(1000);
            if (page.url().includes("devstation.developer.huaweicloud.com")) {
              enteredDevSpace = true;
              break;
            }
          }
        }
      }
    } catch (e) {
      log(`⚠️ 版本选择页操作异常：${String(e?.message || e).slice(0, 90)}`);
    }

    if (!enteredDevSpace) {
      log("未通过版本选择页自动跳转，使用免费体验版直达链接兜底…");
      await gotoWithRetry(page, DEVSPACE_EXPERIENCE_FALLBACK, { attempts: 3, timeout: 90_000 });
    }
    await sleep(8000);
    if (isHuaweiLoginUrl(page.url())) {
      log("❌ DevSpace 跳转到登录页，登录态失效");
      return 3;
    }
    log(`已进入 DevSpace：${page.url().slice(0, 100)}`);

    // 3. 轮询等待工作区 iframe 就绪（最长 5 分钟）
    let agreed = false;
    let dismissedUpgrade = false;
    let ready = false;
    let growCredited = false;
    const deadline = Date.now() + 5 * 60 * 1000;

    while (Date.now() < deadline) {
      if (isHuaweiLoginUrl(page.url())) {
        log("❌ 等待期间跳转到登录页，终止执行");
        return 3;
      }
      if (!agreed) {
        const dlg = await handleTempCredDialog(page);
        if (dlg.status === "agreed") {
          agreed = true;
          await sleep(2500);
        } else if (dlg.status === "blocked") {
          return 2;
        }
      }
      if (!dismissedUpgrade) {
        dismissedUpgrade = await tryDismissUpgradeModal(page);
        if (dismissedUpgrade) await sleep(1500);
      }

      let allTxt = "";
      let workspaceReady = false;
      for (const fr of page.frames()) {
        const t = await fr.evaluate(() => (document.body?.innerText || "").trim()).catch(() => "");
        if (!t) continue;
        allTxt += "\n" + t;
        if (/新建项目|项目管理|进入开发环境|CodeArts CLI/.test(t)) {
          workspaceReady = true;
        }
      }

      if (/未找到AI开发者空间模板|模板不存在|连接错误/.test(allTxt)) {
        log(`❌ DevSpace 模板异常，提前结束：${allTxt.replace(/\s+/g, " ").slice(0, 120)}`);
        return 2;
      }
      if ((await checkTaskFinished(api)).ok === true) {
        ready = true;
        growCredited = true;
        log("✅ 成长中心已确认任务完成 (+100)");
        break;
      }
      if (workspaceReady) {
        ready = true;
        log("✅ DevSpace 工作区已就绪");
        break;
      }
      await sleep(4000);
    }

    if (!ready) {
      log("❌ 5 分钟内 DevSpace 环境未就绪，稍后可重试");
      return 2;
    }

    // 4. 在工作区 iframe 中点击「新建项目 → 创建」，触发平台侧上报 +100
    let createdProject = false;
    let enteredIde = false;
    if (!growCredited) {
      for (const fr of page.frames()) {
        const t = await fr.evaluate(() => (document.body?.innerText || "").trim()).catch(() => "");
        if (!t.includes("新建项目")) continue;
        for (const lbl of ["创建", "立即创建", "确定", "提交"]) {
          const btn = fr.locator(`button:has-text("${lbl}")`).last();
          if ((await btn.count().catch(() => 0)) === 0) continue;
          await btn.scrollIntoViewIfNeeded().catch(() => {});
          await sleep(300);
          const clicked = await btn.click({ timeout: 6000 }).then(() => true).catch(() => false);
          if (clicked) {
            createdProject = true;
            log(`✅ 已在工作区点击「${lbl}」创建实践项目`);
            break;
          }
        }
        if (createdProject) break;
      }

      // 5. 轮询 60 秒确认成长中心记账；期间若出现「进入开发环境」顺带点一次
      const verifyEnd = Date.now() + 60_000;
      while (Date.now() < verifyEnd) {
        await sleep(5000);
        if ((await checkTaskFinished(api)).ok === true) {
          growCredited = true;
          break;
        }
        if (!enteredIde) {
          for (const fr of page.frames()) {
            const btn = fr.locator('button:has-text("进入开发环境"), a:has-text("进入开发环境")').first();
            if ((await btn.count().catch(() => 0)) === 0) continue;
            if (!(await btn.isVisible().catch(() => false))) continue;
            const clicked = await btn.click({ timeout: 6000 }).then(() => true).catch(() => false);
            if (clicked) {
              enteredIde = true;
              log("✅ 已点击「进入开发环境」");
              break;
            }
          }
        }
      }

      // 访问成长中心触发一次状态同步再复查
      if (!growCredited) {
        await gotoWithRetry(page, GROW_URL, { attempts: 2, timeout: 45_000 }).catch(() => {});
        await sleep(5000);
        if ((await checkTaskFinished(api)).ok === true) growCredited = true;
      }
    }

    if (growCredited) {
      log("✅ 已确认到账：每周实践一次鸿蒙案例 +100");
      return 0;
    }
    if (createdProject || enteredIde) {
      log("⚠️ 已在体验版 DevSpace 创建项目/进入环境，暂未看到官方立刻翻绿，交由外层终审复核");
      return 0;
    }
    log("❌ 工作区已就绪但未触发创建项目，也未看到官方确认完成");
    return 2;
  } finally {
    const identity = await api.request("GET", "/user/info").catch(() => null);
    if (identity?.ok && (identity.json?.data?.iam_id || identity.json?.data?.domain_id)) {
      await saveAuthState(ctx, resolveAuthFile(ACCOUNT_ID)).catch(() => {});
    }
    await api.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main()
  .then((rc) => process.exit(rc ?? 0))
  .catch((e) => {
    console.error("异常:", e?.message || e);
    process.exit(2);
  });
