#!/usr/bin/env node
/**
 * AI 云原生开发实践中心 —— 每日任务「体验AI云原生实践案例」+30
 *
 * 站点：https://aidevbp.developer.huaweicloud.com
 *
 * 官方判据（来自 /api/v1/growth/gitcode/tasks 的 description）：
 *   「找到任意一个实操类型实践案例（存在【开始实践】按钮）浏览超过 30 秒
 *     并点击【开始实践】按钮进行案例实操，每日最多领取一次积分（自动发放）」
 *
 * 实测确认的实现路径（2026-12-07）：
 *   1. GET  /api/v1/practices?page_size=100 取案例全集；
 *      字段 start_button_enabled === true 即页面上有【开始实践】按钮（共 60 个可用）
 *   2. 打开 /practices/<id>，浏览 35 秒（滚动 7 次 × 5 秒，满足「超过 30 秒」）
 *   3. 点击【开始实践】→ 触发 POST /api/v1/practices/<id>/start（这是计分动作）
 *   4. 到账以成长中心积分流水「体验AI云原生实践案例 +30」为准
 *
 * 注意：
 *   - 按钮在视口外时 mouse.click 打不中（实测 y=-1100），必须先 scrollIntoView({block:'center'})
 *   - 首次访问时页面文案里可能出现登录账号名，属正常登录态展示
 *   - 任务本身幂等：已在成长中心 isFinish 时直接跳过，不重复跑
 */
import { chromium } from "playwright";
import { GrowApi } from "./grow-api.mjs";
import { resolveAuthFile, gotoWithRetry } from "./auth-utils.mjs";

const SITE = "https://aidevbp.developer.huaweicloud.com";
const ACCOUNT_ID = process.env.HWCLOUD_ACCOUNT || "main";
const TASKS_URL = `${SITE}/#tasks`;

const log = (m) => console.log(`[${new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-features=NetworkServiceInProcess,NetworkChangeNotifier"],
  });
  const ctx = await browser.newContext({ storageState: resolveAuthFile(ACCOUNT_ID) });
  const api = new GrowApi(ctx);
  try {
    // 1) 成长中心侧确认是否已完成（唯一可靠判据，避免重复跑）
    let state = null;
    for (let i = 0; i < 3; i++) {
      state = await api.myMissions().catch(() => null);
      if (state && !state.error) break;
      await sleep(5000);
    }
    if (!state || state.error) {
      log(`❌ 查询成长中心任务失败：${state?.error || "unknown"}`);
      return 2;
    }
    const task = state.missions.find((m) => m.type === "ai_native_daily_case");
    if (!task) {
      log("⚠️ 成长中心里没有「体验AI云原生实践案例」任务，可能已下架");
      return 0;
    }
    if (!task.enabled) {
      log("⚠️ 该任务当前不可用（enabled=false）");
      return 0;
    }
    if (task.isFinish) {
      log("✅ 本周期已完成，跳过");
      return 0;
    }

    // 2) 打开站点，取案例全集
    const page = await ctx.newPage();
    await gotoWithRetry(page, TASKS_URL);
    await sleep(5000);

    const list = await page.evaluate(async () => {
      const res = await fetch("/api/v1/practices?page_size=100", {
        credentials: "include",
        headers: { accept: "application/json" },
      });
      return res.ok ? await res.json() : null;
    }).catch(() => null);

    const items = list?.data?.items || [];
    if (!items.length) {
      log("❌ 没能取到案例列表（接口无数据或未登录）");
      return 2;
    }
    const usable = items.filter((x) => x.start_button_enabled === true);
    log(`案例 ${items.length} 个，其中带【开始实践】的 ${usable.length} 个`);
    if (!usable.length) {
      log("⚠️ 没有可实操案例（start_button_enabled 全为 false）");
      return 0;
    }

    // 3) 逐个尝试：打开案例 → 浏览 35 秒 → 点【开始实践】
    let done = false;
    for (const item of usable.slice(0, 3)) {
      const url = `${SITE}/practices/${item.id}`;
      log(`尝试案例：${item.title.slice(0, 34)}（${item.id}）`);
      await gotoWithRetry(page, url).catch(() => {});
      await sleep(5000);

      // 浏览时长 35 秒：滚动 7 次 × 5 秒，避免被判成挂机
      log("  浏览 35 秒满足时长要求…");
      for (let i = 0; i < 7; i++) {
        await page.mouse.wheel(0, 400).catch(() => {});
        await sleep(5000);
      }

      // 按钮可能在视口外，必须先滚到中间再点
      const pos = await page.evaluate(() => {
        const el = [...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "开始实践");
        if (!el) return null;
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        if (r.width < 5 || r.height < 5) return null;
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }).catch(() => null);

      if (!pos) {
        log("  ❌ 页面上找不到【开始实践】按钮，换下一个案例");
        continue;
      }
      await page.mouse.click(pos.x, pos.y);
      log(`  已点击【开始实践】(${pos.x},${pos.y})`);
      await sleep(12000);

      // 4) 回成长中心看是否到账
      for (let i = 0; i < 4; i++) {
        if (i > 0) await sleep(8000);
        const st = await api.myMissions().catch(() => null);
        if (st && !st.error && st.missions.find((m) => m.type === "ai_native_daily_case")?.isFinish) {
          done = true;
          break;
        }
        const flows = (await api.bonusFlow(20).catch(() => [])) || [];
        const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
        if (flows.some((f) => {
          const d = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(f.time));
          return d === today && /云原生/.test(String(f.source || "")) && Number(f.points) === 30;
        })) {
          done = true;
          break;
        }
      }
      if (done) {
        log("✅ 已确认到账：体验AI云原生实践案例 +30");
        return 0;
      }
      log("  ⚠️ 本案例点击后未确认到账，换下一个");
    }

    log("❌ 尝试 3 个案例后仍未确认到账");
    return 2;
  } finally {
    await api.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main().then((rc) => process.exit(rc ?? 0)).catch((e) => {
  console.error("异常:", e?.message || e);
  process.exit(2);
});
