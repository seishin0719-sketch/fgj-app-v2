/* G7：高階未到期時，不可開通／建立較低等級訂單（不縮短到期日）。node --test scripts/g7-expiry.test.js
   全程本機暫存站與暫存資料庫；不連任何線上站。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';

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
async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-g7-'));
  const port = 5300 + Math.floor(Math.random() * 600);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT', 'MANUAL_PAY_INFO']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 80)); }
  return { base, stop: () => srv.kill() };
}
let seq = 0;
async function newMember(base) {
  const m = new Client(base); await m.session(); seq++;
  const r = await m.req('POST', '/api/auth/register', { name: '測試會員', phone: '09200000' + String(seq).padStart(2, '0'), email: `g7m${seq}@example.com`, identity: '房東', password: 'abc12345', password2: 'abc12345', agree: true });
  assert.strictEqual(r.status, 200); await m.session();
  const me = (await m.req('GET', '/api/me')).data.user;
  return { m, id: null, email: `g7m${seq}@example.com`, me };
}
async function admin(base) {
  const ad = new Client(base); await ad.session();
  assert.strictEqual((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200); await ad.session();
  return ad;
}
const dayStr = (n) => new Date(Date.now() + n * 86400e3 + 8 * 3600e3).toISOString().slice(0, 10);
async function memberId(ad, email) {
  const r = await ad.req('GET', '/api/admin/members');
  if (email) {
    const m = r.data.members.find(x => x.email === email);
    if (!m) throw new Error('找不到會員 ' + email);
    return m.id;
  }
  return r.data.members.sort((a, b) => b.id - a.id)[0].id;
}
async function setTier(ad, id, tier, days) { return ad.req('PATCH', `/api/admin/members/${id}`, { tier, tier_expires_at: dayStr(days), reason: '測試設定' }); }
async function orderId(ad, orderNo) { return (await ad.req('GET', '/api/admin/orders')).data.orders.find(o => o.order_no === orderNo).id; }

test('G7：鑽石未到期時，不可建立金牌訂單（409），等級與到期日不變', async () => {
  const s = await startServer();
  try {
    const { m } = await newMember(s.base); const ad = await admin(s.base);
    const id = await memberId(ad, null);
    await setTier(ad, id, 'diamond', 400);
    const before = (await m.req('GET', '/api/me')).data.user;
    assert.strictEqual(before.tier, 'diamond');
    const r = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(r.status, 409);
    assert.match(r.data.error, /較高等級/);
    const after = (await m.req('GET', '/api/me')).data.user;
    assert.strictEqual(after.tier, 'diamond'); assert.strictEqual(after.tierExpiresAt, before.tierExpiresAt);
    assert.strictEqual((await m.req('GET', '/api/me')).data.orders.length, 0, '沒有建立訂單');
  } finally { s.stop(); }
});

test('G7：已存在的金牌待付款單，會員已升鑽石後人工對帳 → 409、訂單維持待付款、鑽石等級與到期日不變', async () => {
  const s = await startServer();
  try {
    const { m } = await newMember(s.base); const ad = await admin(s.base);
    const id = await memberId(ad, null);
    const o = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(o.status, 200);
    await setTier(ad, id, 'diamond', 400);
    const before = (await m.req('GET', '/api/me')).data.user;
    const oid = await orderId(ad, o.data.order.order_no);
    const r = await ad.req('POST', `/api/admin/orders/${oid}/mark-paid`, { note: '轉帳 末五碼00000 測試' });
    assert.strictEqual(r.status, 409);
    assert.match(r.data.error, /較高等級/);
    const me = (await m.req('GET', '/api/me')).data;
    assert.strictEqual(me.user.tier, 'diamond'); assert.strictEqual(me.user.tierExpiresAt, before.tierExpiresAt, '到期日未被縮短');
    assert.strictEqual(me.orders[0].status, 'pending', '訂單維持待付款');
    const logs = (await ad.req('GET', '/api/admin/audit')).data.logs;
    assert.ok(!logs.some(l => l.action === 'order.mark_paid_manual'), '沒有寫入已開通紀錄');
    // 管理員可取消該訂單
    assert.strictEqual((await ad.req('POST', `/api/admin/orders/${oid}/cancel`)).status, 200);
  } finally { s.stop(); }
});

test('回歸：鑽石買鑽石＝從原到期日接續；金牌買金牌＝接續；金牌買鑽石＝升級從現在起算；已過期鑽石買金牌＝正常開通金牌', async () => {
  const s = await startServer();
  try {
    const ad = await admin(s.base);
    // 鑽石續鑽石
    let { m } = await newMember(s.base); let id = await memberId(ad, null);
    await setTier(ad, id, 'diamond', 30);
    const d0 = (await m.req('GET', '/api/me')).data.user.tierExpiresAt;
    let o = await m.req('POST', '/api/orders', { plan: 'diamond', cycle: 'monthly' });
    assert.strictEqual((await ad.req('POST', `/api/admin/orders/${await orderId(ad, o.data.order.order_no)}/mark-paid`, { note: '測試續約' })).status, 200);
    let u = (await m.req('GET', '/api/me')).data.user;
    assert.strictEqual(u.tier, 'diamond');
    assert.ok(Date.parse(u.tierExpiresAt.replace(' ', 'T') + 'Z') > Date.parse(String(d0).replace(' ', 'T') + (/Z|\+/.test(d0) ? '' : 'Z')) + 27 * 86400e3, '從原到期日往後加一個月');
    // 金牌續金牌
    ({ m } = await newMember(s.base)); id = await memberId(ad, null);
    await setTier(ad, id, 'gold', 30);
    const g0 = (await m.req('GET', '/api/me')).data.user.tierExpiresAt;
    o = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual((await ad.req('POST', `/api/admin/orders/${await orderId(ad, o.data.order.order_no)}/mark-paid`, { note: '測試續約' })).status, 200);
    u = (await m.req('GET', '/api/me')).data.user;
    assert.strictEqual(u.tier, 'gold');
    assert.ok(Date.parse(u.tierExpiresAt.replace(' ', 'T') + 'Z') > Date.parse(String(g0).replace(' ', 'T') + (/Z|\+/.test(g0) ? '' : 'Z')) + 27 * 86400e3);
    // 金牌買鑽石
    o = await m.req('POST', '/api/orders', { plan: 'diamond', cycle: 'yearly' });
    assert.strictEqual(o.status, 200);
    assert.strictEqual((await ad.req('POST', `/api/admin/orders/${await orderId(ad, o.data.order.order_no)}/mark-paid`, { note: '測試升級' })).status, 200);
    assert.strictEqual((await m.req('GET', '/api/me')).data.user.tier, 'diamond');
    // 已過期鑽石（等級欄仍是 diamond、到期日已過）買金牌 → 正常開通
    ({ m } = await newMember(s.base)); id = await memberId(ad, null);
    await ad.req('PATCH', `/api/admin/members/${id}`, { tier: 'diamond', tier_expires_at: dayStr(-5), reason: '測試已過期' });
    assert.strictEqual((await m.req('GET', '/api/me')).data.user.tier, 'free');
    o = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(o.status, 200);
    assert.strictEqual((await ad.req('POST', `/api/admin/orders/${await orderId(ad, o.data.order.order_no)}/mark-paid`, { note: '測試' })).status, 200);
    assert.strictEqual((await m.req('GET', '/api/me')).data.user.tier, 'gold');
  } finally { s.stop(); }
});
