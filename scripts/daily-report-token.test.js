'use strict';
/* 日報專用寫入金鑰（DAILY_REPORT_WRITE_TOKEN）：POST /api/admin/daily-reports 帶 Authorization: Bearer <token>
   node --test scripts/daily-report-token.test.js
   全程本機暫存站（系統分配 port）＋暫存資料庫；不連任何線上站。
   測試用金鑰為測試內隨機產生的假值，不會印出。 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const ROOT = path.join(__dirname, '..');
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';

class Client {
  constructor(base) { this.base = base; this.jar = {}; this.csrf = null; }
  cookie() { return Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; '); }
  async req(method, url, body, { noCsrf = false, headers = {}, useCookies = true } = {}) {
    const h = { ...headers };
    if (useCookies) h.Cookie = this.cookie();
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf && !noCsrf) h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(this.base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const setCookies = r.headers.getSetCookie?.() || [];
    if (useCookies) setCookies.forEach(c => { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/.test(c)) delete this.jar[k]; else this.jar[k] = v; });
    let data = null; const t = await r.text(); try { data = JSON.parse(t); } catch { data = t; }
    return { status: r.status, data, setCookies };
  }
  async session() { const r = await this.req('GET', '/api/session'); this.csrf = r.data.csrfToken; return r.data; }
}
function freePort() {
  return new Promise((res, rej) => { const srv = require('net').createServer(); srv.once('error', rej); srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => res(p)); }); });
}
async function startServer({ token } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-dtoken-'));
  const port = await freePort();
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT', 'MANUAL_PAY_INFO', 'DAILY_REPORT_WRITE_TOKEN']) delete env[k];
  if (token !== undefined) env.DAILY_REPORT_WRITE_TOKEN = token;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = { text: '' };
  srv.stdout.on('data', d => { logs.text += d; }); srv.stderr.on('data', d => { logs.text += d; });
  const base = 'http://127.0.0.1:' + port;
  let up = false;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) { up = true; break; } } catch {} await new Promise(r => setTimeout(r, 80)); }
  if (!up) { srv.kill(); throw new Error('測試伺服器未啟動'); }
  return { base, dir, dbFile: env.DB_FILE, logs, stop: () => srv.kill() };
}
async function adminClient(base) {
  const ad = new Client(base); await ad.session();
  assert.strictEqual((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200);
  await ad.session();
  return ad;
}
const fakeToken = () => crypto.randomBytes(32).toString('base64url');
const bearer = t => ({ Authorization: 'Bearer ' + t });
let seq = 0;
function report(extra = {}) {
  seq++;
  return { title: '測試日報 ' + seq, summary: '摘要', body: '內文', source_name: '測試來源', source_url: 'https://example.com/news/' + seq, category: '新聞', published_at: '2026-12-08T08:00', status: 'published', ...extra };
}
function dbRows(dbFile, sql, ...args) { const db = new Database(dbFile, { readonly: true }); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
const countReports = dbFile => dbRows(dbFile, 'SELECT COUNT(*) c FROM daily_reports')[0].c;
const sessionsSnapshot = dbFile => JSON.stringify(dbRows(dbFile, 'SELECT id_hash,user_id,csrf,expires_at FROM sessions ORDER BY id_hash'));

test('未設 DAILY_REPORT_WRITE_TOKEN：帶任何 Bearer 都 401，且不寫入', async () => {
  const s = await startServer();
  try {
    const c = new Client(s.base);
    for (const t of [fakeToken(), '', 'x']) {
      const r = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(t), useCookies: false });
      assert.strictEqual(r.status, 401);
      assert.strictEqual(r.setCookies.length, 0, '不應回 Set-Cookie');
    }
    assert.strictEqual(countReports(s.dbFile), 0);
  } finally { s.stop(); }
});

test('DAILY_REPORT_WRITE_TOKEN 為空字串：Bearer 401', async () => {
  const s = await startServer({ token: '' });
  try {
    const c = new Client(s.base);
    const r = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(fakeToken()), useCookies: false });
    assert.strictEqual(r.status, 401);
    const r2 = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(''), useCookies: false });
    assert.strictEqual(r2.status, 401);
    assert.strictEqual(countReports(s.dbFile), 0);
  } finally { s.stop(); }
});

test('已設金鑰：錯 token 401；前綴／加長／大小寫不同都 401', async () => {
  const token = fakeToken();
  const s = await startServer({ token });
  try {
    const c = new Client(s.base);
    const wrongs = [fakeToken(), token.slice(0, -1), token + 'x', token.toUpperCase() === token ? token.toLowerCase() + 'A' : token.toUpperCase(), ''];
    for (const w of wrongs) {
      const r = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(w), useCookies: false });
      assert.strictEqual(r.status, 401, '錯 token 應 401');
      assert.strictEqual(r.setCookies.length, 0);
    }
    // 非 Bearer 格式（例如 Basic）不算帶 Bearer：走原本路徑 → 未登入 401
    const basic = await c.req('POST', '/api/admin/daily-reports', report(), { headers: { Authorization: 'Basic ' + Buffer.from('a:b').toString('base64') }, useCookies: false });
    // 原本路徑：未登入的 POST 會先被 CSRF 擋（403），與未帶任何 Authorization 的結果相同
    const none = await c.req('POST', '/api/admin/daily-reports', report(), { useCookies: false });
    assert.ok([401, 403].includes(basic.status));
    assert.strictEqual(basic.status, none.status, '非 Bearer 的 Authorization 不改變原本路徑');
    assert.strictEqual(countReports(s.dbFile), 0);
  } finally { s.stop(); }
});

test('已設金鑰：對的 token 直接新增（status=published），不需登入、不需 CSRF、不回 Set-Cookie、不建立 session；稽核標 daily-report-token 且不含金鑰', async () => {
  const token = fakeToken();
  const s = await startServer({ token });
  try {
    const c = new Client(s.base);
    const before = sessionsSnapshot(s.dbFile);
    const r = await c.req('POST', '/api/admin/daily-reports', report({ status: 'published', published_at: '2026-12-08T08:00' }), { headers: { ...bearer(token), Origin: 'https://example.org' }, useCookies: false });
    assert.ok(r.status === 200 || r.status === 201, 'status=' + r.status);
    assert.ok(r.data && r.data.id, '回應應含 id');
    assert.strictEqual(r.setCookies.length, 0, '不應回 Set-Cookie');
    const rows = dbRows(s.dbFile, 'SELECT * FROM daily_reports WHERE id=?', r.data.id);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].status, 'published');
    assert.strictEqual(rows[0].published_at, '2026-12-08 00:00:00');
    assert.strictEqual(sessionsSnapshot(s.dbFile), before, '不應建立任何 session');

    const lower = await c.req('POST', '/api/admin/daily-reports', report({ status: 'draft' }), { headers: { authorization: 'bearer ' + token }, useCookies: false });
    assert.strictEqual(lower.status, 200, '小寫 bearer 也接受');

    const audits = dbRows(s.dbFile, "SELECT * FROM audit_log WHERE action='daily_report.create' ORDER BY id");
    assert.strictEqual(audits.length, 2);
    for (const a of audits) {
      assert.strictEqual(a.actor_id, null);
      assert.ok(String(a.detail).startsWith('daily-report-token'), 'detail=' + a.detail);
      assert.ok(!JSON.stringify(a).includes(token), '稽核不可含金鑰');
    }
    assert.ok(!s.logs.text.includes(token), '伺服器日誌不可含金鑰');

    // 後台操作紀錄列表：操作者顯示 daily-report-token
    const ad = await adminClient(s.base);
    const list = await ad.req('GET', '/api/admin/audit');
    assert.strictEqual(list.status, 200);
    const row = list.data.logs.find(l => l.action === 'daily_report.create');
    assert.strictEqual(row.actor, 'daily-report-token');
    assert.ok(!JSON.stringify(list.data).includes(token));
  } finally { s.stop(); }
});

test('對的 token 打其他 /api/admin/* 不放行（照原本 401/403），也不能讀日報列表', async () => {
  const token = fakeToken();
  const s = await startServer({ token });
  try {
    const c = new Client(s.base);
    const created = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(token), useCookies: false });
    assert.strictEqual(created.status, 200, JSON.stringify(created.data));
    const id = created.data.id;
    const cases = [
      ['GET', '/api/admin/daily-reports'],
      ['GET', '/api/admin/daily-reports/' + id],
      ['PUT', '/api/admin/daily-reports/' + id, report()],
      ['DELETE', '/api/admin/daily-reports/' + id],
      ['POST', '/api/admin/daily-reports/' + id + '/publish'],
      ['POST', '/api/admin/daily-reports/' + id + '/unpublish'],
      ['POST', '/api/admin/daily-reports/import', { reports: [report()] }],
      ['GET', '/api/admin/members'],
      ['GET', '/api/admin/audit'],
      ['GET', '/api/admin/stats'],
      ['POST', '/api/admin/kb', { category: '法規', title: 'x', body: 'y' }],
      ['GET', '/api/admin/courses'],
    ];
    for (const [m, u, b] of cases) {
      const r = await c.req(m, u, b, { headers: bearer(token), useCookies: false });
      assert.ok(r.status === 401 || r.status === 403, m + ' ' + u + ' → ' + r.status);
      assert.strictEqual(r.setCookies.length, 0, m + ' ' + u + ' 不應回 Set-Cookie');
    }
    const still = dbRows(s.dbFile, 'SELECT status FROM daily_reports WHERE id=?', id);
    assert.strictEqual(still.length, 1, 'DELETE 不應生效');
    const page = await fetch(s.base + '/admin', { headers: bearer(token), redirect: 'manual' });
    assert.strictEqual(page.status, 302);
  } finally { s.stop(); }
});

test('對的 token 但欄位驗證錯誤 → 400（照 lib/daily-reports.js 原規則），不寫入', async () => {
  const token = fakeToken();
  const s = await startServer({ token });
  try {
    const c = new Client(s.base);
    const bads = [
      report({ source_url: undefined }),
      report({ source_url: 'javascript:alert(1)' }),
      report({ title: '' }),
      report({ category: '其他' }),
      report({ status: 'archived' }),
      report({ source_name: '' }),
      report({ status: 'published', published_at: 'not-a-date' }),
      report({ title: 'x'.repeat(161) }),
    ];
    for (const b of bads) {
      const r = await c.req('POST', '/api/admin/daily-reports', b, { headers: bearer(token), useCookies: false });
      assert.strictEqual(r.status, 400, JSON.stringify(r.data));
      assert.strictEqual(r.setCookies.length, 0);
    }
    assert.strictEqual(countReports(s.dbFile), 0);

    const ad = await adminClient(s.base);
    const viaAdmin = await ad.req('POST', '/api/admin/daily-reports', report({ source_url: 'javascript:alert(1)' }));
    const viaToken = await c.req('POST', '/api/admin/daily-reports', report({ source_url: 'javascript:alert(1)' }), { headers: bearer(token), useCookies: false });
    assert.strictEqual(viaAdmin.status, 400);
    assert.deepStrictEqual(viaToken.data, viaAdmin.data);
  } finally { s.stop(); }
});

test('原本 session 路徑不變：未登入 401、無 CSRF 403、管理員登入＋CSRF 可新增；帶錯 Bearer 但管理員已登入也不放行', async () => {
  const token = fakeToken();
  const s = await startServer({ token });
  try {
    const anon = new Client(s.base); await anon.session();
    assert.strictEqual((await anon.req('POST', '/api/admin/daily-reports', report())).status, 401);

    const ad = await adminClient(s.base);
    const noCsrf = await ad.req('POST', '/api/admin/daily-reports', report(), { noCsrf: true });
    assert.strictEqual(noCsrf.status, 403, '管理員登入但無 CSRF → 403（原路徑）');

    const okAdmin = await ad.req('POST', '/api/admin/daily-reports', report({ status: 'draft' }));
    assert.strictEqual(okAdmin.status, 200);
    assert.ok(okAdmin.data.id);
    const a = dbRows(s.dbFile, "SELECT a.actor_id,a.detail,u.role FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id WHERE a.action='daily_report.create'")[0];
    assert.ok(a.actor_id != null && a.role === 'admin', '管理員寫入仍記管理員 actor');
    assert.strictEqual(a.detail, 'draft');

    const wrongWithSession = await ad.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(fakeToken()) });
    assert.strictEqual(wrongWithSession.status, 401);
    assert.strictEqual(countReports(s.dbFile), 1);
  } finally { s.stop(); }
});

test('育誠的後台登入不受影響：金鑰寫入（含錯金鑰）前後，管理員 session 仍有效、sessions 資料表不變、不回 Set-Cookie', async () => {
  const token = fakeToken();
  const s = await startServer({ token });
  try {
    const ad = await adminClient(s.base);
    assert.strictEqual((await ad.req('GET', '/api/admin/me')).status, 200);
    const before = sessionsSnapshot(s.dbFile);
    const cookieBefore = ad.cookie();

    const both = await ad.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(token) });
    assert.strictEqual(both.status, 200, JSON.stringify(both.data));
    assert.strictEqual(both.setCookies.length, 0);

    const c = new Client(s.base);
    const t1 = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(token), useCookies: false });
    assert.strictEqual(t1.status, 200); assert.strictEqual(t1.setCookies.length, 0);
    const t2 = await c.req('POST', '/api/admin/daily-reports', report(), { headers: bearer(fakeToken()), useCookies: false });
    assert.strictEqual(t2.status, 401); assert.strictEqual(t2.setCookies.length, 0);

    assert.strictEqual(sessionsSnapshot(s.dbFile), before, 'sessions 不可被新增、修改或刪除');
    assert.strictEqual(ad.cookie(), cookieBefore, '管理員 cookie 不變');
    assert.strictEqual((await ad.req('GET', '/api/admin/me')).status, 200, '管理員仍登入');
    const page = await ad.req('GET', '/admin');
    assert.strictEqual(page.status, 200, '後台頁面仍可進入');
    assert.strictEqual(countReports(s.dbFile), 2);
  } finally { s.stop(); }
});
