import { chromium } from "playwright";
import { existsSync, lstatSync, mkdirSync, readlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

// Xvfb 虚拟显示没有可用 GPU，Chrome 默认尝试走 GPU 渲染会严重退化：
// 实测同一页面 headless 1.3s，有头却要 27s（自带 chromium 甚至启动耗时 211s 才超时），
// 表现为扫码登录在 180s 内跑不完、报 "browserType.launch: Timeout"。
// 加 --disable-gpu 后回落到软件渲染，有头模式恢复到 2s 内启动、1.8s 加载。
const GPU_OFF_ARGS = ["--disable-gpu", "--disable-software-rasterizer", "--disable-dev-shm-usage"];
const HEADLESS_SAFE_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run"];

/** @param {{ headless?: boolean }} opts */
export async function launchBrowser({ headless = false } = {}) {
  const launchOpts = {
    headless,
    args: headless ? [] : ["--start-maximized", ...GPU_OFF_ARGS],
  };
  try {
    return await chromium.launch({ ...launchOpts, channel: "chrome" });
  } catch {
    return await chromium.launch(launchOpts);
  }
}

/**
 * 启动持久化 Chrome Profile 上下文（保留 IndexedDB、缓存、设备指纹与信任状态）。
 * @param {string} profileDir 持久化目录路径
 * @param {{ headless?: boolean, locale?: string }} [opts]
 */
function cleanStaleProfileLock(profileDir) {
  const lockPath = join(profileDir, "SingletonLock");
  if (!existsSync(lockPath)) return;
  try {
    const st = lstatSync(lockPath);
    if (!st.isSymbolicLink()) return;
    const target = readlinkSync(lockPath); // 形如 "hostname-12345"
    const m = String(target).match(/-(\d+)$/);
    if (!m) return;
    const pid = Number(m[1]);
    if (!pid) return;
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (!alive) {
      for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
        try { unlinkSync(join(profileDir, f)); } catch {}
      }
    }
  } catch {
    /* 清理失败不影响后续启动 */
  }
}

export async function launchPersistentBrowser(profileDir, { headless = false, locale = "zh-CN" } = {}) {
  mkdirSync(profileDir, { recursive: true });
  cleanStaleProfileLock(profileDir);
  const launchOpts = {
    headless,
    locale,
    args: headless ? HEADLESS_SAFE_ARGS : ["--start-maximized", "--no-sandbox", "--no-first-run", ...GPU_OFF_ARGS],
  };
  try {
    return await chromium.launchPersistentContext(profileDir, { ...launchOpts, channel: "chrome" });
  } catch {
    return await chromium.launchPersistentContext(profileDir, launchOpts);
  }
}
