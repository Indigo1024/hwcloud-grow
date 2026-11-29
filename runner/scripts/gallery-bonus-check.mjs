#!/usr/bin/env node
import { chromium } from 'playwright';
import { resolveAuthFile } from './auth-utils.mjs';
import { GrowApi } from './grow-api.mjs';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ storageState: resolveAuthFile() });
  const api = new GrowApi(context);
  const result = await api.myMissions();
  if (result.error) throw new Error(`新版任务查询失败：${result.error}`);
  const task = result.missions.find(m => m.type === 'publish_work_gallery');
  if (!task) throw new Error('新版列表未包含展览馆任务');
  console.log(task.isFinish ? '本月展览馆任务已完成' : '本月展览馆任务尚未完成');
  process.exitCode = task.isFinish ? 0 : 1;
  await api.close();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
} finally { await browser.close(); }
