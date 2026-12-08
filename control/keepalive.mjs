/**
 * 登录守护保活间隔配置：读写 state/keepalive.json。
 *
 * 默认 20 分钟（卡在华为云 IAM 默认 60 分钟空闲超时之前），
 * 允许范围 10 ~ 180 分钟，面板与 CLI 修改后由 login-daemon.mjs 动态热读取，无需重启。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "./paths.mjs";

export const DEFAULT_KEEPALIVE_MINUTES = 20;
export const MIN_KEEPALIVE_MINUTES = 10;
export const MAX_KEEPALIVE_MINUTES = 180;
export const PRESET_KEEPALIVE_MINUTES = [15, 20, 30, 60];

const FILE = join(STATE_DIR, "keepalive.json");
mkdirSync(STATE_DIR, { recursive: true });

export function readKeepalive() {
  if (!existsSync(FILE)) {
    return {
      intervalMinutes: DEFAULT_KEEPALIVE_MINUTES,
      min: MIN_KEEPALIVE_MINUTES,
      max: MAX_KEEPALIVE_MINUTES,
      presets: PRESET_KEEPALIVE_MINUTES,
      source: "default",
    };
  }
  try {
    const j = JSON.parse(readFileSync(FILE, "utf8"));
    const n = Number(j?.intervalMinutes);
    if (Number.isFinite(n) && n >= MIN_KEEPALIVE_MINUTES && n <= MAX_KEEPALIVE_MINUTES) {
      return {
        intervalMinutes: Math.round(n),
        min: MIN_KEEPALIVE_MINUTES,
        max: MAX_KEEPALIVE_MINUTES,
        presets: PRESET_KEEPALIVE_MINUTES,
        source: "file",
        updatedAt: j.updatedAt || null,
      };
    }
  } catch {}
  return {
    intervalMinutes: DEFAULT_KEEPALIVE_MINUTES,
    min: MIN_KEEPALIVE_MINUTES,
    max: MAX_KEEPALIVE_MINUTES,
    presets: PRESET_KEEPALIVE_MINUTES,
    source: "default",
  };
}

export function setKeepalive(minutes) {
  const n = Math.round(Number(minutes));
  if (!Number.isFinite(n) || n < MIN_KEEPALIVE_MINUTES || n > MAX_KEEPALIVE_MINUTES) {
    return {
      ok: false,
      error: `保活间隔须在 ${MIN_KEEPALIVE_MINUTES} 到 ${MAX_KEEPALIVE_MINUTES} 分钟之间`,
    };
  }
  mkdirSync(STATE_DIR, { recursive: true });
  const payload = {
    intervalMinutes: n,
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  renameSync(tmp, FILE);
  return { ok: true, keepalive: readKeepalive() };
}
