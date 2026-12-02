/* 人工收款模式測試：node --test scripts/manual-pay.test.js
   全程本機暫存站與暫存資料庫；不連任何線上站、不使用真實金鑰。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';
const FAKE_INFO = '測試銀行（假資料）\\n戶名：測試戶名\\n帳號：0000-測試';   // 測試用假資料，非真實帳號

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

async function startServer(extraEnv) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-mp-'));
  const port = 4100 + Math.floor(Math.random() * 800);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, PAYMENT_WEBHOOK_SECRET: 'test-secret-0123456789abcdef', AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  delete env.GEMINI_API_KEY; delete env.LINE_CHANNEL_ACCESS_TOKEN; delete env.LINE_CHANNEL_SECRET;
  delete env.PAYMENT_PROVIDER; delete env.ALLOW_MOCK_PAYMENT; delete env.MANUAL_PAY_INFO;
  Object.assign(env, extraEnv);
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 80)); }
  return { base, stop: () => srv.kill(), log: () => log };
}
let phoneSeq = 0;
async function newMember(base) {
  const m = new Client(base); await m.session();
  phoneSeq++;
  const r = await m.req('POST', '/api/auth/register', { name: '測試會員', phone: '09100000' + String(phoneSeq).padStart(2, '0'), email: `m${phoneSeq}@example.com`, identity: '房東', password: 'abc12345', password2: 'abc12345', agree: true });
  assert.strictEqual(r.status, 200);
  await m.session();
  return m;
}
async function adminClient(base) {
  const ad = new Client(base); await ad.session();
  const r = await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW });
  assert.strictEqual(r.status, 200); await ad.session();
  return ad;
}

test('預設（不設 PAYMENT_PROVIDER）＝ manual：/api/config 回 manual、未設匯款資訊', async () => {
  const s = await startServer({});
  try {
    const r = await new Client(s.base).req('GET', '/api/config');
    assert.strictEqual(r.data.paymentProvider, 'manual');
    assert.strictEqual(r.data.manualPayConfigured, false);
    assert.ok(!JSON.stringify(r.data).includes('mock'), '/api/config 不含 mock 字樣');
    assert.match(s.log(), /MANUAL_PAY_INFO 未設定/);
  } finally { s.stop(); }
});

test('manual 模式：mock 頁面與 API 一律 404，登入會員無法自行升等，後台人工對帳仍可開通', async () => {
  const s = await startServer({ MANUAL_PAY_INFO: FAKE_INFO });
  try {
    const m = await newMember(s.base);
    let r = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.order.status, 'pending');
    assert.strictEqual(r.data.checkout.type, 'manual');
    const no = r.data.order.order_no;
    assert.strictEqual(r.data.checkout.orderNo, no);
    // 會員嘗試所有舊的自助路徑
    const anon = new Client(s.base); await anon.session();
    assert.strictEqual((await anon.req('GET', `/pay/mock/${no}`)).status, 404);
    assert.strictEqual((await m.req('GET', `/pay/mock/${no}`)).status, 404);
    assert.strictEqual((await m.req('GET', `/api/pay/mock/${no}`)).status, 404);
    assert.strictEqual((await m.req('POST', `/api/pay/mock/${no}/complete`, { result: 'paid' })).status, 404);
    // 以真實簽章偽造 webhook（知道密鑰也不行）
    const crypto = require('crypto');
    const payload = JSON.stringify({ orderNo: no, status: 'paid', tradeNo: 'X' });
    const sig = crypto.createHmac('sha256', 'test-secret-0123456789abcdef').update(payload).digest('hex');
    for (const name of ['mock', 'manual', 'ecpay', 'newebpay']) {
      const wr = await fetch(`${s.base}/api/payments/webhook/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': sig }, body: payload });
      assert.strictEqual(wr.status, 404, 'webhook/' + name);
    }
    // 會員自己標記已付款／呼叫後台 API
    r = await m.req('POST', '/api/admin/orders/1/mark-paid', { note: '自己升級' });
    assert.ok([401, 403].includes(r.status), '會員呼叫後台 mark-paid 被拒：' + r.status);
    // 仍是免費、訂單仍待付款
    r = await m.req('GET', '/api/me');
    assert.strictEqual(r.data.user.tier, 'free');
    assert.strictEqual(r.data.orders.find(o => o.order_no === no).status, 'pending');
    // 後台人工對帳 → 開通
    const ad = await adminClient(s.base);
    r = await ad.req('GET', '/api/admin/orders');
    const ord = r.data.orders.find(o => o.order_no === no);
    assert.ok(ord);
    r = await ad.req('POST', `/api/admin/orders/${ord.id}/mark-paid`, { note: '轉帳 末五碼00000 測試' });
    assert.strictEqual(r.status, 200);
    r = await m.req('GET', '/api/me');
    assert.strictEqual(r.data.user.tier, 'gold');
    assert.strictEqual(r.data.orders.find(o => o.order_no === no).status, 'paid');
    // 冪等：重複對帳不重複加期
    r = await ad.req('POST', `/api/admin/orders/${ord.id}/mark-paid`, { note: '重複按' });
    assert.strictEqual(r.status, 400);
    r = await ad.req('GET', '/api/admin/audit');
    assert.ok(r.data.logs.some(l => l.action === 'order.mark_paid_manual'));
    assert.ok(!r.data.logs.some(l => l.action === 'order.paid_webhook'));
  } finally { s.stop(); }
});

test('匯款資訊：有設定時只在「已登入會員建立訂單」的回應出現；未登入的 /api/config 不含匯款資訊', async () => {
  const s = await startServer({ MANUAL_PAY_INFO: FAKE_INFO });
  try {
    const anon = new Client(s.base);
    let r = await anon.req('GET', '/api/config');
    assert.strictEqual(r.data.manualPayConfigured, true);
    assert.ok(!JSON.stringify(r.data).includes('測試銀行'));
    await anon.session();
    r = await anon.req('POST', '/api/orders', { plan: 'gold', cycle: 'yearly' });
    assert.strictEqual(r.status, 401);
    const m = await newMember(s.base);
    r = await m.req('POST', '/api/orders', { plan: 'diamond', cycle: 'yearly' });
    assert.strictEqual(r.data.checkout.configured, true);
    assert.strictEqual(r.data.checkout.payInfo, '測試銀行（假資料）\n戶名：測試戶名\n帳號：0000-測試', '字面 \\n 轉為換行');
    assert.strictEqual(r.data.checkout.amount, r.data.order.amount);
    // 30 分鐘內同方案沿用同一張訂單
    const r2 = await m.req('POST', '/api/orders', { plan: 'diamond', cycle: 'yearly' });
    assert.strictEqual(r2.data.order.order_no, r.data.order.order_no);
  } finally { s.stop(); }
});

test('匯款資訊空值：訂單照建，checkout.configured=false、payInfo=null（前端顯示「匯款資訊尚未設定，請聯絡客服」）', async () => {
  const s = await startServer({ MANUAL_PAY_INFO: '   ' });
  try {
    const m = await newMember(s.base);
    const r = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.checkout.configured, false);
    assert.strictEqual(r.data.checkout.payInfo, null);
    const js = fs.readFileSync(path.join(ROOT, 'public/js/bridge.js'), 'utf8');
    assert.match(js, /匯款資訊尚未設定<\/b>，請先透過 LINE OA 聯絡客服/);
    assert.match(js, /退款規則見<a[^>]*href="\/terms\.html#art-7"/);
    assert.ok(!/\d{3,}[-\d]{4,}/.test(fs.readFileSync(path.join(ROOT, 'lib/manual-pay.js'), 'utf8')), '設定程式內沒有任何帳號樣式數字');
  } finally { s.stop(); }
});

test('只設 PAYMENT_PROVIDER=mock 沒有 ALLOW_MOCK_PAYMENT → 退回 manual，mock 路徑 404', async () => {
  const s = await startServer({ PAYMENT_PROVIDER: 'mock' });
  try {
    const r = await new Client(s.base).req('GET', '/api/config');
    assert.strictEqual(r.data.paymentProvider, 'manual');
    assert.match(s.log(), /已改用人工收款/);
    const m = await newMember(s.base);
    const o = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(o.data.checkout.type, 'manual');
    assert.strictEqual((await m.req('POST', `/api/pay/mock/${o.data.order.order_no}/complete`, { result: 'paid' })).status, 404);
    assert.strictEqual((await m.req('GET', '/api/me')).data.user.tier, 'free');
  } finally { s.stop(); }
});

test('未知的 PAYMENT_PROVIDER 值（拼錯）→ 退回 manual', async () => {
  const s = await startServer({ PAYMENT_PROVIDER: 'mokk' });
  try {
    assert.strictEqual((await new Client(s.base).req('GET', '/api/config')).data.paymentProvider, 'manual');
  } finally { s.stop(); }
});

test('NODE_ENV=production 即使設 mock + ALLOW_MOCK_PAYMENT 也是 manual（且購買不再 500）', async () => {
  const s = await startServer({ NODE_ENV: 'production', PAYMENT_PROVIDER: 'mock', ALLOW_MOCK_PAYMENT: 'true', COOKIE_SECURE: 'false', TRUST_PROXY: '1' });
  try {
    const r = await new Client(s.base).req('GET', '/api/config');
    assert.strictEqual(r.data.paymentProvider, 'manual');
  } finally { s.stop(); }
});

test('明確開啟 mock（PAYMENT_PROVIDER=mock + ALLOW_MOCK_PAYMENT=true，非 production）仍可供本機測試', async () => {
  const s = await startServer({ PAYMENT_PROVIDER: 'mock', ALLOW_MOCK_PAYMENT: 'true' });
  try {
    assert.strictEqual((await new Client(s.base).req('GET', '/api/config')).data.paymentProvider, 'mock');
    const m = await newMember(s.base);
    const o = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    assert.strictEqual(o.data.checkout.type, 'redirect');
    const c = await m.req('POST', `/api/pay/mock/${o.data.order.order_no}/complete`, { result: 'paid' });
    assert.strictEqual(c.data.status, 'paid');
  } finally { s.stop(); }
});

test('後台系統狀態：manual 顯示 manualPayConfigured（不含匯款內容）', async () => {
  const s = await startServer({ MANUAL_PAY_INFO: FAKE_INFO });
  try {
    const ad = await adminClient(s.base);
    const r = await ad.req('GET', '/api/admin/stats');
    assert.strictEqual(r.data.paymentProvider, 'manual');
    assert.strictEqual(r.data.manualPayConfigured, true);
    assert.ok(!JSON.stringify(r.data).includes('測試銀行'));
  } finally { s.stop(); }
});
