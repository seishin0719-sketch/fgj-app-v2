/* 條款／SOP／範本／付款頁預覽截圖（本機暫存站，不連任何線上站）。用法：SHOT_DIR=/path node scripts/legal-content-shots.js */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('../node_modules/better-sqlite3');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'fgj-legal-shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-lshots-'));
  const port = 3700 + Math.floor(Math.random() * 200);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.json',
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'TestAdmin12345', PAYMENT_PROVIDER: 'mock', AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  delete env.GEMINI_API_KEY; delete env.LINE_CHANNEL_ACCESS_TOKEN; delete env.LINE_CHANNEL_SECRET;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  return { dir, srv, base: 'http://127.0.0.1:' + port, dbFile: path.join(dir, 'test.sqlite') };
}
async function waitHealth(base) { for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise(r => setTimeout(r, 80)); } throw new Error('server not up'); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const puppeteer = require('/tmp/puppeteer-core-pkg/node_modules/puppeteer-core');
  fs.mkdirSync(OUT, { recursive: true });
  const ctx = startServer();
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  try {
    await waitHealth(ctx.base);
    const page = await browser.newPage();
    await page.setViewport({ width: 430, height: 1000, deviceScaleFactor: 2 });
    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    // 註冊一個暫存金牌帳號（只存在暫存資料庫）
    await page.evaluate(() => { go('sc-register'); });
    await page.waitForSelector('#sc-register');
    const csrf = await page.evaluate(async () => (await (await fetch('/api/session')).json()).csrfToken);
    const reg = await page.evaluate(async (csrf) => { const r = await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ name: '預覽帳號', phone: '0900000555', email: 'preview@example.com', identity: '房東', password: 'Preview12345', password2: 'Preview12345', agree: true }) }); return r.status; }, csrf);
    if (reg !== 200) throw new Error('register ' + reg);
    const db = new Database(ctx.dbFile);
    db.prepare("UPDATE users SET tier='gold', tier_expires_at=datetime('now','+30 days') WHERE email='preview@example.com'").run();
    db.close();
    await page.goto(ctx.base + '/app.html', { waitUntil: 'networkidle0' });
    await sleep(600);

    // 1) SOP 五篇：展開後截整個展開區塊
    await page.setViewport({ width: 430, height: 3200, deviceScaleFactor: 1.5 });
    const sop = [['失聯', 'sop-I6-失聯遺留物'], ['不續約', 'sop-I10-不續約為重建收回'], ['提前終止', 'sop-I3-房客提前終止'], ['租金調漲', 'sop-I9-租金調漲'], ['遷讓', 'sop-I4-請求遷讓']];
    for (const [key, name] of sop) {
      await page.evaluate(() => { go('sc-issue'); });
      await page.evaluate(() => { window.curCat = '全部'; renderIssues(); });
      await sleep(300);
      const ok = await page.evaluate((key) => {
        const accs = [...document.querySelectorAll('#issueList .acc')];
        const el = accs.find(a => (a.querySelector('.tt') || {}).textContent.includes(key));
        if (!el) return false;
        accs.forEach(a => a.classList.remove('open'));
        el.classList.add('open'); el.setAttribute('data-shot', '1'); return true;
      }, key);
      if (!ok) throw new Error('找不到 SOP：' + key);
      await sleep(300);
      const el = await page.$('[data-shot="1"]');
      await el.screenshot({ path: path.join(OUT, name + '.png') });
      fs.writeFileSync(path.join(OUT, name + '.txt'), await page.evaluate(() => document.querySelector('[data-shot="1"]').innerText));
      await page.evaluate(() => document.querySelector('[data-shot="1"]').removeAttribute('data-shot'));
      console.log('saved', name);
    }
    // 2) 範本 t2、t4、t6（不續約）、t15、t16：開啟→產生文件→截彈窗
    await page.setViewport({ width: 430, height: 2600, deviceScaleFactor: 1.5 });
    const tpls = [['t2', 'tpl-t2-終止遷讓存證信函', {}], ['t4', 'tpl-t4-遺留物催告', {}], ['t6', 'tpl-t6-不續約通知書', { yn: '不續約' }], ['t15', 'tpl-t15-提前終止協議書', {}], ['t16', 'tpl-t16-租金調整同意書', {}]];
    for (const [id, name, fill] of tpls) {
      await page.evaluate(() => { go('sc-tpl'); });
      await page.evaluate((id, fill) => {
        openGen(id);
        for (const [k, v] of Object.entries(fill)) { const el = document.querySelector('#genForm [data-k="' + k + '"]'); if (el) el.value = v; }
        if (id === 't2') { const el = document.querySelector('#genForm [data-k="td"]'); if (el) el.value = '2027-01-15'; }
        genDoc(id);
      }, id, fill);
      await sleep(500);
      const modal = await page.$('.modal') || await page.$('#modal') || await page.$('.phone');
      await modal.screenshot({ path: path.join(OUT, name + '.png') });
      fs.writeFileSync(path.join(OUT, name + '.txt'), await page.evaluate(() => (document.getElementById('docTxt') || {}).innerText || ''));
      await page.evaluate(() => closeModal());
      console.log('saved', name);
    }
    // 3) 緊急指南 G4、G6
    await page.setViewport({ width: 430, height: 1800, deviceScaleFactor: 1.5 });
    await page.evaluate(() => { go('sc-sos'); });
    await sleep(300);
    await page.evaluate(() => { const g = [...document.querySelectorAll('#sosGuides .guide')].filter(x => /失聯/.test(x.textContent)); g.forEach((x, i) => x.setAttribute('data-g', i)); });
    const gs = await page.$$('[data-g]');
    for (let i = 0; i < gs.length; i++) await gs[i].screenshot({ path: path.join(OUT, 'guide-G' + (i === 0 ? '4' : '6') + '.png') });
    console.log('saved guides');
    // 4) 付款頁（升級方案視窗）
    await page.setViewport({ width: 430, height: 1400, deviceScaleFactor: 2 });
    await page.evaluate(() => { go('sc-me'); openMember(); });
    await sleep(600);
    const phone = await page.$('.phone');
    await phone.screenshot({ path: path.join(OUT, 'payment-top.png') });
    const note = await page.evaluate(() => { const n = document.getElementById('refundNote'); if (!n) return null; n.scrollIntoView({ block: 'center' }); return { text: n.innerText, href: (n.querySelector('a') || {}).getAttribute('href') }; });
    fs.writeFileSync(path.join(OUT, 'payment-refund-note.txt'), JSON.stringify(note, null, 2));
    await sleep(300);
    await phone.screenshot({ path: path.join(OUT, 'payment-refund-link.png') });
    console.log('saved payment');
    // 5) 條款頁、隱私權頁（電腦版寬度；分段）
    const wide = await browser.newPage();
    await wide.setViewport({ width: 900, height: 1400, deviceScaleFactor: 1 });
    for (const [url, base] of [['/terms.html', 'terms-v0.8'], ['/privacy.html', 'privacy-v0.6']]) {
      await wide.goto(ctx.base + url, { waitUntil: 'networkidle0' });
      const h = await wide.evaluate(() => document.documentElement.scrollHeight);
      const seg = 2400; let n = 1;
      for (let y = 0; y < h; y += seg) {
        await wide.screenshot({ path: path.join(OUT, base + '-part' + n + '.png'), clip: { x: 0, y, width: 900, height: Math.min(seg, h - y) }, captureBeyondViewport: true });
        n++;
      }
      console.log('saved', base, 'parts', n - 1);
    }
    await wide.goto(ctx.base + '/terms.html#art-7', { waitUntil: 'networkidle0' });
    await sleep(300);
    await wide.screenshot({ path: path.join(OUT, 'terms-anchor-art7.png') });
  } finally {
    await browser.close().catch(() => {});
    try { ctx.srv.kill('SIGTERM'); } catch {}
    try { fs.rmSync(ctx.dir, { recursive: true, force: true }); } catch {}
  }
})().catch(e => { console.error('截圖失敗：', e && e.message); process.exit(1); });
