/* 預約「當天不能預約」提示截圖。本機暫存站與暫存資料庫，不連任何線上站。
   用法：SHOT_DIR=/path node scripts/booking-nextday-shots.js */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'fgj-booking-nextday-shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const FROZEN = Date.parse('2026-12-02T05:47:00.000Z'); // 台北 2026-12-02 13:47
const MSG = '預約時間必須是明天之後，當天不能預約';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function loadPuppeteer() {
  const candidates = [
    process.env.PUPPETEER_CORE,
    path.join('/tmp/puppeteer-core-pkg/node_modules/puppeteer-core'),
    path.join('/tmp/fgj-chat-test/node_modules/puppeteer-core'),
    'puppeteer-core'
  ].filter(Boolean);
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  throw new Error('找不到 puppeteer-core');
}

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-bkshots-'));
  const port = 4900 + Math.floor(Math.random() * 300);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'TestAdmin12345', AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off', FGJ_NOW_MS: String(FROZEN) };
  delete env.GEMINI_API_KEY; delete env.LINE_CHANNEL_ACCESS_TOKEN; delete env.LINE_CHANNEL_SECRET;
  delete env.PAYMENT_PROVIDER; delete env.ALLOW_MOCK_PAYMENT; delete env.MANUAL_PAY_INFO;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  return { dir, srv, base: 'http://127.0.0.1:' + port, dbFile: path.join(dir, 'test.sqlite') };
}
async function waitHealth(base) {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await sleep(80); }
  throw new Error('server not up');
}
async function post(page, url, body) {
  return page.evaluate(async (url, body) => {
    const csrf = (await (await fetch('/api/session')).json()).csrfToken;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });
    return { status: r.status, text: (await r.text()).slice(0, 400) };
  }, url, body);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const ctx = startServer();
  const puppeteer = loadPuppeteer();
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  try {
    await waitHealth(ctx.base);
    const page = await browser.newPage();
    await page.setViewport({ width: 430, height: 1100, deviceScaleFactor: 2 });
    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    const reg = await post(page, '/api/auth/register', { name: '預覽會員', phone: '0900000888', email: 'bkshot@example.com', identity: '房東', password: 'Preview12345', password2: 'Preview12345', agree: true });
    if (reg.status !== 200) throw new Error('register ' + reg.status + ' ' + reg.text);
    const ad = await browser.newPage();
    await ad.goto(ctx.base + '/admin/login', { waitUntil: 'networkidle0' });
    const lg = await post(ad, '/api/admin/login', { account: 'admin@test.local', password: 'TestAdmin12345' });
    if (lg.status !== 200) throw new Error('admin login ' + lg.status);
    const mid = await ad.evaluate(async () => {
      const csrf = (await (await fetch('/api/session')).json()).csrfToken;
      const members = await (await fetch('/api/admin/members')).json();
      const id = members.members.sort((a, b) => b.id - a.id)[0].id;
      const r = await fetch('/api/admin/members/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ tier: 'diamond', tier_expires_at: '2028-01-01', reason: '截圖升等' }) });
      return { id, status: r.status };
    });
    if (mid.status !== 200) throw new Error('patch ' + mid.status);
    const db = new Database(ctx.dbFile);
    db.prepare('INSERT INTO bookings (booking_no,user_id,type,category,date,slot,summary,status) VALUES (?,?,?,?,?,?,?,?)')
      .run('BKTODAY01', mid.id, '電話諮詢', '其他', '2026-12-02', '13:00-13:30', '先前已建立的當天預約（截圖用）', 'pending');
    db.close();
    await ad.close();

    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    const login = await post(page, '/api/auth/login', { account: 'bkshot@example.com', password: 'Preview12345' });
    if (login.status !== 200) throw new Error('member login ' + login.status + ' ' + login.text);
    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    await sleep(500);
    const session = await page.evaluate(async (frozen) => {
      window.__fgjNow = frozen;
      if (typeof window.syncBookingDate === 'function') window.syncBookingDate({ warn: false });
      const s = await (await fetch('/api/session')).json();
      go('sc-consult');
      return { hasUser: !!(s && s.user), tier: s && s.user && s.user.tier };
    }, FROZEN);
    if (session.tier !== 'diamond') throw new Error('截圖前會員不是鑽石：' + JSON.stringify(session));
    await sleep(400);
    const visible = await page.evaluate(() => {
      const wrap = document.getElementById('liveWrap');
      return wrap ? getComputedStyle(wrap).display : 'missing';
    });
    if (visible === 'none') throw new Error('鑽石表單 liveWrap 仍隱藏');
    await page.evaluate(() => {
      const card = document.getElementById('bkDate');
      if (card) card.scrollIntoView({ block: 'center' });
    });
    await sleep(300);

    const info1 = await page.evaluate(() => {
      const el = document.getElementById('bkDate');
      return {
        min: el && el.min,
        value: el && el.value,
        hint: (document.getElementById('bkDateHint') || {}).textContent || '',
        myBookings: (document.getElementById('myBookings') || {}).innerText || ''
      };
    });
    fs.writeFileSync(path.join(OUT, '1-form-state.txt'), JSON.stringify(info1, null, 2) + '\n');
    await page.$('.phone').then(el => el.screenshot({ path: path.join(OUT, '1-booking-form-min-tomorrow.png') }));

    await page.evaluate((today) => {
      const el = document.getElementById('bkDate');
      el.value = today;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      const t = document.getElementById('toast');
      if (t) t.classList.add('show');
    }, '2026-12-02');
    await sleep(250);
    const info2 = await page.evaluate(() => {
      const t = document.getElementById('toast');
      const err = document.getElementById('bkDateError');
      const el = document.getElementById('bkDate');
      return {
        toast: t ? t.textContent : '',
        toastShown: t ? t.classList.contains('show') : false,
        error: err ? err.textContent : '',
        errorShown: err ? err.style.display !== 'none' : false,
        valueAfter: el ? el.value : '',
        min: el ? el.min : ''
      };
    });
    fs.writeFileSync(path.join(OUT, '2-today-blocked.txt'), JSON.stringify({ expected: MSG, ...info2 }, null, 2) + '\n');
    if (info2.toast !== MSG) throw new Error('toast 文案不符：' + JSON.stringify(info2));
    if (info2.valueAfter !== '') throw new Error('選今天後日期應被清空');
    if (info2.min !== '2026-12-03') throw new Error('min 應為明天 2026-12-03，實際 ' + info2.min);
    await page.$('.phone').then(el => el.screenshot({ path: path.join(OUT, '2-today-toast.png') }));

    await page.evaluate(() => {
      const box = document.getElementById('myBookings');
      if (box) box.scrollIntoView({ block: 'center' });
    });
    await sleep(200);
    // 再顯示 toast，讓第三張圖同時看到「我的預約」有當天舊單與提示
    await page.evaluate(() => {
      const el = document.getElementById('bkDate');
      el.value = '2026-12-02';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const t = document.getElementById('toast');
      if (t) t.classList.add('show');
    });
    await sleep(200);
    await page.$('.phone').then(el => el.screenshot({ path: path.join(OUT, '3-my-bookings-keeps-today.png') }));
    const bookingsTxt = await page.evaluate(() => (document.getElementById('myBookings') || {}).innerText || '');
    fs.writeFileSync(path.join(OUT, '3-my-bookings.txt'), bookingsTxt + '\n');
    if (!/2026-12-02/.test(bookingsTxt) || !/BKTODAY01/.test(bookingsTxt) && !/13:00-13:30/.test(bookingsTxt)) {
      // 列表格式是 date slot｜type｜status，不含編號；接受日期+時段
      if (!/2026-12-02/.test(bookingsTxt) || !/13:00-13:30/.test(bookingsTxt)) {
        throw new Error('我的預約未列出當天舊單：' + bookingsTxt);
      }
    }
    console.log('shots ok →', OUT);
  } finally {
    await browser.close();
    ctx.srv.kill();
  }
})().catch(err => { console.error(err); process.exit(1); });
