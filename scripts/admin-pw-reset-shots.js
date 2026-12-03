/* 管理員重設會員密碼：預覽截圖（本機暫存站＋暫存資料庫＋測試帳號，不連任何線上站）。
   一次性視窗中的臨時密碼在截圖前以 DOM 遮蔽，密碼不寫入任何檔案。
   用法：SHOT_DIR=/path node scripts/admin-pw-reset-shots.js */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'fgj-pwreset-shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MEMBER_PW = 'Preview12345';

async function post(page, url, body) {
  return page.evaluate(async (url, body) => {
    const csrf = (await (await fetch('/api/session')).json()).csrfToken;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });
    return { status: r.status };
  }, url, body);
}

(async () => {
  const puppeteer = require('/tmp/puppeteer-core-pkg/node_modules/puppeteer-core');
  fs.mkdirSync(OUT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-pwshots-'));
  const port = 5000 + Math.floor(Math.random() * 300);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.json',
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'TestAdmin12345', AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'MANUAL_PAY_INFO']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await sleep(80); }
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  try {
    // 會員註冊（用另一個 context，之後的登入走真實畫面）
    const reg = await (await browser.createBrowserContext()).newPage();
    await reg.goto(base + '/app.html', { waitUntil: 'networkidle0' });
    const rr = await post(reg, '/api/auth/register', { name: '預覽會員', phone: '0900000888', email: 'preview-reset@example.com', identity: '房東', password: MEMBER_PW, password2: MEMBER_PW, agree: true });
    if (rr.status !== 200) throw new Error('register ' + rr.status);
    await reg.close();

    // 忘記密碼頁
    const mctx = await browser.createBrowserContext(); // 會員與管理員用不同 cookie 空間
    const mp = await mctx.newPage();
    await mp.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });
    await mp.goto(base + '/app.html', { waitUntil: 'networkidle0' });
    await mp.evaluate(() => go('sc-login')); await sleep(200);
    await mp.evaluate(() => { [...document.querySelectorAll('#sc-login .lg-links span')].find(x => /忘記密碼/.test(x.textContent)).click(); });
    await sleep(400);
    await (await mp.$('.phone')).screenshot({ path: path.join(OUT, '5-forgot-password-page.png') });

    // 後台
    const actx = await browser.createBrowserContext();
    const ap = await actx.newPage();
    await ap.setViewport({ width: 1200, height: 800 });
    await ap.goto(base + '/admin/login', { waitUntil: 'networkidle0' });
    const lg = await post(ap, '/api/admin/login', { account: 'admin@test.local', password: 'TestAdmin12345' });
    if (lg.status !== 200) throw new Error('admin login ' + lg.status);
    await ap.goto(base + '/admin', { waitUntil: 'networkidle0' });
    await ap.evaluate(() => document.querySelector('[data-sec="members"]').click());
    await sleep(900);
    await ap.screenshot({ path: path.join(OUT, '1-admin-members-reset-button.png') });
    await ap.evaluate(() => document.querySelector('[data-act="mreset"]').click());
    await sleep(400);
    await ap.screenshot({ path: path.join(OUT, '2-admin-reset-confirm-dialog.png') });
    await ap.evaluate(() => document.querySelector('[data-act="mresetgo"]').click());
    await sleep(1200);
    // 臨時密碼只留在記憶體中（供下面用真實畫面登入）；截圖前先遮蔽
    const tmp = await ap.evaluate(() => { const el = document.getElementById('f-tmp'); const v = el ? el.textContent : ''; if (el) el.textContent = '●●●●●●●●●●●●●● （截圖已遮蔽）'; return v; });
    if (!tmp || tmp.length < 12) throw new Error('沒有取得臨時密碼');
    await ap.screenshot({ path: path.join(OUT, '3-admin-onetime-password-masked.png') });
    await ap.evaluate(() => document.querySelector('[data-act="close"]').click());
    await sleep(300);
    const cleared = await ap.evaluate(() => document.getElementById('md').innerHTML === '' && !document.documentElement.innerHTML.includes('f-tmp'));
    await ap.screenshot({ path: path.join(OUT, '3b-admin-after-close-badge.png') });

    // 會員用臨時密碼從真實畫面登入 → 被強制改密碼
    await mp.evaluate(() => go('sc-login'));
    await mp.type('#lg-acc', '0900000888');
    await mp.type('#lg-pwd', tmp);
    await mp.evaluate(() => { doLogin(); });
    await sleep(1200);
    const active = await mp.evaluate(() => document.querySelector('.screen.active').id);
    await mp.evaluate(() => go('sc-home')); await sleep(200); // 嘗試離開 → 仍被擋在改密碼頁
    const active2 = await mp.evaluate(() => document.querySelector('.screen.active').id);
    await (await mp.$('.phone')).screenshot({ path: path.join(OUT, '4-member-forced-change-password.png') });
    fs.writeFileSync(path.join(OUT, 'shots-check.txt'), [
      '一次性視窗關閉後 DOM 已清空且不含密碼元素：' + cleared,
      '會員用臨時密碼登入後停留畫面：' + active,
      '嘗試 go(sc-home) 後仍停留：' + active2
    ].join('\n') + '\n');
    console.log('saved to', OUT, active, active2, cleared);
  } finally { await browser.close().catch(() => {}); srv.kill('SIGTERM'); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(e => { console.error('截圖失敗：', e && e.message); process.exit(1); });
