/* 前台三種視角截圖（免費／金牌／鑽石）與未登入擋下提示。本機測試站，不連正式站。 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('../node_modules/better-sqlite3');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'fgj-tools-shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-tools-shots-'));
  const port = 3400 + Math.floor(Math.random() * 200);
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(port),
    DB_FILE: path.join(dir, 'test.sqlite'),
    PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PASSWORD: 'TestAdmin12345',
    PAYMENT_PROVIDER: 'mock',
    AI_FORCE_MOCK: '1'
  };
  delete env.GEMINI_API_KEY;
  delete env.LINE_CHANNEL_ACCESS_TOKEN;
  delete env.LINE_CHANNEL_SECRET;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  return { dir, port, srv, log: () => log, base: 'http://127.0.0.1:' + port, dbFile: path.join(dir, 'test.sqlite') };
}
async function waitHealth(base) {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('server not up');
}

async function api(base, cookie, method, url, body, csrf) {
  const h = { Cookie: cookie || '' };
  if (body !== undefined) { h['Content-Type'] = 'application/json'; if (csrf) h['X-CSRF-Token'] = csrf; }
  const r = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const set = (r.headers.getSetCookie?.() || []).map(c => c.split(';')[0]);
  let data = null; const t = await r.text(); try { data = JSON.parse(t); } catch { data = t; }
  return { status: r.status, data, set };
}
function jar(parts, prev) {
  const o = Object.fromEntries((prev || '').split('; ').filter(Boolean).map(p => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)]; }));
  for (const p of parts) {
    const i = p.indexOf('=');
    const k = p.slice(0, i), v = p.slice(i + 1);
    if (v) o[k] = v; else delete o[k];
  }
  return Object.entries(o).map(([k, v]) => `${k}=${v}`).join('; ');
}

(async () => {
  const puppeteer = require('/tmp/puppeteer-core-pkg/node_modules/puppeteer-core');
  fs.mkdirSync(OUT, { recursive: true });
  const ctx = startServer();
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none']
  });
  const users = {
    free: { name: '免費視角', email: 'shot-free@example.com', phone: '0900000201', password: 'abc12345', tier: 'free' },
    gold: { name: '金牌視角', email: 'shot-gold@example.com', phone: '0900000202', password: 'abc12345', tier: 'gold' },
    diamond: { name: '鑽石視角', email: 'shot-dia@example.com', phone: '0900000203', password: 'abc12345', tier: 'diamond' }
  };
  try {
    await waitHealth(ctx.base);
    let cookie = '', csrf = null;
    let s = await api(ctx.base, '', 'GET', '/api/session');
    cookie = jar(s.set, cookie); csrf = s.data.csrfToken;
    for (const u of Object.values(users)) {
      const r = await api(ctx.base, cookie, 'POST', '/api/auth/register', {
        name: u.name, phone: u.phone, email: u.email, identity: '其他',
        password: u.password, password2: u.password, agree: true
      }, csrf);
      if (r.status !== 200) throw new Error('register ' + u.email + ' ' + r.status + ' ' + JSON.stringify(r.data));
      cookie = jar(r.set, cookie);
      s = await api(ctx.base, cookie, 'GET', '/api/session');
      cookie = jar(s.set, cookie); csrf = s.data.csrfToken;
    }
    const db = new Database(ctx.dbFile);
    db.prepare("UPDATE users SET tier='gold', tier_expires_at=datetime('now','+30 days') WHERE email=?").run(users.gold.email);
    db.prepare("UPDATE users SET tier='diamond', tier_expires_at=datetime('now','+30 days') WHERE email=?").run(users.diamond.email);
    db.close();

    async function shotPhone(page, name) {
      await page.waitForSelector('.phone');
      await new Promise(r => setTimeout(r, 400));
      const el = await page.$('.phone');
      const file = path.join(OUT, name);
      await el.screenshot({ path: file, type: 'png' });
      console.log('saved', file);
    }
    async function openFresh() {
      const page = await browser.newPage();
      await page.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });
      return page;
    }
    async function login(page, u) {
      await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
      await page.waitForSelector('#lg-acc');
      await page.evaluate((email, password) => {
        document.getElementById('lg-acc').value = email;
        document.getElementById('lg-pwd').value = password;
        return window.doLogin();
      }, u.email, u.password);
      await page.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'), { timeout: 8000 });
      // 等登入 toast（約 2 秒）消失，避免擋住鑽石專屬提示
      await page.waitForFunction(() => !document.getElementById('toast')?.classList.contains('show'), { timeout: 5000 }).catch(() => {});
      await new Promise(r => setTimeout(r, 300));
    }
    async function scrollToolsIntoView(page) {
      await page.evaluate(() => {
        const home = document.getElementById('sc-home');
        const title = [...home.querySelectorAll('.sec-title')].find(n => /進階管理工具/.test(n.textContent));
        if (title) title.scrollIntoView({ block: 'start' });
      });
      await new Promise(r => setTimeout(r, 250));
    }
    async function clickTool(page, which) {
      const title = which === 'prop' ? '物件與房客管理' : '包租／代管稅務試算';
      await page.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'));
      await scrollToolsIntoView(page);
      await page.evaluate((t) => {
        const items = [...document.querySelectorAll('#sc-home .list-item')];
        const el = items.find(n => (n.querySelector('.lt') || {}).textContent?.includes(t));
        if (!el) throw new Error('找不到入口：' + t);
        el.click();
      }, title);
      await new Promise(r => setTimeout(r, 500));
    }

    // 未登入：進首頁再點物件管理
    {
      const page = await openFresh();
      await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
      await page.evaluate(() => { if (typeof go === 'function') go('sc-home'); });
      await page.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'));
      await scrollToolsIntoView(page);
      await shotPhone(page, '00-anon-home.png');
      await clickTool(page, 'prop');
      await page.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'));
      await shotPhone(page, '01-anon-blocked-prop.png');
      await page.close();
    }

    // 免費：擋下物件與稅務
    {
      const page = await openFresh();
      await login(page, users.free);
      await shotPhone(page, '02a-free-banner.png');
      await scrollToolsIntoView(page);
      await shotPhone(page, '02-free-home.png');
      await clickTool(page, 'prop');
      await page.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'));
      const txt = await page.$eval('#mTitle', el => el.textContent);
      if (!/鑽石會員專屬/.test(txt) && !(await page.$eval('#mBody', el => el.textContent)).includes('鑽石會員專屬')) {
        throw new Error('免費視角未出現鑽石專屬提示：' + txt);
      }
      await shotPhone(page, '03-free-blocked-prop.png');
      await page.evaluate(() => { if (typeof closeModal === 'function') closeModal(); });
      await new Promise(r => setTimeout(r, 200));
      await clickTool(page, 'tax');
      await page.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'));
      await shotPhone(page, '04-free-blocked-tax.png');
      // 偽造前台 LEVEL 後再點一次，應仍被擋
      await page.evaluate(() => { if (typeof closeModal === 'function') closeModal(); LEVEL = 'diamond'; });
      await new Promise(r => setTimeout(r, 200));
      const blocked = await page.evaluate(async () => {
        go('sc-prop');
        await new Promise(r => setTimeout(r, 300));
        const onProp = document.getElementById('sc-prop')?.classList.contains('active');
        const modal = document.getElementById('mask')?.classList.contains('show');
        return { onProp, modal, body: document.getElementById('propList')?.textContent || '' };
      });
      if (blocked.onProp || blocked.body.includes('忠孝東路')) {
        throw new Error('改 LEVEL=diamond 後免費帳號竟進入物件頁或看到示範資料');
      }
      if (!blocked.modal) throw new Error('改 LEVEL 後未出現擋下提示');
      await shotPhone(page, '05-free-level-spoof-blocked.png');
      await page.close();
    }

    // 金牌：擋下
    {
      const page = await openFresh();
      await login(page, users.gold);
      await shotPhone(page, '06a-gold-banner.png');
      await scrollToolsIntoView(page);
      await shotPhone(page, '06-gold-home.png');
      await clickTool(page, 'prop');
      await page.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'));
      await shotPhone(page, '07-gold-blocked-prop.png');
      await page.evaluate(() => { if (typeof closeModal === 'function') closeModal(); });
      await clickTool(page, 'tax');
      await page.waitForFunction(() => document.getElementById('mask')?.classList.contains('show'));
      await shotPhone(page, '08-gold-blocked-tax.png');
      await page.close();
    }

    // 鑽石：可看物件與稅務
    {
      const page = await openFresh();
      await login(page, users.diamond);
      await shotPhone(page, '09a-diamond-banner.png');
      await scrollToolsIntoView(page);
      await shotPhone(page, '09-diamond-home.png');
      await clickTool(page, 'prop');
      await page.waitForFunction(() => document.getElementById('sc-prop')?.classList.contains('active'));
      await page.waitForFunction(() => (document.getElementById('propList')?.textContent || '').includes('忠孝東路三段'));
      const demo = await page.$eval('#propDemoHint', el => el.textContent);
      if (!/示範資料/.test(demo)) throw new Error('鑽石物件頁未標示示範資料');
      await shotPhone(page, '10-diamond-prop.png');
      await page.evaluate(() => go('sc-home'));
      await page.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'));
      await clickTool(page, 'tax');
      await page.waitForFunction(() => document.getElementById('sc-tax')?.classList.contains('active'));
      await page.waitForFunction(() => /144,000/.test(document.getElementById('taxTotal')?.textContent || ''));
      await shotPhone(page, '11-diamond-tax.png');
      // 深連結
      await page.goto(ctx.base + '/app.html#sc-prop', { waitUntil: 'networkidle0' });
      await page.waitForFunction(() => document.getElementById('sc-prop')?.classList.contains('active'), { timeout: 8000 });
      await page.waitForFunction(() => (document.getElementById('propList')?.textContent || '').includes('忠孝東路三段'));
      await shotPhone(page, '12-diamond-deeplink-prop.png');
      await page.close();
    }

    console.log('all shots ok', OUT);
  } finally {
    try { await browser.close(); } catch {}
    try { ctx.srv.kill('SIGTERM'); } catch {}
    try { fs.rmSync(ctx.dir, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error(e); process.exit(1); });
