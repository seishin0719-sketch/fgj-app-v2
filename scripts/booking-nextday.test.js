/* 預約「當天不可約、最早明天」前後端測試。node --test scripts/booking-nextday.test.js
   全程本機暫存站與暫存資料庫，以 FGJ_NOW_MS 注入時鐘，不連線上站、不改系統時間。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const cal = require('../public/js/taipei-calendar.js');

const ROOT = path.join(__dirname, '..');
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';
const MSG = '預約時間必須是明天之後，當天不能預約';

class Client {
  constructor(base) { this.base = base; this.jar = {}; this.csrf = null; }
  cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body) {
    const h = { Cookie: this.cookie() };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf) h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(this.base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    (r.headers.getSetCookie?.() || []).forEach(c => { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/.test(c)) delete this.jar[k]; else this.jar[k] = v; });
    let data = null; const t = await r.text(); try { data = JSON.parse(t); } catch { data = t; }
    return { status: r.status, data };
  }
  async session() { const r = await this.req('GET', '/api/session'); this.csrf = r.data.csrfToken; return r.data; }
}

function startServer(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-bknd-'));
  const port = 5400 + Math.floor(Math.random() * 600);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off', ...extra };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT', 'MANUAL_PAY_INFO']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  return { dir, srv, base: 'http://127.0.0.1:' + port, stop: () => srv.kill() };
}
async function waitHealth(base) {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise(r => setTimeout(r, 80)); }
  throw new Error('伺服器未啟動');
}
let seq = 0;
async function diamondMember(base) {
  const m = new Client(base); await m.session(); seq++;
  const phone = '09300000' + String(seq).padStart(2, '0');
  const email = `bknd${seq}@example.com`;
  const r = await m.req('POST', '/api/auth/register', { name: '預約測試', phone, email, identity: '房東', password: 'abc12345', password2: 'abc12345', agree: true });
  assert.equal(r.status, 200); await m.session();
  const ad = new Client(base); await ad.session();
  assert.equal((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200);
  await ad.session();
  const members = (await ad.req('GET', '/api/admin/members')).data.members;
  const id = members.sort((a, b) => b.id - a.id)[0].id;
  const exp = cal.addDays(cal.today(Date.now()), 400);
  const patch = await ad.req('PATCH', `/api/admin/members/${id}`, { tier: 'diamond', tier_expires_at: exp, reason: '測試升等' });
  assert.equal(patch.status, 200);
  await m.session();
  assert.equal((await m.req('GET', '/api/me')).data.user.tier, 'diamond');
  return { m, ad, id };
}
function book(m, date, extra) {
  return m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date, slot: '13:00-13:30', summary: '測試預約內容至少五字', ...extra });
}

async function withFrozen(iso, fn) {
  const s = startServer({ FGJ_NOW_MS: String(Date.parse(iso)) });
  try { await waitHealth(s.base); await fn(s, Date.parse(iso)); }
  finally { s.stop(); }
}

test('後端：台北 23:59 當天 400 且文案正確，明天 200', async () => {
  await withFrozen('2026-12-02T15:59:59.000Z', async (s, now) => {
    assert.equal(cal.today(now), '2026-12-02');
    const { m } = await diamondMember(s.base);
    const today = await book(m, '2026-12-02');
    assert.equal(today.status, 400);
    assert.equal(today.data.error, MSG);
    const past = await book(m, '2026-12-01');
    assert.equal(past.status, 400);
    assert.equal(past.data.error, MSG);
    const tom = await book(m, '2026-12-03');
    assert.equal(tom.status, 200);
    assert.ok(tom.data.booking_no);
  });
});

test('後端：台北 00:00 當天 400，明天 200', async () => {
  await withFrozen('2026-12-02T16:00:00.000Z', async (s, now) => {
    assert.equal(cal.today(now), '2026-12-03');
    const { m } = await diamondMember(s.base);
    const today = await book(m, '2026-12-03');
    assert.equal(today.status, 400);
    assert.equal(today.data.error, MSG);
    const yest = await book(m, '2026-12-02');
    assert.equal(yest.status, 400);
    const tom = await book(m, '2026-12-04');
    assert.equal(tom.status, 200);
  });
});

test('後端：UTC 與台北日期不同時（UTC 16:30＝台北 12/03）不可把 UTC 的「今天」當成可預約日', async () => {
  await withFrozen('2026-12-02T16:30:00.000Z', async (s, now) => {
    const utcYmd = new Date(now).toISOString().slice(0, 10);
    assert.equal(utcYmd, '2026-12-02');
    assert.equal(cal.today(now), '2026-12-03');
    const { m } = await diamondMember(s.base);
    assert.equal((await book(m, '2026-12-02')).status, 400);
    assert.equal((await book(m, '2026-12-03')).status, 400);
    assert.equal((await book(m, '2026-12-04')).status, 200);
  });
});

test('已存在的當天預約不會被刪，列表仍看得到，只是不能再新約當天', async () => {
  const Database = require('better-sqlite3');
  await withFrozen('2026-12-02T15:59:59.000Z', async (s) => {
    const { m, ad, id } = await diamondMember(s.base);
    const db = new Database(path.join(s.dir, 'test.sqlite'));
    db.prepare('INSERT INTO bookings (booking_no,user_id,type,category,date,slot,summary,status) VALUES (?,?,?,?,?,?,?,?)')
      .run('BKEXIST01', id, '電話諮詢', '其他', '2026-12-02', '13:00-13:30', '先前已建立的當天預約', 'pending');
    db.close();
    const list = await m.req('GET', '/api/bookings');
    assert.equal(list.status, 200);
    assert.ok(list.data.bookings.some(b => b.booking_no === 'BKEXIST01' && b.date === '2026-12-02' && b.status === 'pending'), '前台仍列出當天已存在預約');
    const adminList = await ad.req('GET', '/api/admin/bookings');
    assert.ok(adminList.data.bookings.some(b => b.booking_no === 'BKEXIST01' && b.date === '2026-12-02'), '後台仍列出當天已存在預約');
    const again = await book(m, '2026-12-02');
    assert.equal(again.status, 400);
    assert.equal(again.data.error, MSG);
    const after = await m.req('GET', '/api/bookings');
    assert.equal(after.data.bookings.filter(b => b.booking_no === 'BKEXIST01').length, 1);
    assert.equal(after.data.bookings.filter(b => b.date === '2026-12-02').length, 1, '沒有多出一筆當天新約，舊單仍在');
  });
});

test('前端靜態：使用 Intl + Asia/Taipei、min 為明天、選當天即提示原文、不刪已存在預約', () => {
  const bridge = fs.readFileSync(path.join(ROOT, 'public/js/bridge.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
  const calSrc = fs.readFileSync(path.join(ROOT, 'public/js/taipei-calendar.js'), 'utf8');
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(calSrc, /timeZone:\s*TZ/);
  assert.match(calSrc, /Asia\/Taipei/);
  assert.match(calSrc, /Intl\.DateTimeFormat/);
  assert.match(calSrc, /預約時間必須是明天之後，當天不能預約/);
  assert.match(html, /js\/taipei-calendar\.js/);
  assert.match(html, /id="bkDate"/);
  assert.match(html, /id="bkDateHint"/);
  assert.match(html, /最早可預約明天（依臺北時間）/);
  assert.match(bridge, /syncBookingDate/);
  assert.match(bridge, /addEventListener\('input'/);
  assert.match(bridge, /addEventListener\('change'/);
  assert.match(bridge, /el\.min\s*=\s*min/);
  assert.match(bridge, /fgjTaipeiCalendar/);
  assert.doesNotMatch(bridge, /Date\.now\(\)\s*\+\s*8\s*\*\s*3600e3/);
  assert.match(server, /taipeiCal\.isBookableDate/);
  assert.match(server, /taipeiCal\.MSG_TODAY/);
  assert.match(server, /已存在的當天預約不會在此刪除/);
  assert.match(bridge, /已存在的當天預約仍會列在「我的預約」，不刪、不隱藏/);
  assert.doesNotMatch(server, /請選擇明天以後的日期/);
  assert.doesNotMatch(bridge, /請選擇明天以後的日期/);
});
