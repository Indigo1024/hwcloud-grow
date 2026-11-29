import { chromium } from '../runner/node_modules/playwright/index.mjs';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://grow-test/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/scan.html') return route.fulfill({ contentType: 'text/html', body: readFileSync(new URL('../panel/scan.html', import.meta.url), 'utf8') });
    if (url.pathname === '/points-index.json') return route.fulfill({ json: { accountOrder: [], accounts: {} } });
    if (url.pathname === '/api/scan-log') return route.fulfill({ json: { ok: true, lines: ['测试日志'] } });
    return route.fulfill({ json: { status: 'waiting', message: '等待扫码', round: 1 } });
  });
  await page.goto('http://grow-test/scan.html');
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(() => current), 'main');
  await page.goto('http://grow-test/scan.html?acc=acct2');
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(() => current), 'acct2');
  await page.locator('#logbox summary').click();
  await page.waitForTimeout(300);
  assert.match(await page.locator('#logtext').innerText(), /测试日志/);
  assert.deepEqual(errors, []);
  console.log('空账号索引、账号2扫码选择、扫码日志：PASS（隔离页面，无生产请求）');
} finally { await browser.close(); }
