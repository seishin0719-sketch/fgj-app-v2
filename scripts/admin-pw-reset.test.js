/* 後台管理員重設會員密碼：權限／CSRF／雜湊儲存／強制改密碼／session 失效／稽核／日誌不含密碼／限流／舊資料庫 migration／忘記密碼頁文字。
   node --test scripts/admin-pw-reset.test.js
   全程本機暫存站與暫存資料庫；不連任何線上站。測試用密碼只存在於測試程式與暫存資料庫，不寫入任何報告。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const ROOT = path.join(__dirname, '..');
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';
const OLD_PW = 'abc12345';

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
    return { status: r.status, data, headers: r.headers };
  }
  async session() { const r = await this.req('GET', '/api/session'); this.csrf = r.data.csrfToken; return r.data; }
}
async function startServer({ dbFile } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-pwreset-'));
  const port = 7100 + Math.floor(Math.random() * 800); // 避開 fetch 禁用埠（6566、6665-6669、6697 等）
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: dbFile || path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off' };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT', 'MANUAL_PAY_INFO']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = { text: '' };
  srv.stdout.on('data', d => { logs.text += d; }); srv.stderr.on('data', d => { logs.text += d; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 80)); }
  return { base, dir, dbFile: env.DB_FILE, logs, stop: () => srv.kill() };
}
async function newMember(base, seq, pw = OLD_PW) {
  const m = new Client(base); await m.session();
  const r = await m.req('POST', '/api/auth/register', { name: '重設測試' + seq, phone: '09200000' + String(seq).padStart(2, '0'), email: `pwreset${seq}@example.com`, identity: '房東', password: pw, password2: pw, agree: true });
  assert.strictEqual(r.status, 200);
  await m.session();
  return { m, id: r.data.user.id, email: `pwreset${seq}@example.com`, phone: '09200000' + String(seq).padStart(2, '0') };
}
async function adminClient(base) {
  const ad = new Client(base); await ad.session();
  assert.strictEqual((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200);
  await ad.session();
  return ad;
}
async function loginAs(base, account, password) {
  const c = new Client(base); await c.session();
  const r = await c.req('POST', '/api/auth/login', { account, password });
  if (r.status === 200) await c.session();
  return { c, r };
}
const rowOf = (dbFile, id) => { const d = new Database(dbFile, { readonly: true }); try { return d.prepare('SELECT * FROM users WHERE id=?').get(id); } finally { d.close(); } };

test('權限與輸入驗證：未登入 401、會員 403、無 CSRF 403、不存在／管理員目標 404、錯誤輸入 400', async () => {
  const s = await startServer();
  try {
    const mem = await newMember(s.base, 1);
    const target = await newMember(s.base, 2);
    const anon = new Client(s.base); await anon.session();
    let r = await anon.req('POST', `/api/admin/members/${target.id}/reset-password`, {});
    assert.strictEqual(r.status, 401, '未登入 → 401');
    r = await mem.m.req('POST', `/api/admin/members/${target.id}/reset-password`, {});
    assert.strictEqual(r.status, 403, '一般會員 → 403');
    assert.strictEqual(rowOf(s.dbFile, target.id).must_change_password, 0, '被擋時目標會員未受影響');

    const ad = await adminClient(s.base);
    r = await ad.req('POST', `/api/admin/members/${target.id}/reset-password`, {}, { noCsrf: true });
    assert.strictEqual(r.status, 403, '管理員但沒有 CSRF → 403');
    assert.strictEqual(rowOf(s.dbFile, target.id).must_change_password, 0, '無 CSRF 時沒有重設');

    r = await ad.req('POST', '/api/admin/members/99999/reset-password', {});
    assert.strictEqual(r.status, 404, '不存在的會員 → 404');
    const adminId = new Database(s.dbFile, { readonly: true }).prepare("SELECT id FROM users WHERE role='admin'").get().id;
    r = await ad.req('POST', `/api/admin/members/${adminId}/reset-password`, {});
    assert.strictEqual(r.status, 404, '目標是管理員帳號 → 404（此功能只重設會員）');
    r = await ad.req('POST', '/api/admin/members/abc/reset-password', {});
    assert.strictEqual(r.status, 400, '非法 id → 400');
    r = await ad.req('POST', `/api/admin/members/${target.id}/reset-password`, { mode: 'hack' });
    assert.strictEqual(r.status, 400, '未知 mode → 400');
    r = await ad.req('POST', `/api/admin/members/${target.id}/reset-password`, { mode: 'custom', newPassword: 'short1' });
    assert.strictEqual(r.status, 400, '自訂密碼太短 → 400');
    r = await ad.req('POST', `/api/admin/members/${target.id}/reset-password`, { mode: 'custom', newPassword: 'onlyletterspassword' });
    assert.strictEqual(r.status, 400, '自訂密碼無數字 → 400');
    r = await ad.req('POST', `/api/admin/members/${target.id}/reset-password`, { mode: 'custom' });
    assert.strictEqual(r.status, 400, '自訂但沒給密碼 → 400');
    assert.strictEqual(rowOf(s.dbFile, target.id).must_change_password, 0, '所有失敗請求都沒有改動目標會員');
  } finally { s.stop(); }
});

test('臨時密碼流程：舊密碼失效、臨時密碼可登入、被強制改密碼、改完恢復；舊 session 失效；不影響其他會員；DB 為雜湊；稽核與日誌不含密碼', async () => {
  const s = await startServer();
  try {
    const A = await newMember(s.base, 11);
    const B = await newMember(s.base, 12);
    const oldHash = rowOf(s.dbFile, A.id).password_hash;
    const bHash = rowOf(s.dbFile, B.id).password_hash;
    assert.strictEqual((await A.m.req('GET', '/api/me')).status, 200, '重設前 A 的 session 有效');
    const { c: A2 } = await loginAs(s.base, A.email, OLD_PW); // A 的第二個登入（另一台裝置）
    assert.strictEqual((await A2.req('GET', '/api/me')).status, 200);

    const ad = await adminClient(s.base);
    const r = await ad.req('POST', `/api/admin/members/${A.id}/reset-password`, {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('cache-control'), 'no-store', '回應 Cache-Control: no-store');
    assert.strictEqual(r.data.mode, 'temp');
    const tmp = r.data.tempPassword;
    assert.ok(typeof tmp === 'string' && tmp.length >= 12 && /[A-Za-z]/.test(tmp) && /\d/.test(tmp), '臨時密碼足夠長且含英數');
    assert.ok(r.data.mustChangePassword === true);

    // DB 內是 scrypt 雜湊，不等於臨時密碼，也不含臨時密碼
    const row = rowOf(s.dbFile, A.id);
    assert.ok(row.password_hash.startsWith('scrypt$'), '沿用既有 scrypt 格式');
    assert.notStrictEqual(row.password_hash, oldHash, '密碼雜湊已更新');
    assert.ok(!row.password_hash.includes(tmp) && row.password_hash !== tmp, 'DB 沒有明碼');
    assert.strictEqual(row.must_change_password, 1);
    assert.strictEqual(rowOf(s.dbFile, B.id).password_hash, bHash, '其他會員密碼雜湊不變');

    // 兩次重設產生的臨時密碼不同（隨機）
    // 舊 session 全部失效
    assert.strictEqual((await A.m.req('GET', '/api/me')).status, 401, '舊 session #1 失效');
    assert.strictEqual((await A2.req('GET', '/api/me')).status, 401, '舊 session #2 失效');
    // 其他會員不受影響
    assert.strictEqual((await B.m.req('GET', '/api/me')).status, 200, '其他會員 session 仍有效');
    assert.strictEqual((await loginAs(s.base, B.email, OLD_PW)).r.status, 200, '其他會員仍可用原密碼登入');

    // 舊密碼不能登入、臨時密碼可登入
    assert.strictEqual((await loginAs(s.base, A.email, OLD_PW)).r.status, 401, '舊密碼無法登入');
    const { c: T, r: lr } = await loginAs(s.base, A.phone, tmp);
    assert.strictEqual(lr.status, 200, '臨時密碼可登入（用手機）');
    assert.strictEqual(lr.data.user.mustChangePassword, true, '登入回應標示必須改密碼');

    // 改密碼前：其他 API 403 + code
    for (const [m, u, b] of [['GET', '/api/me'], ['POST', '/api/ai/chat', { messages: [{ role: 'user', text: 'hi' }] }], ['GET', '/api/bookings'], ['POST', '/api/orders', { plan: 'gold', cycle: 'monthly' }], ['GET', '/api/tools/properties'], ['GET', '/api/kb']]) {
      const x = await T.req(m, u, b);
      assert.strictEqual(x.status, 403, `${m} ${u} 在改密碼前應 403`);
      assert.strictEqual(x.data.code, 'MUST_CHANGE_PASSWORD');
    }
    const ses = await T.req('GET', '/api/session');
    assert.strictEqual(ses.status, 200); assert.strictEqual(ses.data.user.mustChangePassword, true, '/api/session 可讀且帶旗標（前端用來導向）');
    assert.strictEqual((await T.req('GET', '/api/config')).status, 200, '/api/config 仍可讀');

    // 改密碼：目前密碼錯、太弱、不一致、與目前相同皆失敗
    const NEWPW = 'MyNewPass2026';
    assert.strictEqual((await T.req('POST', '/api/auth/change-password', { current: 'wrongpass123', next: NEWPW, next2: NEWPW })).status, 401);
    assert.strictEqual((await T.req('POST', '/api/auth/change-password', { current: tmp, next: 'weak', next2: 'weak' })).status, 400);
    assert.strictEqual((await T.req('POST', '/api/auth/change-password', { current: tmp, next: NEWPW, next2: NEWPW + 'x' })).status, 400);
    assert.strictEqual((await T.req('POST', '/api/auth/change-password', { current: tmp, next: tmp, next2: tmp })).status, 400, '新密碼不可與臨時密碼相同');
    assert.strictEqual(rowOf(s.dbFile, A.id).must_change_password, 1, '失敗的改密碼不會清除旗標');
    // 無 CSRF 的改密碼被擋
    assert.strictEqual((await T.req('POST', '/api/auth/change-password', { current: tmp, next: NEWPW, next2: NEWPW }, { noCsrf: true })).status, 403);

    const ch = await T.req('POST', '/api/auth/change-password', { current: tmp, next: NEWPW, next2: NEWPW });
    assert.strictEqual(ch.status, 200);
    assert.strictEqual(ch.data.user.mustChangePassword, false);
    assert.strictEqual(rowOf(s.dbFile, A.id).must_change_password, 0, '改完密碼 must_change 清除');
    assert.strictEqual((await T.req('GET', '/api/me')).status, 200, '改完後 API 恢復正常');
    assert.strictEqual((await T.req('GET', '/api/kb')).status, 200);
    assert.strictEqual((await loginAs(s.base, A.email, tmp)).r.status, 401, '臨時密碼改完後即失效');
    assert.strictEqual((await loginAs(s.base, A.email, NEWPW)).r.status, 200, '新密碼可登入且不再被強制');

    // 登出在被強制期間也可用
    const r2 = await ad.req('POST', `/api/admin/members/${B.id}/reset-password`, {});
    const { c: T2 } = await loginAs(s.base, B.email, r2.data.tempPassword);
    assert.strictEqual((await T2.req('POST', '/api/auth/logout', {})).status, 200, '被強制期間仍可登出');

    // 稽核：有 member.reset_password，含誰/哪個會員，不含密碼
    const logs = (await ad.req('GET', '/api/admin/audit')).data.logs;
    const rec = logs.find(l => l.action === 'member.reset_password' && l.target === 'user:' + A.id);
    assert.ok(rec, '稽核有 member.reset_password');
    assert.ok(rec.actor, '稽核記錄操作的管理員（actor 為管理員名稱）');
    assert.ok(rec.created_at, '有時間');
    assert.ok(!JSON.stringify(logs).includes(tmp) && !JSON.stringify(logs).includes(NEWPW), '整份稽核都不含臨時密碼或新密碼');
    assert.deepStrictEqual(JSON.parse(rec.detail), { mode: 'temp', forceChange: true, sessionsRevoked: 2 });
    assert.ok(logs.some(l => l.action === 'member.password_changed' && l.target === 'user:' + A.id), '會員改密碼也有稽核（不含密碼）');
    const rawAudit = new Database(s.dbFile, { readonly: true }).prepare('SELECT * FROM audit_log').all();
    assert.ok(!JSON.stringify(rawAudit).includes(tmp), 'audit_log 原始資料不含臨時密碼');

    // 日誌不含密碼
    assert.ok(!s.logs.text.includes(tmp) && !s.logs.text.includes(NEWPW) && !s.logs.text.includes(OLD_PW), '伺服器 stdout/stderr 不含任何密碼');
  } finally { s.stop(); }
});

test('自訂密碼模式：設定成功但回應不回傳密碼；會員可用該密碼登入並被強制改密碼；稽核與日誌不含密碼', async () => {
  const s = await startServer();
  try {
    const A = await newMember(s.base, 21);
    const ad = await adminClient(s.base);
    const CUSTOM = 'CustomPw9988x';
    const r = await ad.req('POST', `/api/admin/members/${A.id}/reset-password`, { mode: 'custom', newPassword: CUSTOM });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.tempPassword, undefined, '自訂模式不回傳密碼');
    assert.ok(!JSON.stringify(r.data).includes(CUSTOM));
    assert.strictEqual(rowOf(s.dbFile, A.id).must_change_password, 1);
    assert.ok(!rowOf(s.dbFile, A.id).password_hash.includes(CUSTOM));
    const { c, r: lr } = await loginAs(s.base, A.email, CUSTOM);
    assert.strictEqual(lr.status, 200);
    assert.strictEqual((await c.req('GET', '/api/me')).status, 403, '自訂模式也被強制改密碼');
    const logs = JSON.stringify((await ad.req('GET', '/api/admin/audit')).data.logs);
    assert.ok(!logs.includes(CUSTOM) && logs.includes('member.reset_password'));
    assert.ok(!s.logs.text.includes(CUSTOM), '日誌不含自訂密碼');
  } finally { s.stop(); }
});

test('速率限制：每會員每小時 3 次、每管理員每分鐘 10 次請求、每管理員每小時 30 次成功（以稽核計）→ 429', async () => {
  const s = await startServer();
  try {
    const A = await newMember(s.base, 31);
    const ad = await adminClient(s.base);
    for (let i = 0; i < 3; i++) assert.strictEqual((await ad.req('POST', `/api/admin/members/${A.id}/reset-password`, {})).status, 200, `第 ${i + 1} 次成功`);
    const hashBefore = rowOf(s.dbFile, A.id).password_hash;
    const r = await ad.req('POST', `/api/admin/members/${A.id}/reset-password`, {});
    assert.strictEqual(r.status, 429, '同一會員第 4 次 → 429');
    assert.ok(r.headers.get('retry-after'));
    assert.strictEqual(r.data.tempPassword, undefined);
    assert.strictEqual(rowOf(s.dbFile, A.id).password_hash, hashBefore, '被限流時沒有改密碼');
    // 其他會員不受「單一會員上限」影響
    const B = await newMember(s.base, 32);
    assert.strictEqual((await ad.req('POST', `/api/admin/members/${B.id}/reset-password`, {})).status, 200, '另一位會員仍可重設');
    // 每分鐘上限：到目前為止已有 5 次請求；再打不存在的會員 → 404 直到超過 10 次後 429
    let last;
    for (let i = 0; i < 8; i++) last = (await ad.req('POST', '/api/admin/members/99999/reset-password', {})).status;
    assert.strictEqual(last, 429, '管理員每分鐘請求超過 10 次 → 429');
  } finally { s.stop(); }

  // 每管理員每小時：直接在暫存 DB 預寫 30 筆稽核，不必真的重設 30 次
  const s2 = await startServer();
  try {
    const A = await newMember(s2.base, 33);
    const ad = await adminClient(s2.base);
    const d = new Database(s2.dbFile);
    const adminId = d.prepare("SELECT id FROM users WHERE role='admin'").get().id;
    const ins = d.prepare("INSERT INTO audit_log (actor_id,action,target,detail) VALUES (?,?,?,?)");
    for (let i = 0; i < 30; i++) ins.run(adminId, 'member.reset_password', 'user:' + (1000 + i), '{}');
    d.close();
    const r = await ad.req('POST', `/api/admin/members/${A.id}/reset-password`, {});
    assert.strictEqual(r.status, 429, '管理員 1 小時內已達 30 次 → 429');
    assert.strictEqual(rowOf(s2.dbFile, A.id).must_change_password, 0);
  } finally { s2.stop(); }
});

test('既有資料庫（沒有 must_change_password 欄位）啟動 migration 成功，不丟資料；重啟不重置；重設功能可用', async () => {
  const s = await startServer();
  let dbFile, memberId, hash;
  try {
    const A = await newMember(s.base, 41);
    memberId = A.id; dbFile = s.dbFile;
    const ad = await adminClient(s.base);
    await ad.req('PATCH', `/api/admin/members/${A.id}`, { tier: 'gold', tier_expires_at: '2099-12-31' });
    hash = rowOf(dbFile, A.id).password_hash;
  } finally { s.stop(); }
  await new Promise(r => setTimeout(r, 400));
  // 把資料庫還原成「舊版」：移除新欄位
  let d = new Database(dbFile);
  d.pragma('wal_checkpoint(TRUNCATE)');
  d.exec('ALTER TABLE users DROP COLUMN must_change_password');
  assert.ok(!d.pragma('table_info(users)').some(c => c.name === 'must_change_password'), '模擬舊版 schema（無新欄位）');
  const countsBefore = { users: d.prepare('SELECT COUNT(*) c FROM users').get().c, audit: d.prepare('SELECT COUNT(*) c FROM audit_log').get().c };
  d.close();

  const s2 = await startServer({ dbFile });
  try {
    const d2 = new Database(dbFile, { readonly: true });
    assert.ok(d2.pragma('table_info(users)').some(c => c.name === 'must_change_password'), '啟動後欄位已補上');
    const u = d2.prepare('SELECT * FROM users WHERE id=?').get(memberId);
    assert.strictEqual(u.must_change_password, 0, '既有會員預設 0');
    assert.strictEqual(u.password_hash, hash, '既有密碼雜湊不變');
    assert.strictEqual(u.tier, 'gold', '既有等級資料不變');
    assert.ok(d2.prepare('SELECT COUNT(*) c FROM users').get().c >= countsBefore.users, '會員數未減少');
    assert.ok(d2.prepare('SELECT COUNT(*) c FROM audit_log').get().c >= countsBefore.audit, '稽核紀錄未減少');
    d2.close();
    assert.strictEqual((await loginAs(s2.base, 'pwreset41@example.com', OLD_PW)).r.status, 200, '舊會員仍可用原密碼登入（未被強制改密碼）');
    const ad = await adminClient(s2.base);
    const r = await ad.req('POST', `/api/admin/members/${memberId}/reset-password`, {});
    assert.strictEqual(r.status, 200, 'migration 後重設功能可用');
  } finally { s2.stop(); }
  // 再次重啟（欄位已存在）不報錯、旗標保留
  await new Promise(r => setTimeout(r, 400));
  const s3 = await startServer({ dbFile });
  try {
    assert.strictEqual(rowOf(dbFile, memberId).must_change_password, 1, '重啟後旗標與資料保留（不重置資料庫）');
    assert.ok(!/error|Error/.test(s3.logs.text), '重啟無錯誤');
  } finally { s3.stop(); }
});

test('忘記密碼頁與後台介面文字：誠實說明人工重設、不自動寄信、只用既有客服資訊；後台有重設按鈕與一次性顯示', async () => {
  const s = await startServer();
  try {
    const anon = new Client(s.base);
    const html = (await anon.req('GET', '/app.html')).data;
    assert.ok(html.includes('id="sc-forgot"') && html.includes("go('sc-forgot')"), '忘記密碼連到專頁');
    assert.ok(html.includes('不會自動寄出重設密碼的信件或連結') && html.includes('人工'), '誠實寫明人工重設、不自動寄信');
    assert.ok(html.includes('@720makfu') && html.includes('https://lin.ee/TMsTOY1'), '使用既有 LINE OA 客服資訊');
    assert.ok(html.includes('seishin0719@gmail.com'), '使用隱私權政策已公開的客服信箱');
    assert.ok(!html.includes('密碼重設連結已寄出'), '不再有「連結已寄出」的假訊息');
    assert.ok(html.includes('id="sc-force-pw"') && html.includes('doForceChangePassword'), '有強制改密碼畫面');
    const privacy = (await anon.req('GET', '/privacy.html')).data;
    assert.ok(privacy.includes('seishin0719@gmail.com') && privacy.includes('@720makfu'), '客服聯絡方式確實來自既有隱私權政策頁');
    const ad = await adminClient(s.base);
    const js = (await ad.req('GET', '/admin/admin.js')).data;
    assert.ok(js.includes('data-act="mreset"') && js.includes('只顯示這一次') && js.includes('勿截圖外流'), '後台有重設按鈕、確認視窗與一次性顯示提醒');
    assert.ok(!/localStorage|sessionStorage/.test(js.split('mresetgo')[1] || ''), '臨時密碼不寫入瀏覽器儲存空間');
    // 禁用詞
    const files = [html, js, fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8')].join('\n');
    for (const w of ['以我20年經驗', '做包租代管20年', '千戶包租公', '穩賺不賠', '20 年經驗', '將近 20 年']) assert.ok(!files.includes(w), '不含禁用詞：' + w);
  } finally { s.stop(); }
});
