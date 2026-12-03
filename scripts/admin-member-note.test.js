/* 後台會員管理「備註」欄：權限／CSRF／讀寫／長度／不覆蓋／一般會員看不到／XSS 逸出／migration。
   node --test scripts/admin-member-note.test.js
   全程本機暫存站與暫存資料庫；不連任何線上站。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const ROOT = path.join(__dirname, '..');
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';

class Client {
  constructor(base) { this.base = base; this.jar = {}; this.csrf = null; }
  cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body, { noCsrf = false } = {}) {
    const h = { Cookie: this.cookie() };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf && !noCsrf) h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(this.base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    (r.headers.getSetCookie?.() || []).forEach(c => { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/.test(c)) delete this.jar[k]; else this.jar[k] = v; });
    let data = null; const t = await r.text(); try { data = JSON.parse(t); } catch { data = t; }
    return { status: r.status, data };
  }
  async session() { const r = await this.req('GET', '/api/session'); this.csrf = r.data.csrfToken; return r.data; }
}
function freePort() {
  return new Promise((res, rej) => { const srv = require('net').createServer(); srv.once('error', rej); srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => res(p)); }); });
}
async function startServer({ dbFile, extraEnv = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-mnote-'));
  const port = await freePort();
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: dbFile || path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off', ...extraEnv };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT', 'MANUAL_PAY_INFO']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = { text: '' };
  srv.stdout.on('data', d => { logs.text += d; }); srv.stderr.on('data', d => { logs.text += d; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 80)); }
  return { base, dir, dbFile: env.DB_FILE, logs, stop: () => srv.kill() };
}
async function newMember(base, seq) {
  const m = new Client(base); await m.session();
  const email = `mnote${seq}@example.com`;
  const phone = '09200000' + String(seq).padStart(2, '0');
  const r = await m.req('POST', '/api/auth/register', { name: '備註測試' + seq, phone, email, identity: '房東', password: 'abc12345', password2: 'abc12345', agree: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  await m.session();
  return { m, email, phone, id: r.data.user.id, register: r.data };
}
async function adminClient(base) {
  const ad = new Client(base); await ad.session();
  assert.strictEqual((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200);
  await ad.session();
  return ad;
}
function leak(obj, secret) {
  const s = JSON.stringify(obj);
  return s.includes('admin_note') || (secret && s.includes(secret));
}

test('權限：未登入 401、會員 403、無 CSRF 403；管理員可讀寫備註', async () => {
  const s = await startServer();
  try {
    const mem = await newMember(s.base, 1);
    const ad = await adminClient(s.base);
    const listed = await ad.req('GET', '/api/admin/members');
    assert.strictEqual(listed.status, 200);
    const row = listed.data.members.find(x => x.id === mem.id);
    assert.ok(row);
    assert.strictEqual(row.admin_note, '');
    assert.ok(!('password_hash' in row));

    const anon = new Client(s.base); await anon.session();
    assert.strictEqual((await anon.req('GET', '/api/admin/members')).status, 401);
    assert.strictEqual((await anon.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 'x' })).status, 401);
    assert.strictEqual((await mem.m.req('GET', '/api/admin/members')).status, 403);
    assert.strictEqual((await mem.m.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 'hack' })).status, 403);
    assert.strictEqual((await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 'x' }, { noCsrf: true })).status, 403);

    const w = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: '包租公硬功夫學員；匯款 12345，2026-12-03 到帳，開通金牌年繳' });
    assert.strictEqual(w.status, 200, JSON.stringify(w.data));
    assert.strictEqual(w.data.admin_note, '包租公硬功夫學員；匯款 12345，2026-12-03 到帳，開通金牌年繳');
    const again = await ad.req('GET', '/api/admin/members');
    assert.strictEqual(again.data.members.find(x => x.id === mem.id).admin_note, '包租公硬功夫學員；匯款 12345，2026-12-03 到帳，開通金牌年繳');
  } finally { s.stop(); }
});

test('一般會員 API 絕不回傳 admin_note 或其內容（/api/me、/api/session、註冊、登入）', async () => {
  const s = await startServer();
  try {
    const mem = await newMember(s.base, 2);
    const secret = 'SECRET_NOTE_硬功夫_' + Date.now();
    const ad = await adminClient(s.base);
    assert.strictEqual((await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: secret })).status, 200);

    assert.ok(!leak(mem.register, secret), '註冊回應不含備註');
    const me = await mem.m.req('GET', '/api/me');
    assert.strictEqual(me.status, 200);
    assert.ok(!('admin_note' in me.data.user), '/api/me.user 沒有 admin_note 鍵');
    assert.ok(!leak(me.data, secret), '/api/me 不含備註內容');
    const sess = await mem.m.session();
    assert.ok(sess.user, '會員 session 有 user');
    assert.ok(!leak(sess, secret), '/api/session 不含備註');
    const login = new Client(s.base); await login.session();
    const lr = await login.req('POST', '/api/auth/login', { account: mem.email, password: 'abc12345' });
    assert.strictEqual(lr.status, 200);
    assert.ok(!leak(lr.data, secret), '登入回應不含備註');
  } finally { s.stop(); }
});

test('長度上限 500 字、會 trim、空字串可清除；未傳入備註時不覆蓋既有值；只改備註不改等級', async () => {
  const s = await startServer();
  try {
    const mem = await newMember(s.base, 3);
    const ad = await adminClient(s.base);
    assert.strictEqual((await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 'x'.repeat(501) })).status, 400);
    assert.strictEqual((await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id).admin_note, '');

    const ok500 = '金'.repeat(500);
    const w = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: ok500 });
    assert.strictEqual(w.status, 200);
    assert.strictEqual((await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id).admin_note, ok500);

    const tr = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: '  促銷方案進來  ' });
    assert.strictEqual(tr.status, 200);
    assert.strictEqual(tr.data.admin_note, '促銷方案進來');

    // 只調整等級／到期，不傳 admin_note → 備註保留
    const tier = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { tier: 'gold', tier_expires_at: '2099-12-31', status: 'active', reason: '測試開通' });
    assert.strictEqual(tier.status, 200);
    const after = (await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id);
    assert.strictEqual(after.admin_note, '促銷方案進來', '未傳備註時不得覆蓋');
    assert.strictEqual(after.tier, 'gold');

    // 只傳備註，不傳等級 → 等級維持、備註更新
    const only = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: '包租公硬功夫學員' });
    assert.strictEqual(only.status, 200);
    const after2 = (await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id);
    assert.strictEqual(after2.admin_note, '包租公硬功夫學員');
    assert.strictEqual(after2.tier, 'gold');
    assert.ok(String(after2.tier_expires_at).startsWith('2099-12-31'));

    const clr = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: '' });
    assert.strictEqual(clr.status, 200);
    assert.strictEqual((await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id).admin_note, '');
    assert.strictEqual((await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id).tier, 'gold');

    const bad = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 12345 });
    assert.strictEqual(bad.status, 400);
  } finally { s.stop(); }
});

test('寫入會留下 member.update 稽核；現有搜尋（姓名／Email／手機）不依備註篩選', async () => {
  const s = await startServer();
  try {
    const a = await newMember(s.base, 4);
    const b = await newMember(s.base, 5);
    const ad = await adminClient(s.base);
    assert.strictEqual((await ad.req('PATCH', `/api/admin/members/${a.id}`, { admin_note: '包租公硬功夫學員' })).status, 200);
    assert.strictEqual((await ad.req('PATCH', `/api/admin/members/${b.id}`, { admin_note: '其他備註' })).status, 200);

    const audit = await ad.req('GET', '/api/admin/audit');
    const hits = (audit.data.logs || audit.data || []).filter(l => l.action === 'member.update' && l.target === 'user:' + a.id);
    assert.ok(hits.length >= 1, '有 member.update 稽核');
    assert.ok(String(hits[0].detail).includes('包租公硬功夫學員'), '稽核細節含備註預覽');

    const byName = await ad.req('GET', '/api/admin/members?q=' + encodeURIComponent('備註測試4'));
    assert.strictEqual(byName.status, 200);
    assert.ok(byName.data.members.some(x => x.id === a.id));
    assert.ok(!byName.data.members.some(x => x.id === b.id));

    // 這次不做「依備註關鍵字搜尋」：既有 q 仍只找姓名／Email／手機
    const byNote = await ad.req('GET', '/api/admin/members?q=' + encodeURIComponent('硬功夫'));
    assert.strictEqual(byNote.status, 200);
    assert.ok(!byNote.data.members.some(x => x.id === a.id), '搜尋欄不依備註關鍵字篩選（本次刻意維持自由文字、不加篩選）');
  } finally { s.stop(); }
});

test('XSS：備註以純文字儲存，後台列表與編輯表單一律逸出', async () => {
  const PAY = '<img src=x onerror=alert(1)>\'"><script>alert(2)</script>';
  const s = await startServer();
  try {
    const mem = await newMember(s.base, 6);
    const ad = await adminClient(s.base);
    const w = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: PAY });
    assert.strictEqual(w.status, 200);
    assert.strictEqual((await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === mem.id).admin_note, PAY, '伺服器以 JSON 原樣保存');
    const me = await mem.m.req('GET', '/api/me');
    assert.ok(!JSON.stringify(me.data).includes(PAY), '會員 API 看不到 XSS 備註');

    const danger = /^<(img|script|svg|iframe|object|embed)\b|\son[a-z]+\s*=/i;
    const strip = html => String(html).replace(/="[^"]*"/g, '=""');
    const tagsOf = html => strip(html).match(/<[a-zA-Z][^>]*>/g) || [];
    const raw = html => tagsOf(html).some(t => danger.test(t));

    const adminJs = fs.readFileSync(path.join(ROOT, 'views/admin/admin.js'), 'utf8');
    const aels = {}; const ael = id => aels[id] || (aels[id] = { id, innerHTML: '', textContent: '', value: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {} });
    const handlers = [];
    const members = (await ad.req('GET', '/api/admin/members')).data;
    const fakeFetch = async url => {
      const u = String(url);
      const body = u.endsWith('/api/session') ? { csrfToken: 'x' } : u.includes('/api/admin/members') ? members : u.endsWith('/api/admin/me') ? { name: 'a', email: 'a@b' } : {};
      return { ok: true, status: 200, json: async () => body };
    };
    const actx = vm.createContext({ document: { getElementById: ael, querySelectorAll: () => [], addEventListener: (t, h) => { if (t === 'click') handlers.push(h); }, createElement: () => ({}) }, fetch: fakeFetch, window: {}, location: {}, alert() {}, confirm: () => true, URLSearchParams, Intl, console });
    vm.runInContext(adminJs, actx);
    await new Promise(r => setTimeout(r, 50));
    const click = async t => { for (const h of handlers) h({ target: { closest: () => t } }); await new Promise(r => setTimeout(r, 50)); };
    await click({ dataset: { sec: 'members' }, id: '' });
    const list = aels.mlist.innerHTML;
    assert.ok(list.includes('&lt;img') && list.includes('&lt;script'), '列表有逸出後的備註文字');
    assert.ok(!raw(list), '列表沒有可執行標籤：' + list.slice(0, 300));
    const idx = String(members.members.findIndex(x => x.id === mem.id));
    await click({ dataset: { act: 'mnote', i: idx }, id: '' });
    const form = aels.md.innerHTML;
    assert.ok(form.includes('&lt;img') && form.includes('&lt;script'), '編輯備註表單有逸出後的文字');
    assert.ok(!raw(form), '編輯表單沒有可執行標籤：' + form.slice(0, 300));
    assert.ok(form.includes('maxlength="500"'), '表單有 500 字上限');
  } finally { s.stop(); }
});

test('既有資料庫（沒有 admin_note 欄位）啟動 migration 成功，不丟資料；重啟不重置；備註功能可用', async () => {
  const s = await startServer();
  let dbFile, memberId, hash, tier;
  try {
    const A = await newMember(s.base, 7);
    memberId = A.id; dbFile = s.dbFile;
    const ad = await adminClient(s.base);
    await ad.req('PATCH', `/api/admin/members/${A.id}`, { tier: 'gold', tier_expires_at: '2099-12-31' });
    const d0 = new Database(dbFile, { readonly: true });
    const u0 = d0.prepare('SELECT * FROM users WHERE id=?').get(A.id);
    hash = u0.password_hash; tier = u0.tier;
    d0.close();
  } finally { s.stop(); }
  await new Promise(r => setTimeout(r, 400));
  let d = new Database(dbFile);
  d.pragma('wal_checkpoint(TRUNCATE)');
  d.exec('ALTER TABLE users DROP COLUMN admin_note');
  assert.ok(!d.pragma('table_info(users)').some(c => c.name === 'admin_note'), '模擬舊版 schema（無備註欄）');
  const countsBefore = { users: d.prepare('SELECT COUNT(*) c FROM users').get().c, audit: d.prepare('SELECT COUNT(*) c FROM audit_log').get().c };
  d.close();

  const s2 = await startServer({ dbFile });
  try {
    const d2 = new Database(dbFile, { readonly: true });
    assert.ok(d2.pragma('table_info(users)').some(c => c.name === 'admin_note'), '啟動後欄位已補上');
    const u = d2.prepare('SELECT * FROM users WHERE id=?').get(memberId);
    assert.strictEqual(u.admin_note, '', '既有會員備註預設空字串');
    assert.strictEqual(u.password_hash, hash, '既有密碼雜湊不變');
    assert.strictEqual(u.tier, tier, '既有等級資料不變');
    assert.ok(d2.prepare('SELECT COUNT(*) c FROM users').get().c >= countsBefore.users, '會員數未減少');
    assert.ok(d2.prepare('SELECT COUNT(*) c FROM audit_log').get().c >= countsBefore.audit, '稽核紀錄未減少');
    d2.close();
    const ad = await adminClient(s2.base);
    const w = await ad.req('PATCH', `/api/admin/members/${memberId}`, { admin_note: 'migration 後可寫' });
    assert.strictEqual(w.status, 200, 'migration 後備註可寫');
    assert.strictEqual((await ad.req('GET', '/api/admin/members')).data.members.find(x => x.id === memberId).admin_note, 'migration 後可寫');
  } finally { s2.stop(); }
  await new Promise(r => setTimeout(r, 400));
  const s3 = await startServer({ dbFile });
  try {
    const d3 = new Database(dbFile, { readonly: true });
    assert.strictEqual(d3.prepare('SELECT admin_note FROM users WHERE id=?').get(memberId).admin_note, 'migration 後可寫', '重啟後備註保留');
    d3.close();
    assert.ok(!/error|Error/.test(s3.logs.text), '重啟無錯誤：' + s3.logs.text.slice(0, 300));
  } finally { s3.stop(); }
});
