'use strict';
/* 本機截圖：啟動暫存資料庫與隨機埠，用完關閉並刪暫存庫。不連正式站、不使用真實密碼。 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

function loadPuppeteer() {
  const candidates = [
    process.env.PUPPETEER_CORE,
    path.join('/tmp/fgj-chat-test/node_modules/puppeteer-core'),
    'puppeteer-core'
  ].filter(Boolean);
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  throw new Error('找不到 puppeteer-core');
}

const puppeteer = loadPuppeteer();
const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || '/workspace/fgj-forms/daily-reports';
const PORT = 3300 + Math.floor(Math.random() * 500);
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-dr-shots-'));
const DB = path.join(tmp, 'shots.sqlite');
const ADMIN_EMAIL = 'admin@test.local';
const ADMIN_PW = 'TestAdmin12345';
const GOLD = { name: '金牌測試', phone: '0900000333', email: 'gold-shots@example.com', password: 'GoldShot12345' };

fs.mkdirSync(OUT, { recursive: true });

const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: String(PORT),
  DB_FILE: DB,
  PRICES_FILE: './config/prices.test.json',
  ADMIN_EMAIL,
  ADMIN_PASSWORD: ADMIN_PW,
  PAYMENT_PROVIDER: 'mock',
  AI_FORCE_MOCK: '1'
};
delete env.GEMINI_API_KEY;
delete env.LINE_CHANNEL_ACCESS_TOKEN;
delete env.LINE_CHANNEL_SECRET;

function cookieHeader(res) {
  return (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
}

async function main() {
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  const kill = () => { try { srv.kill('SIGTERM'); } catch {} };
  try {
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {}
      await new Promise(r => setTimeout(r, 100));
      if (i === 79) throw new Error('server not up\n' + log);
    }

    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome-stable',
      headless: 'new',
      args: ['--no-sandbox', '--disable-gpu', '--window-size=430,900']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });

    async function goHome(p) {
      await p.evaluate(() => { if (typeof go === 'function') go('sc-home'); });
      await p.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'), { timeout: 8000 });
    }
    async function shotNews(p, name) {
      await goHome(p);
      await p.evaluate(() => {
        const el = document.getElementById('dailyReportList');
        if (el) el.scrollIntoView({ block: 'center' });
      });
      await new Promise(r => setTimeout(r, 300));
      await p.screenshot({ path: path.join(OUT, name), fullPage: false });
      console.log('saved', name);
    }

    // 1) 空狀態（未登入，進入首頁）
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle0' });
    await goHome(page);
    await page.waitForFunction(() => {
      const el = document.getElementById('dailyReportList');
      const home = document.getElementById('sc-home');
      return home?.classList.contains('active') && el && /今日尚無更新|無法載入/.test(el.textContent || '');
    }, { timeout: 8000 });
    await shotNews(page, 'front-empty.png');
    const emptyText = await page.$eval('#dailyReportList', el => el.textContent.trim());
    if (emptyText !== '今日尚無更新') throw new Error('空狀態文字不符：' + emptyText);

    // 準備已發布日報（只寫入暫存庫）
    let s = await fetch(BASE + '/api/session');
    let csrf = (await s.json()).csrfToken;
    let cookie = cookieHeader(s);
    const login = await fetch(BASE + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: cookie },
      body: JSON.stringify({ account: ADMIN_EMAIL, password: ADMIN_PW })
    });
    if (login.status !== 200) throw new Error('admin login failed ' + login.status);
    cookie = [cookie, cookieHeader(login)].filter(Boolean).join('; ');
    s = await fetch(BASE + '/api/session', { headers: { Cookie: cookie } });
    csrf = (await s.json()).csrfToken;
    cookie = [cookie, cookieHeader(s)].filter(Boolean).join('; ');

    const now = Date.now();
    const taipeiInput = (ms) => {
      const fmt = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date(ms));
      return fmt.replace(' ', 'T');
    };
    const samples = [
      {
        title: '內政部更新包租代管相關說明，房東可至官方頁面查閱',
        category: '政策變動', source_name: '內政部', source_url: 'https://www.moi.gov.tw/',
        summary: '請至內政部網站查閱最新公告。',
        body: '這則為本機截圖用的示範內容，不會寫入正式資料庫。完整說明請以原文網址為準。',
        featured: true, status: 'published', published_at: taipeiInput(now)
      },
      {
        title: '全國法規資料庫可查詢租賃專法最新條文',
        category: '新聞', source_name: '全國法規資料庫', source_url: 'https://law.moj.gov.tw/',
        summary: '條文請以全國法規資料庫為準。',
        body: '本則同樣只存在本機暫存資料庫，供截圖比對免費／付費視角。',
        featured: false, status: 'published', published_at: taipeiInput(now - 12 * 3600e3)
      },
      {
        title: '業界討論：點交時如何保留現況證據',
        category: '熱門討論', source_name: '房管家整理', source_url: 'https://www.judicial.gov.tw/',
        summary: '討論整理，非正式法律意見。',
        body: '簽約與退租時建議保留房屋現況照片與確認書。此段僅供本機畫面展示。',
        featured: false, status: 'published', published_at: taipeiInput(now - 5 * 86400e3)
      },
      {
        title: '這則草稿不應出現在前台',
        category: '新聞', source_name: '內部', source_url: 'https://example.com/',
        body: '草稿', featured: false, status: 'draft'
      }
    ];
    for (const body of samples) {
      const r = await fetch(BASE + '/api/admin/daily-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: cookie },
        body: JSON.stringify(body)
      });
      if (r.status !== 200) throw new Error('create report failed ' + r.status + ' ' + await r.text());
    }

    // 2) 免費／未登入視角
    const freePage = await browser.newPage();
    await freePage.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });
    await freePage.goto(BASE + '/app.html', { waitUntil: 'networkidle0' });
    await goHome(freePage);
    await freePage.waitForFunction(() => {
      const el = document.getElementById('dailyReportList');
      return document.getElementById('sc-home')?.classList.contains('active') && el && el.querySelectorAll('.news-item').length >= 3;
    }, { timeout: 8000 });
    await freePage.evaluate(() => document.getElementById('dailyReportList')?.scrollIntoView({ block: 'center' }));
    await new Promise(r => setTimeout(r, 300));
    await freePage.screenshot({ path: path.join(OUT, 'front-free-list.png') });
    console.log('saved front-free-list.png');
    await freePage.evaluate(() => document.querySelector('#dailyReportList .news-item')?.click());
    await freePage.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'), { timeout: 5000 });
    await new Promise(r => setTimeout(r, 200));
    await freePage.screenshot({ path: path.join(OUT, 'front-free-locked.png') });
    console.log('saved front-free-locked.png');
    const locked = await freePage.$eval('#mBody', el => el.textContent);
    if (!/完整內容為付費會員專屬/.test(locked)) throw new Error('免費視角未顯示鎖頭');
    if (/這則為本機截圖用的示範內容/.test(locked)) throw new Error('免費視角不應看到內文');
    await freePage.close();

    // 3) 付費（金牌）視角
    const goldS = await fetch(BASE + '/api/session');
    let gCsrf = (await goldS.json()).csrfToken;
    let gCookie = cookieHeader(goldS);
    const reg = await fetch(BASE + '/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': gCsrf, Cookie: gCookie },
      body: JSON.stringify({ name: GOLD.name, phone: GOLD.phone, email: GOLD.email, identity: '房東', password: GOLD.password, password2: GOLD.password, agree: true })
    });
    if (reg.status !== 200) throw new Error('register failed ' + reg.status);
    gCookie = [gCookie, cookieHeader(reg)].filter(Boolean).join('; ');
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const db = new Database(DB);
    db.prepare("UPDATE users SET tier='gold', tier_expires_at=datetime('now','+30 days') WHERE email=?").run(GOLD.email);
    db.close();

    const goldPage = await browser.newPage();
    await goldPage.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });
    await goldPage.goto(BASE + '/app.html', { waitUntil: 'networkidle0' });
    await goldPage.type('#lg-acc', GOLD.email);
    await goldPage.type('#lg-pwd', GOLD.password);
    await goldPage.click('button[onclick="doLogin()"]');
    await goldPage.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'), { timeout: 8000 });
    await goHome(goldPage);
    await goldPage.waitForFunction(() => !document.getElementById('toast')?.classList.contains('show'), { timeout: 5000 }).catch(() => {});
    await new Promise(r => setTimeout(r, 400));
    await goldPage.waitForFunction(() => document.querySelectorAll('#dailyReportList .news-item').length >= 3, { timeout: 8000 });
    await goldPage.evaluate(() => document.getElementById('dailyReportList')?.scrollIntoView({ block: 'center' }));
    await new Promise(r => setTimeout(r, 300));
    await goldPage.screenshot({ path: path.join(OUT, 'front-paid-list.png') });
    console.log('saved front-paid-list.png');
    await goldPage.evaluate(() => document.querySelector('#dailyReportList .news-item')?.click());
    await goldPage.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'), { timeout: 5000 });
    await new Promise(r => setTimeout(r, 200));
    await goldPage.screenshot({ path: path.join(OUT, 'front-paid-open.png') });
    console.log('saved front-paid-open.png');
    const openText = await goldPage.$eval('#mBody', el => el.textContent);
    if (!/本機截圖用的示範內容|全國法規資料庫|點交/.test(openText)) throw new Error('付費視角未看到內文');
    if (/完整內容為付費會員專屬/.test(openText)) throw new Error('付費視角不應顯示鎖頭');
    await goldPage.close();

    // 4) 後台每日報頁與表單（登入後截圖，不截登入頁，以免畫面留下帳密）
    const adminPage = await browser.newPage();
    await adminPage.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await adminPage.goto(BASE + '/admin/login', { waitUntil: 'networkidle0' });
    await adminPage.type('#acc', ADMIN_EMAIL);
    await adminPage.type('#pwd', ADMIN_PW);
    await adminPage.click('button[type="submit"]');
    await adminPage.waitForFunction(() => location.pathname === '/admin' || location.pathname === '/admin/', { timeout: 8000 });
    await adminPage.waitForSelector('button[data-sec="reports"]', { timeout: 8000 });
    await adminPage.click('button[data-sec="reports"]');
    await adminPage.waitForFunction(() => document.querySelector('#view table'), { timeout: 8000 });
    await new Promise(r => setTimeout(r, 300));
    await adminPage.screenshot({ path: path.join(OUT, 'admin-list.png') });
    console.log('saved admin-list.png');
    await adminPage.click('button[data-act="rpnew"]');
    await adminPage.waitForSelector('#f-title', { timeout: 5000 });
    await new Promise(r => setTimeout(r, 200));
    await adminPage.screenshot({ path: path.join(OUT, 'admin-form.png') });
    console.log('saved admin-form.png');
    await adminPage.close();

    await browser.close();
    console.log('shots ok, dir=', OUT);
  } finally {
    kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
