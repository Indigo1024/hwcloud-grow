import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dataDir } from "./auth-utils.mjs";

// 每个账号绑定一个华为云 iam_id，避免「用 A 号的手机扫了 B 号的码」把登录态串号。
// 2026-11-30 实际发生过：账号2 的二维码被主号扫了，登录态变成主号，之后保活一直「成功」，
// 每日/周任务全记到了主号头上，面板上两个号显示一模一样。
// 规则：
//   1. 账号已有绑定且与当前 iam_id 不同 → 拒绝（mismatch）
//   2. 当前 iam_id 已绑定在别的账号上   → 拒绝（conflict）
//   3. 否则首次登录自动绑定
const file = () => `${dataDir()}/account-identities.json`;

function load() {
  try {
    return existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : {};
  } catch {
    return {};
  }
}

export function checkIdentity(accountId, iamId, { pin = true } = {}) {
  // 没拿到 iam_id 不能当通过：否则「接口异常」会放行任意号覆盖登录态
  if (!iamId) return { ok: false, reason: "no-iam-id", detail: "读不到当前登录的华为云账号 ID，无法确认身份，已拒绝覆盖" };
  const map = load();
  // 环境变量里写死的期望值优先（换机/清数据后仍然生效）
  const envKey = `HWCLOUD_EXPECTED_IAM_${String(accountId).toUpperCase()}`;
  if (process.env[envKey] && !map[accountId]) map[accountId] = process.env[envKey];
  const owner = Object.keys(map).find((k) => map[k] === iamId && k !== accountId);
  if (owner) return { ok: false, reason: "conflict", detail: `该华为云账号已绑定为「${owner}」，当前登录的不是「${accountId}」对应的账号` };
  if (map[accountId] && map[accountId] !== iamId) {
    return { ok: false, reason: "mismatch", detail: `「${accountId}」应为 ${map[accountId].slice(0, 8)}…，实际登录的是 ${iamId.slice(0, 8)}…` };
  }
  if (!map[accountId] && pin) {
    map[accountId] = iamId;
    const tmp = `${file()}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(map, null, 2), "utf8");
    renameSync(tmp, file());
  }
  return { ok: true, reason: map[accountId] ? "match" : "pinned" };
}
