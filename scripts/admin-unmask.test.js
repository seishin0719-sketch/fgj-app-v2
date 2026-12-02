/* 後台會員管理 Email／手機改明文；進入列表留 member.list_pii 稽核。
   node --test scripts/admin-unmask.test.js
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-unmask-'));
  const port = 5400 + Math.floor(Math.random() * 600);
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT', 'MANUAL_PAY_INFO']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 80)); }
  return { base, dir, stop: () => srv.kill() };
}
async function newMember(base, seq) {
  const m = new Client(base); await m.session();
  const email = `unmask${seq}@example.com`;
  const phone = '09100000' + String(seq).padStart(2, '0');
  const r = await m.req('POST', '/api/auth/register', { name: '明文測試' + seq, phone, email, identity: '房東', password: 'abc12345', password2: 'abc12345', agree: true });
  assert.strictEqual(r.status, 200);
  await m.session();
  return { m, email, phone, user: r.data.user };
}
async function admin(base) {
  const ad = new Client(base); await msession(ad);
  assert.strictEqual((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200);
  await msession(ad);
  return ad;
}
async function msession(c) { await c.session(); }

test('後台會員列表回傳完整 Email／手機，不含密碼雜湊；進入列表寫 member.list_pii（細節不含個資本文）', async () => {
  const s = await startServer();
  try {
    const { m, email, phone, user } = await newMember(s.base, 1);
    assert.notStrictEqual(user.email, email, '會員註冊／前台回傳仍遮罩 Email');
    assert.ok(String(user.phone).includes('*'), '會員註冊／前台回傳仍遮罩手機');
    const me = (await m.req('GET', '/api/me')).data.user;
    assert.notStrictEqual(me.email, email);
    assert.ok(String(me.phone).includes('*'));

    const ad = await admin(s.base);
    const r = await ad.req('GET', '/api/admin/members');
    assert.strictEqual(r.status, 200);
    const mem = r.data.members.find(x => x.email === email);
    assert.ok(mem, '列表可以用完整 Email 找到會員');
    assert.strictEqual(mem.phone, phone);
    assert.ok(!('password_hash' in mem));
    assert.ok(!String(mem.email).includes('*'));
    assert.ok(!String(mem.phone).includes('*'));

    const logs = (await ad.req('GET', '/api/admin/audit')).data.logs;
    const listLogs = logs.filter(l => l.action === 'member.list_pii');
    assert.ok(listLogs.length >= 1, '應有進入會員列表的稽核');
    const d = JSON.parse(listLogs[0].detail);
    assert.strictEqual(typeof d.count, 'number');
    assert.ok(!JSON.stringify(d).includes(email), 'list_pii 細節不寫入 Email 本文');
    assert.ok(!JSON.stringify(d).includes(phone), 'list_pii 細節不寫入手機本文');
  } finally { s.stop(); }
});

test('搜尋會員會再寫一筆 list_pii，篩選條件記在細節；單筆 reveal API 仍可用並寫 member.reveal_pii', async () => {
  const s = await startServer();
  try {
    const a = await newMember(s.base, 1);
    const b = await newMember(s.base, 2);
    const ad = await admin(s.base);
    const listed = await ad.req('GET', '/api/admin/members?q=' + encodeURIComponent(a.email));
    assert.strictEqual(listed.status, 200);
    assert.strictEqual(listed.data.members.length, 1);
    assert.strictEqual(listed.data.members[0].email, a.email);
    assert.strictEqual(listed.data.members[0].phone, a.phone);
    assert.ok(!listed.data.members.some(x => x.email === b.email));

    const logs = (await ad.req('GET', '/api/admin/audit')).data.logs;
    const searchLog = logs.find(l => l.action === 'member.list_pii' && String(l.detail || '').includes(a.email));
    assert.ok(searchLog, '搜尋用的關鍵字會記在 list_pii 細節（管理員自己輸入的查詢）');
    const d = JSON.parse(searchLog.detail);
    assert.strictEqual(d.q, a.email);
    assert.strictEqual(d.count, 1);

    const rev = await ad.req('POST', `/api/admin/members/${listed.data.members[0].id}/reveal`, { reason: '客服核對' });
    assert.strictEqual(rev.status, 200);
    assert.strictEqual(rev.data.email, a.email);
    assert.strictEqual(rev.data.phone, a.phone);
    const after = (await ad.req('GET', '/api/admin/audit')).data.logs;
    assert.ok(after.some(l => l.action === 'member.reveal_pii' && l.target === 'user:' + listed.data.members[0].id));
  } finally { s.stop(); }
});

test('未登入與會員帳號都不能取得後台會員列表；後台頁拿掉「查看完整」按鈕', async () => {
  const s = await startServer();
  try {
    await newMember(s.base, 1);
    const anon = new Client(s.base); await anon.session();
    assert.strictEqual((await anon.req('GET', '/api/admin/members')).status, 401);

    const { m } = await newMember(s.base, 2);
    const asMember = await m.req('GET', '/api/admin/members');
    assert.ok(asMember.status === 401 || asMember.status === 403, '會員不可看後台列表');

    const js = fs.readFileSync(path.join(ROOT, 'views/admin/admin.js'), 'utf8');
    assert.ok(!js.includes('查看完整'), '後台前端已移除「查看完整」按鈕');
    assert.ok(!js.includes('data-act="mreveal"') && !js.includes('mreveal:'), '後台前端已移除 mreveal 操作');
    assert.ok(js.includes('進入或搜尋本頁會留下操作紀錄'), '後台前端改為提示進入本頁會留紀錄');
    assert.ok(!js.includes('Email 與手機預設遮罩'));
  } finally { s.stop(); }
});
