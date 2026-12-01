/* 事實核對測試：node --test scripts/privacy-facts.test.js
   供隱私權政策 v0.6 第六點（資安）、第八點（Cookie）引用的事實：
   (1) 程式實際只設兩個 Cookie（fgj_sid、fgj_pre）及其旗標與有效期；
   (2) 前台／後台頁面沒有第三方追蹤或外部載入資源，瀏覽器端由 CSP 限制只能連自家網域；
   全程暫存資料庫與測試用管理員，不碰任何真實帳號或金鑰。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');

function startServer(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-pf-'));
  const port = 3500 + Math.floor(Math.random() * 300);
  const env = Object.assign({}, process.env, {
    NODE_ENV: 'development', PORT: String(port), DB_FILE: path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'TestAdmin12345', PAYMENT_PROVIDER: 'mock', AI_FORCE_MOCK: '1', COOKIE_SECURE: 'true', RETENTION_CLEANUP: 'off'
  }, extra || {});
  delete env.GEMINI_API_KEY; delete env.LINE_CHANNEL_ACCESS_TOKEN; delete env.LINE_CHANNEL_SECRET;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', () => {}); srv.stderr.on('data', () => {});
  return { dir, srv, base: 'http://127.0.0.1:' + port };
}
async function waitHealth(base) {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('伺服器未啟動');
}
function setCookies(r) { return r.headers.getSetCookie ? r.headers.getSetCookie() : []; }
function parseCookie(line) {
  const [kv, ...attrs] = line.split(';').map(s => s.trim());
  const i = kv.indexOf('=');
  const a = {}; attrs.forEach(x => { const j = x.indexOf('='); a[(j < 0 ? x : x.slice(0, j)).toLowerCase()] = j < 0 ? true : x.slice(j + 1); });
  return { name: kv.slice(0, i), value: kv.slice(i + 1), attrs: a };
}

test('Cookie 盤點：只有 fgj_pre 與 fgj_sid；旗標與有效期與隱私權政策第八點一致', async () => {
  const ctx = startServer();
  const seen = new Set();
  const note = r => setCookies(r).forEach(l => seen.add(parseCookie(l).name));
  try {
    await waitHealth(ctx.base);
    // 1) 未登入：預備識別碼 fgj_pre，24 小時
    let r = await fetch(ctx.base + '/api/session'); note(r);
    const pre = setCookies(r).map(parseCookie).find(c => c.name === 'fgj_pre');
    assert.ok(pre, '未登入取得 session 時應設 fgj_pre');
    assert.equal(pre.attrs['max-age'], String(24 * 3600));
    assert.ok(pre.attrs.httponly && pre.attrs.secure && /strict/i.test(pre.attrs.samesite) && pre.attrs.path === '/');
    const cj = { fgj_pre: pre.value };
    const cookieHeader = () => Object.entries(cj).map(([k, v]) => k + '=' + v).join('; ');
    const csrf = (await r.json()).csrfToken;
    // 2) 會員註冊：fgj_sid，7 天
    r = await fetch(ctx.base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: cookieHeader() },
      body: JSON.stringify({ name: 'Cookie 測試', phone: '0900123456', email: 'cookie@example.com', identity: '房東', password: 'CookieTest12345', password2: 'CookieTest12345', agree: true }) });
    assert.equal(r.status, 200); note(r);
    const sid = setCookies(r).map(parseCookie).find(c => c.name === 'fgj_sid');
    assert.ok(sid);
    assert.equal(sid.attrs['max-age'], String(7 * 24 * 3600));
    assert.ok(sid.attrs.httponly && sid.attrs.secure && /strict/i.test(sid.attrs.samesite));
    cj.fgj_sid = sid.value;
    // 3) 登出：清除 fgj_sid（Max-Age=0）
    const s2 = await (await fetch(ctx.base + '/api/session', { headers: { Cookie: cookieHeader() } })).json();
    r = await fetch(ctx.base + '/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s2.csrfToken, Cookie: cookieHeader() }, body: '{}' }); note(r);
    const cleared = setCookies(r).map(parseCookie).find(c => c.name === 'fgj_sid');
    assert.ok(cleared && cleared.attrs['max-age'] === '0', '登出時清除 fgj_sid');
    // 4) 後台管理員（測試用暫存帳號）：fgj_sid，4 小時
    const c2 = {};
    r = await fetch(ctx.base + '/api/session'); const p2 = setCookies(r).map(parseCookie).find(c => c.name === 'fgj_pre'); c2.fgj_pre = p2.value;
    const t2 = (await r.json()).csrfToken;
    r = await fetch(ctx.base + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': t2, Cookie: 'fgj_pre=' + c2.fgj_pre }, body: JSON.stringify({ account: 'admin@test.local', password: 'TestAdmin12345' }) });
    assert.equal(r.status, 200); note(r);
    const asid = setCookies(r).map(parseCookie).find(c => c.name === 'fgj_sid');
    assert.equal(asid.attrs['max-age'], String(4 * 3600));
    assert.ok(asid.attrs.httponly && asid.attrs.secure && /strict/i.test(asid.attrs.samesite));
    assert.deepEqual([...seen].sort(), ['fgj_pre', 'fgj_sid']);
  } finally { try { ctx.srv.kill('SIGTERM'); } catch {} try { fs.rmSync(ctx.dir, { recursive: true, force: true }); } catch {} }
});

test('原始碼只有 fgj_sid、fgj_pre 兩個 Cookie 名稱，前端程式不讀寫 Cookie 或瀏覽器儲存', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const names = new Set([...server.matchAll(/setCookie\(res,\s*'([^']+)'/g)].map(m => m[1]).concat([...server.matchAll(/clearCookie\(res,\s*'([^']+)'/g)].map(m => m[1])));
  assert.deepEqual([...names].sort(), ['fgj_pre', 'fgj_sid']);
  const files = ['public/app.html', 'public/js/app.js', 'public/js/bridge.js', 'public/js/chat-format.js', 'public/js/mock-pay.js', 'views/admin/admin.js', 'views/admin/login.js', 'views/admin/index.html', 'views/admin/login.html', 'views/mock-pay.html'];
  for (const f of files) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(t, /document\.cookie|localStorage|sessionStorage|indexedDB/, f + ' 不應讀寫 Cookie／瀏覽器儲存');
  }
});

test('無第三方追蹤：頁面不載入任何外部 script／樣式／圖片／框架／字型，也沒有分析碼關鍵字', () => {
  const pages = ['public/app.html', 'views/admin/index.html', 'views/admin/login.html', 'views/mock-pay.html'];
  const bad = [];
  for (const f of pages) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of t.matchAll(/<(script|link|img|iframe|source|video|audio|embed|object)\b[^>]*?(?:src|href|data)\s*=\s*["']([^"']+)["']/gi)) {
      if (/^(https?:)?\/\//i.test(m[2])) bad.push(f + ': <' + m[1] + '> ' + m[2]);
    }
    if (/@import|url\(\s*["']?(https?:)?\/\//i.test(t)) bad.push(f + ': 樣式引入外部資源');
  }
  for (const f of ['public/css', 'views/admin/admin.css']) {
    const p = path.join(ROOT, f);
    if (fs.existsSync(p) && fs.statSync(p).isFile() && /@import|url\(\s*["']?(https?:)?\/\//i.test(fs.readFileSync(p, 'utf8'))) bad.push(f + ': 樣式引入外部資源');
  }
  assert.deepEqual(bad, []);
  const kw = /googletagmanager|google-analytics|gtag\(|\bga\(|fbq\(|connect\.facebook|hotjar|clarity\.ms|mixpanel|segment\.(io|com)|amplitude|sentry|datadog|matomo|plausible|sendBeacon|fonts\.(googleapis|gstatic)|cdn\.jsdelivr|unpkg\.com|cdnjs/i;
  for (const f of ['public/app.html', 'public/js/app.js', 'public/js/bridge.js', 'public/js/chat-format.js', 'public/js/mock-pay.js', 'views/admin/admin.js', 'views/admin/login.js', 'views/admin/index.html', 'views/admin/login.html']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), kw, f + ' 含追蹤或外部 CDN 關鍵字');
  }
});

test('伺服器 CSP：前台與條款頁只允許自家網域載入（default／script／connect／img／font／frame）', async () => {
  const ctx = startServer();
  try {
    await waitHealth(ctx.base);
    for (const p of ['/app.html', '/terms.html', '/privacy.html']) {
      const csp = (await fetch(ctx.base + p)).headers.get('content-security-policy') || '';
      for (const d of ['default-src', 'script-src', 'connect-src', 'img-src', 'font-src']) {
        const m = csp.match(new RegExp('(?:^|;)\\s*' + d + '\\s+([^;]+)'));
        assert.ok(m, p + ' 缺 ' + d);
        assert.doesNotMatch(m[1], /https?:|\*/, p + ' ' + d + ' 不得允許外部網域：' + m[1]);
      }
      assert.match(csp, /object-src 'none'/);
      assert.match(csp, /frame-ancestors 'none'/);
    }
  } finally { try { ctx.srv.kill('SIGTERM'); } catch {} try { fs.rmSync(ctx.dir, { recursive: true, force: true }); } catch {} }
});
