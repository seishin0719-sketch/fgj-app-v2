/* 人工收款預覽截圖（本機暫存站與暫存資料庫，不連任何線上站；匯款資訊為測試用假資料）。
   用法：SHOT_DIR=/path node scripts/manual-pay-shots.js */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'fgj-manualpay-shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const FAKE_INFO = '【測試用假資料，非真實帳號】\\n銀行：測試銀行\\n戶名：測試戶名\\n帳號：0000-0000-測試';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function startServer(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-mpshots-'));
  const port = 4900 + Math.floor(Math.random() * 300);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.json',
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'TestAdmin12345', AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off', ...extra };
  delete env.GEMINI_API_KEY; delete env.LINE_CHANNEL_ACCESS_TOKEN; delete env.LINE_CHANNEL_SECRET; delete env.PAYMENT_PROVIDER;
  if (!extra.MANUAL_PAY_INFO) delete env.MANUAL_PAY_INFO;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  return { dir, srv, base: 'http://127.0.0.1:' + port };
}
async function waitHealth(base) { for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await sleep(80); } throw new Error('server not up'); }
async function post(page, url, body) {
  return page.evaluate(async (url, body) => {
    const csrf = (await (await fetch('/api/session')).json()).csrfToken;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });
    return { status: r.status, text: (await r.text()).slice(0, 200) };
  }, url, body);
}

async function run(browser, label, extra, withAdmin) {
  const ctx = startServer(extra);
  try {
    await waitHealth(ctx.base);
    const page = await browser.newPage();
    await page.setViewport({ width: 430, height: 1100, deviceScaleFactor: 2 });
    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    const reg = await post(page, '/api/auth/register', { name: '預覽會員', phone: '0900000777', email: 'preview@example.com', identity: '房東', password: 'Preview12345', password2: 'Preview12345', agree: true });
    if (reg.status !== 200) throw new Error('register ' + reg.status);
    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    await sleep(500);
    await page.evaluate(() => { go('sc-me'); openMember(); });
    await sleep(500);
    const phone = await page.$('.phone');
    if (label === 'info') { await page.evaluate(() => { const b = document.getElementById('fgjCheckoutBtn'); if (b) b.scrollIntoView({ block: 'center' }); }); await sleep(300); await phone.screenshot({ path: path.join(OUT, '1-upgrade-modal-manual.png') }); }
    await page.evaluate(() => fgjCheckout());
    await sleep(700);
    await phone.screenshot({ path: path.join(OUT, `2-manual-pay-${label}.png`) });
    const txt = await page.evaluate(() => document.querySelector('.phone').innerText);
    fs.writeFileSync(path.join(OUT, `2-manual-pay-${label}.txt`), txt);
    if (label === 'info') {
      // mock 路徑
      const orderNo = (await page.evaluate(() => (document.getElementById('manualPayOrder').querySelector('b') || {}).textContent));
      const res = [];
      res.push('GET /pay/mock/' + orderNo + ' → ' + (await page.evaluate(async n => (await fetch('/pay/mock/' + n)).status, orderNo)));
      res.push('GET /api/pay/mock/' + orderNo + ' → ' + (await page.evaluate(async n => (await fetch('/api/pay/mock/' + n)).status, orderNo)));
      res.push('POST /api/pay/mock/' + orderNo + '/complete → ' + (await post(page, '/api/pay/mock/' + orderNo + '/complete', { result: 'paid' })).status);
      const me = await page.evaluate(async () => (await (await fetch('/api/me')).json()).user.tier);
      res.push('會員等級（嘗試升等後）：' + me);
      fs.writeFileSync(path.join(OUT, '3-mock-routes-blocked.txt'), res.join('\n') + '\n');
      const p2 = await browser.newPage();
      await p2.setViewport({ width: 700, height: 300 });
      await p2.goto(ctx.base + '/pay/mock/' + orderNo);
      await p2.screenshot({ path: path.join(OUT, '3-mock-page-404.png') });
      await p2.close();
      // 後台
      const ap = await browser.newPage();
      await ap.setViewport({ width: 1200, height: 800 });
      await ap.goto(ctx.base + '/admin/login', { waitUntil: 'networkidle0' });
      const lg = await post(ap, '/api/admin/login', { account: 'admin@test.local', password: 'TestAdmin12345' });
      if (lg.status !== 200) throw new Error('admin login ' + lg.status);
      await ap.goto(ctx.base + '/admin', { waitUntil: 'networkidle0' });
      await sleep(500);
      await ap.screenshot({ path: path.join(OUT, '4-admin-dashboard.png') });
      await ap.evaluate(() => { const b = [...document.querySelectorAll('[data-v],nav a,nav button,button,a')].find(x => /訂單與付款/.test(x.textContent)); if (b) b.click(); });
      await sleep(800);
      await ap.screenshot({ path: path.join(OUT, '5-admin-orders-manual-reconcile.png') });
    }
    await page.close();
  } finally {
    try { ctx.srv.kill('SIGTERM'); } catch {}
    try { fs.rmSync(ctx.dir, { recursive: true, force: true }); } catch {}
  }
}

(async () => {
  const puppeteer = require('/tmp/puppeteer-core-pkg/node_modules/puppeteer-core');
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  try {
    await run(browser, 'info', { MANUAL_PAY_INFO: FAKE_INFO });
    await run(browser, 'empty', {});
    console.log('saved to', OUT);
  } finally { await browser.close().catch(() => {}); }
})().catch(e => { console.error('截圖失敗：', e && e.message); process.exit(1); });
