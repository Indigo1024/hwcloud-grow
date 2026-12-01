import { GrowApi, GROW_PATHS } from './grow-api.mjs';

// 查询登录身份，不执行签到或参与账号认定。
export async function probeGrowSession(page) {
  const api = new GrowApi(page.context(), { page });
  const result = await api.request('GET', GROW_PATHS.bonusBeans);
  if (result.ok && (result.json?.data?.iam_id || result.json?.data?.domain_id)) {
    return { ok: true, iamId: result.json?.data?.iam_id || result.json?.data?.domain_id };
  }
  if (result.status === 401) return { ok: false, reason: 'logged-out' };
  return { ok: null, reason: result.error || 'invalid-user-info' };
}
