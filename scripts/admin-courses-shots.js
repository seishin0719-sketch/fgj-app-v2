/* 課程管理與前台課程商城：預覽截圖（本機暫存站＋暫存資料庫＋測試帳號，不連任何線上站）。
   課程資料全是「【示範資料】」標記的測試內容，只存在暫存資料庫；匯款資訊用明確標示的假字串。
   用法：SHOT_DIR=/path node scripts/admin-courses-shots.js */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'fgj-courses-shots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PW = 'Preview12345';
const FAKE_PAY = '【測試用假資料，非真實帳號】\n銀行：測試銀行　戶名：測試戶名\n帳號：000-000-000000';

const call = (page, method, url, body) => page.evaluate(async (method, url, body) => {
  const csrf = (await (await fetch('/api/session')).json()).csrfToken;
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, data: j };
}, method, url, body);
const freePort = () => new Promise((res, rej) => { const s = require('net').createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

(async () => {
  const puppeteer = require('/tmp/puppeteer-core-pkg/node_modules/puppeteer-core');
  fs.mkdirSync(OUT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-coshots-'));
  const dbFile = path.join(dir, 'test.sqlite');
  const port = await freePort();
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: dbFile, PRICES_FILE: './config/prices.json',
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'TestAdmin12345', AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off', MANUAL_PAY_INFO: FAKE_PAY };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await sleep(80); }
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  const shot = (page, name, el) => (el ? el.screenshot({ path: path.join(OUT, name) }) : page.screenshot({ path: path.join(OUT, name) }));
  const checks = [];
  try {
    // 註冊兩個測試會員（免費、金牌）
    const reg = await (await browser.createBrowserContext()).newPage();
    await reg.goto(base + '/app.html', { waitUntil: 'networkidle0' });
    for (const [i, nm] of [[1, '預覽免費會員'], [2, '預覽金牌會員']]) {
      const r = await call(reg, 'POST', '/api/auth/register', { name: nm, phone: '090000090' + i, email: `preview-co${i}@example.com`, identity: '房東', password: PW, password2: PW, agree: true });
      if (r.status !== 200) throw new Error('register ' + r.status);
      await call(reg, 'POST', '/api/auth/logout', {});
    }
    await reg.close();
    const dbw = new Database(dbFile); dbw.prepare("UPDATE users SET tier='gold', tier_expires_at=? WHERE email='preview-co2@example.com'").run(new Date(Date.now() + 30 * 864e5).toISOString()); dbw.close();

    const memberPage = async (phone) => {
      const ctx = await browser.createBrowserContext(); const p = await ctx.newPage();
      await p.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });
      await p.goto(base + '/app.html', { waitUntil: 'networkidle0' });
      await p.evaluate(() => go('sc-login')); await p.type('#lg-acc', phone); await p.type('#lg-pwd', PW);
      await p.evaluate(() => { doLogin(); }); await sleep(1500);
      return p;
    };
    const openSchool = async p => { await p.evaluate(() => go('sc-school')); await sleep(500); };

    // 1 前台空狀態
    const m1 = await memberPage('0900000901');
    await openSchool(m1);
    await shot(m1, '1-frontend-empty-coming-soon.png', await m1.$('.phone'));
    checks.push('前台空狀態含「課程準備中」：' + await m1.evaluate(() => !!document.getElementById('courseEmpty') && /課程準備中/.test(document.getElementById('courseEmpty').textContent)));

    // 後台
    const actx = await browser.createBrowserContext(); const ap = await actx.newPage();
    await ap.setViewport({ width: 1280, height: 1040 });
    await ap.goto(base + '/admin/login', { waitUntil: 'networkidle0' });
    if ((await call(ap, 'POST', '/api/admin/login', { account: 'admin@test.local', password: 'TestAdmin12345' })).status !== 200) throw new Error('admin login');
    await ap.goto(base + '/admin', { waitUntil: 'networkidle0' });
    await ap.evaluate(() => document.querySelector('[data-sec="courses"]').click()); await sleep(800);
    await shot(ap, '2-admin-courses-empty.png');
    await ap.evaluate(() => document.querySelector('[data-act="conew"]').click()); await sleep(400);
    await shot(ap, '3-admin-course-add-form.png');
    await ap.evaluate(() => document.querySelector('[data-act="close"]').click()); await sleep(200);

    // 只用於預覽的示範資料（全部標記）
    const demo = [
      { category: '法規', title: '【示範資料】租賃法規入門（測試用）', instructor: '【示範】講師甲', hours: 3, price: 2800, summary: '這是預覽截圖用的示範內容，並非真實課程。', outline: ['示範單元一', '示範單元二', '示範單元三'], enroll_mode: 'line', status: 'published' },
      { category: '經營', title: '【示範資料】經營實務（測試用，無講師、價格留空）', instructor: '', hours: null, price: null, summary: '', outline: [], enroll_mode: 'line', status: 'published' },
      { category: '稅務', title: '【示範資料】人工匯款報名示範（測試用）', instructor: '', hours: 2.5, price: 1980, summary: '示範人工匯款報名流程。', outline: ['示範單元'], enroll_mode: 'manual', status: 'published', discount_gold: 70, discount_diamond: 50 },
      { category: '契約', title: '【示範資料】草稿（前台看不到）', instructor: '', hours: 1, price: 1000, summary: '', outline: [], enroll_mode: 'line', status: 'draft' }
    ];
    for (const d of demo) { const r = await call(ap, 'POST', '/api/admin/courses', d); if (r.status !== 200) throw new Error('create ' + r.status + JSON.stringify(r.data)); }
    await ap.evaluate(() => document.querySelector('[data-sec="dashboard"]') && document.querySelector('[data-sec="dashboard"]').click()); await sleep(300);
    await ap.evaluate(() => document.querySelector('[data-sec="courses"]').click()); await sleep(900);
    await shot(ap, '4-admin-courses-list.png');
    await ap.evaluate(() => document.querySelector('[data-act="coedit"]').click()); await sleep(400);
    await shot(ap, '5-admin-course-edit-form.png');
    await ap.evaluate(() => document.querySelector('[data-act="close"]').click()); await sleep(200);

    // 前台商城（免費會員／金牌會員）
    await m1.reload({ waitUntil: 'networkidle0' }); await sleep(800);
    await openSchool(m1);
    await shot(m1, '6-frontend-shop-demo-free-member.png', await m1.$('.phone'));
    checks.push('免費會員看到的課程數（只含已上架）：' + await m1.evaluate(() => document.querySelectorAll('#courseList .course').length));
    checks.push('草稿未出現在前台：' + await m1.evaluate(() => !/草稿（前台看不到）/.test(document.getElementById('courseList').textContent)));
    await m1.evaluate(() => document.querySelector('#courseList .course').click()); await sleep(500);
    await shot(m1, '7-frontend-course-detail-demo.png', await m1.$('.phone'));
    await m1.evaluate(() => document.querySelector('#mBody [data-enroll]').click()); await sleep(900);
    await shot(m1, '8-enroll-line-routing.png', await m1.$('.phone'));
    checks.push('LINE 報名畫面含正式 LINE 連結：' + await m1.evaluate(() => /lin\.ee\/TMsTOY1/.test(document.getElementById('mBody').textContent)));
    await m1.evaluate(() => closeModal()); await sleep(300);

    const m2 = await memberPage('0900000902');
    await openSchool(m2);
    await shot(m2, '9-frontend-shop-demo-gold-member.png', await m2.$('.phone'));
    await m2.evaluate(() => document.querySelectorAll('#courseList .course')[2].click()); await sleep(500);
    await m2.evaluate(() => { document.querySelector('#mBody').scrollTop = 99999; });
    await shot(m2, '10-frontend-course-detail-gold-price.png', await m2.$('.phone'));
    await m2.evaluate(() => document.querySelector('#mBody [data-enroll]').click()); await sleep(900);
    await shot(m2, '11-enroll-manual-remittance-fake-info.png', await m2.$('.phone'));
    checks.push('人工匯款畫面標示為測試假資料（非真實帳號）：' + await m2.evaluate(() => /測試用假資料/.test(document.getElementById('mBody').textContent)));
    fs.writeFileSync(path.join(OUT, 'shots-check.txt'), checks.join('\n') + '\n');
    console.log('saved to', OUT); console.log(checks.join('\n'));
  } finally { await browser.close().catch(() => {}); srv.kill('SIGTERM'); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(e => { console.error('截圖失敗：', e && e.message); process.exit(1); });
