/* 後台「課程管理」＋前台課程商城：權限／CSRF／驗證／XSS／只顯示已上架／空表「課程準備中」／折扣／排序／稽核／刪除策略／報名導向／migration／舊寫死課程已移除。
   node --test scripts/admin-courses.test.js
   全程本機暫存站與暫存資料庫；不連任何線上站。匯款資訊只用測試用假字串。 */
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
const FAKE_PAY = '【測試用假資料，非真實帳號】銀行：測試銀行 戶名：測試戶名';
const COURSE_KEYS = ['category', 'discounts', 'enrollMode', 'hours', 'id', 'instructor', 'outline', 'price', 'summary', 'title'];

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
function freePort() { // 向系統要一個空閒埠（避免與同機其他程式撞埠；系統配發的暫時埠不在 fetch 禁用清單內）
  return new Promise((res, rej) => { const srv = require('net').createServer(); srv.once('error', rej); srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => res(p)); }); });
}
async function startServer({ dbFile, extraEnv = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-courses-'));
  const port = await freePort();
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port), DB_FILE: dbFile || path.join(dir, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, AI_FORCE_MOCK: '1', RETENTION_CLEANUP: 'off', ...extraEnv };
  for (const k of ['GEMINI_API_KEY', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'PAYMENT_PROVIDER', 'ALLOW_MOCK_PAYMENT']) delete env[k];
  if (!extraEnv.MANUAL_PAY_INFO) delete env.MANUAL_PAY_INFO;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = { text: '' };
  srv.stdout.on('data', d => { logs.text += d; }); srv.stderr.on('data', d => { logs.text += d; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 80)); }
  return { base, dir, dbFile: env.DB_FILE, logs, stop: () => srv.kill() };
}
async function newMember(base, seq) {
  const m = new Client(base); await m.session();
  const r = await m.req('POST', '/api/auth/register', { name: '課程測試' + seq, phone: '09300000' + String(seq).padStart(2, '0'), email: `course${seq}@example.com`, identity: '房東', password: 'abc12345', password2: 'abc12345', agree: true });
  assert.strictEqual(r.status, 200);
  await m.session();
  return { m, id: r.data.user.id };
}
async function adminClient(base) {
  const ad = new Client(base); await ad.session();
  assert.strictEqual((await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW })).status, 200);
  await ad.session();
  return ad;
}
const valid = (o = {}) => ({ category: '法規', title: '測試課程A', instructor: '', hours: 2, price: 1980, summary: '簡介', outline: ['第一單元', '第二單元'], enroll_mode: 'line', status: 'published', ...o });
const countCourses = f => { const d = new Database(f, { readonly: true }); try { return d.prepare('SELECT COUNT(*) c FROM courses').get().c; } finally { d.close(); } };
async function mk(ad, o) { const r = await ad.req('POST', '/api/admin/courses', valid(o)); assert.strictEqual(r.status, 200, JSON.stringify(r.data)); return r.data.id; }
const pub = async base => (await new Client(base).req('GET', '/api/courses')).data;

test('權限：未登入 401、會員 403、無 CSRF 403（讀、新增、編輯、上下架、排序、刪除全部擋）', async () => {
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const id = await mk(ad, {});
    const anon = new Client(s.base); await anon.session();
    const mem = (await newMember(s.base, 1)).m;
    const calls = [['GET', '/api/admin/courses'], ['POST', '/api/admin/courses', valid()], ['PUT', `/api/admin/courses/${id}`, valid()], ['POST', `/api/admin/courses/${id}/publish`, {}],
      ['POST', `/api/admin/courses/${id}/unpublish`, {}], ['POST', `/api/admin/courses/${id}/move`, { direction: 'down' }], ['DELETE', `/api/admin/courses/${id}`]];
    for (const [m, u, b] of calls) {
      assert.strictEqual((await anon.req(m, u, b)).status, 401, `未登入 ${m} ${u}`);
      assert.strictEqual((await mem.req(m, u, b)).status, 403, `會員 ${m} ${u}`);
    }
    const before = countCourses(s.dbFile);
    for (const [m, u, b] of calls.filter(c => c[0] !== 'GET')) assert.strictEqual((await ad.req(m, u, b, { noCsrf: true })).status, 403, `無 CSRF ${m} ${u}`);
    assert.strictEqual(countCourses(s.dbFile), before, '被擋的請求沒有改動資料');
    assert.strictEqual((await ad.req('GET', `/api/admin/courses`)).status, 200);
  } finally { s.stop(); }
});

test('空表：預設沒有任何課程（不種示範資料）；公開 API 回空陣列；前台顯示「課程準備中」；重啟後仍為空', async () => {
  const s = await startServer();
  let db;
  try {
    assert.strictEqual(countCourses(s.dbFile), 0, '新資料庫 courses 為空');
    const r = await pub(s.base);
    assert.deepStrictEqual(r.courses, []);
    const js = (await new Client(s.base).req('GET', '/js/app.js')).data;
    assert.ok(js.includes('課程準備中'), '前台程式有「課程準備中」空狀態');
    db = s.dbFile;
  } finally { s.stop(); }
  await new Promise(r => setTimeout(r, 300));
  const s2 = await startServer({ dbFile: db });
  try { assert.strictEqual(countCourses(db), 0, '重啟不會種資料'); assert.deepStrictEqual((await pub(s2.base)).courses, []); } finally { s2.stop(); }
});

test('輸入驗證：分類／名稱／時數／價格／折數／報名方式／狀態／大綱不合法一律 400，且不新增資料', async () => {
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const bad = [
      ['分類不在白名單', { category: '亂填' }], ['沒有分類', { category: undefined }], ['名稱空白', { title: '   ' }], ['名稱太長', { title: 'x'.repeat(101) }],
      ['名稱不是字串', { title: 123 }], ['講師太長', { instructor: 'x'.repeat(41) }], ['簡介太長', { summary: 'x'.repeat(1001) }],
      ['時數 0', { hours: 0 }], ['時數 201', { hours: 201 }], ['時數非數字', { hours: 'abc' }], ['時數 2 位小數', { hours: 1.25 }],
      ['價格負數', { price: -1 }], ['價格小數', { price: 99.5 }], ['價格過大', { price: 1000001 }], ['價格非數字', { price: 'abc' }],
      ['金牌折數 9', { discount_gold: 9 }], ['金牌折數 101', { discount_gold: 101 }], ['鑽石折數小數', { discount_diamond: 60.5 }], ['鑽石折數非數字', { discount_diamond: 'x' }],
      ['報名方式亂填', { enroll_mode: 'paypal' }], ['狀態亂填', { status: 'archived' }], ['大綱不是陣列', { outline: '第一行\n第二行' }], ['大綱 21 項', { outline: Array.from({ length: 21 }, (_, i) => 'x' + i) }],
      ['大綱項目太長', { outline: ['x'.repeat(121)] }], ['大綱項目非字串', { outline: [{ a: 1 }] }]
    ];
    for (const [name, o] of bad) {
      const body = valid(o); for (const k of Object.keys(o)) if (o[k] === undefined) delete body[k];
      const r = await ad.req('POST', '/api/admin/courses', body);
      assert.strictEqual(r.status, 400, `應拒絕：${name}（實得 ${r.status}）`);
    }
    assert.strictEqual(countCourses(s.dbFile), 0, '驗證失敗不新增任何資料');
    const id = await mk(ad, {});
    const r = await ad.req('PUT', `/api/admin/courses/${id}`, valid({ price: -5 }));
    assert.strictEqual(r.status, 400, '編輯時同樣驗證');
    assert.strictEqual((await ad.req('PUT', '/api/admin/courses/9999', valid())).status, 404, '編輯不存在的課程 404');
    assert.strictEqual((await ad.req('PUT', '/api/admin/courses/abc', valid())).status, 400, '非法 id 400');
    // 合法邊界值
    const ok1 = await ad.req('POST', '/api/admin/courses', valid({ price: null, hours: null, discount_gold: 100, discount_diamond: 10, outline: [], summary: '' }));
    assert.strictEqual(ok1.status, 200, '價格／時數可留空、折數 10–100 邊界可接受');
    const ok2 = await ad.req('POST', '/api/admin/courses', valid({ price: '2800', hours: '2.5', discount_gold: '85' }));
    assert.strictEqual(ok2.status, 200, '表單送來的數字字串可接受');
  } finally { s.stop(); }
});

test('只顯示已上架；草稿與內部欄位不外洩；排序依 sort_order；下架後消失；草稿的報名端點 404', async () => {
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const a = await mk(ad, { title: '已上架一', status: 'published' });
    const d = await mk(ad, { title: '草稿機密名稱', status: 'draft', summary: '草稿機密簡介' });
    const b = await mk(ad, { title: '已上架二', status: 'published' });
    let r = await pub(s.base);
    assert.deepStrictEqual(r.courses.map(c => c.title), ['已上架一', '已上架二']);
    assert.ok(!JSON.stringify(r).includes('草稿機密'), '草稿完全不外洩');
    for (const c of r.courses) assert.deepStrictEqual(Object.keys(c).sort(), COURSE_KEYS, '只回公開欄位，沒有 status／sort_order／時間戳');
    assert.strictEqual((await new Client(s.base).req('GET', `/api/courses/${d}/enroll`)).status, 404, '草稿課程不可查報名導向');
    assert.strictEqual((await new Client(s.base).req('GET', `/api/courses/99999/enroll`)).status, 404);
    // 發布草稿、下架
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${d}/publish`, {})).status, 200);
    assert.deepStrictEqual((await pub(s.base)).courses.map(c => c.title), ['已上架一', '草稿機密名稱', '已上架二'], '依排序顯示（發布後沿用原位置）');
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${a}/unpublish`, {})).status, 200);
    assert.deepStrictEqual((await pub(s.base)).courses.map(c => c.title), ['草稿機密名稱', '已上架二'], '下架後前台不再顯示');
    const list = (await ad.req('GET', '/api/admin/courses')).data.courses;
    assert.strictEqual(list.length, 3, '後台仍看得到全部（含下架）');
    assert.ok(list.find(c => c.id === a).status === 'draft', '下架＝改回草稿，資料保留');
    // 未填講師 → 前台資料 instructor 為空字串（前台不顯示講師列）
    assert.strictEqual((await pub(s.base)).courses[0].instructor, '');
  } finally { s.stop(); }
});

test('折扣計算：依會員等級、每門課可調整、價格留空不計算；預設 8 折／6 折', async () => {
  const courses = require('../lib/courses');
  assert.deepStrictEqual(courses.priceFor({ price: 1980, discount_gold: 80, discount_diamond: 60 }, 'free'), { list: 1980, now: 1980, savePct: 0 });
  assert.deepStrictEqual(courses.priceFor({ price: 1980, discount_gold: 80, discount_diamond: 60 }, 'gold'), { list: 1980, now: 1580, savePct: 20 });
  assert.deepStrictEqual(courses.priceFor({ price: 1980, discount_gold: 80, discount_diamond: 60 }, 'diamond'), { list: 1980, now: 1190, savePct: 40 }, '沿用原版四捨五入到 10 元');
  assert.strictEqual(courses.priceFor({ price: null, discount_gold: 80, discount_diamond: 60 }, 'gold'), null);
  assert.strictEqual(courses.priceFor({ price: 3000, discount_gold: 100, discount_diamond: 100 }, 'diamond').savePct, 0, '100% 代表不打折');

  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const id1 = await mk(ad, { title: '預設折數', price: 2800 });
    const id2 = await mk(ad, { title: '自訂折數', price: 2000, discount_gold: 90, discount_diamond: 50 });
    const id3 = await mk(ad, { title: '洽詢價', price: null });
    const defaults = (await ad.req('GET', '/api/admin/courses')).data.courses.find(c => c.id === id1);
    assert.strictEqual(defaults.discount_gold, 80); assert.strictEqual(defaults.discount_diamond, 60);
    const m = await newMember(s.base, 2);
    const byTitle = r => Object.fromEntries(r.courses.map(c => [c.title, c.price]));
    let p = byTitle((await m.m.req('GET', '/api/courses')).data);
    assert.deepStrictEqual(p['預設折數'], { list: 2800, now: 2800, savePct: 0 }, '免費會員原價');
    assert.strictEqual(p['洽詢價'], null);
    // 開通金牌／鑽石（後台既有功能）
    assert.strictEqual((await ad.req('PATCH', `/api/admin/members/${m.id}`, { tier: 'gold', tier_expires_at: '2099-12-31' })).status, 200);
    p = byTitle((await m.m.req('GET', '/api/courses')).data);
    assert.deepStrictEqual(p['預設折數'], { list: 2800, now: 2240, savePct: 20 });
    assert.deepStrictEqual(p['自訂折數'], { list: 2000, now: 1800, savePct: 10 });
    await ad.req('PATCH', `/api/admin/members/${m.id}`, { tier: 'diamond', tier_expires_at: '2099-12-31' });
    p = byTitle((await m.m.req('GET', '/api/courses')).data);
    assert.deepStrictEqual(p['預設折數'], { list: 2800, now: 1680, savePct: 40 });
    assert.deepStrictEqual(p['自訂折數'], { list: 2000, now: 1000, savePct: 50 });
    // 前端不信任：未登入看到原價
    assert.strictEqual(byTitle(await pub(s.base))['預設折數'].now, 2800);
    void id3;
  } finally { s.stop(); }
});

test('排序：上移／下移、邊界不動、新課程排最後、刪除後前台順序正確', async () => {
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const a = await mk(ad, { title: 'A' }), b = await mk(ad, { title: 'B' }), c = await mk(ad, { title: 'C' });
    const order = async () => (await pub(s.base)).courses.map(x => x.title).join('');
    assert.strictEqual(await order(), 'ABC', '新課程排最後');
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${c}/move`, { direction: 'up' })).data.moved, true);
    assert.strictEqual(await order(), 'ACB');
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${a}/move`, { direction: 'down' })).data.moved, true);
    assert.strictEqual(await order(), 'CAB');
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${c}/move`, { direction: 'up' })).data.moved, false, '已在最前面，上移不動');
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${b}/move`, { direction: 'down' })).data.moved, false, '已在最後面，下移不動');
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/${a}/move`, { direction: 'sideways' })).status, 400);
    assert.strictEqual((await ad.req('POST', `/api/admin/courses/9999/move`, { direction: 'up' })).status, 404);
    const adminOrder = (await ad.req('GET', '/api/admin/courses')).data.courses.map(x => x.title).join('');
    assert.strictEqual(adminOrder, 'CAB', '後台列表順序與前台一致');
    await ad.req('POST', `/api/admin/courses/${a}/unpublish`, {});
    assert.strictEqual((await ad.req('DELETE', `/api/admin/courses/${a}`)).status, 200);
    assert.strictEqual(await order(), 'CB');
    const d = await mk(ad, { title: 'D' });
    assert.strictEqual(await order(), 'CBD');
    void d;
  } finally { s.stop(); }
});

test('刪除策略：已上架不可直接刪（409）、草稿可刪、不存在 404；下架可還原', async () => {
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const p = await mk(ad, { title: '上架中', status: 'published' });
    const d = await mk(ad, { title: '草稿', status: 'draft' });
    assert.strictEqual((await ad.req('DELETE', `/api/admin/courses/${p}`)).status, 409, '已上架不能直接刪');
    assert.strictEqual(countCourses(s.dbFile), 2);
    assert.strictEqual((await ad.req('DELETE', `/api/admin/courses/${d}`)).status, 200, '草稿可刪');
    assert.strictEqual((await ad.req('DELETE', `/api/admin/courses/${d}`)).status, 404, '刪過後 404');
    await ad.req('POST', `/api/admin/courses/${p}/unpublish`, {});
    await ad.req('POST', `/api/admin/courses/${p}/publish`, {});
    assert.deepStrictEqual((await pub(s.base)).courses.map(c => c.title), ['上架中'], '下架後可再上架（資料保留）');
  } finally { s.stop(); }
});

test('稽核：新增／編輯／上架／下架／排序／刪除都有 course.* 紀錄（誰、何時、哪門課）', async () => {
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const a = await mk(ad, { title: '稽核課程一', status: 'draft' });
    const b = await mk(ad, { title: '稽核課程二', status: 'draft' });
    await ad.req('PUT', `/api/admin/courses/${a}`, valid({ title: '稽核課程一改', status: 'draft' }));
    await ad.req('POST', `/api/admin/courses/${a}/publish`, {});
    await ad.req('POST', `/api/admin/courses/${a}/move`, { direction: 'down' });
    await ad.req('POST', `/api/admin/courses/${a}/unpublish`, {});
    await ad.req('DELETE', `/api/admin/courses/${a}`);
    await ad.req('POST', '/api/admin/courses', valid({ title: 'x'.repeat(101) })); // 失敗不應有紀錄
    const logs = (await ad.req('GET', '/api/admin/audit')).data.logs.filter(l => /^course\./.test(l.action));
    const acts = logs.map(l => l.action + '|' + l.target);
    for (const x of [`course.create|course:${a}`, `course.create|course:${b}`, `course.update|course:${a}`, `course.publish|course:${a}`, `course.move|course:${a}`, `course.unpublish|course:${a}`, `course.delete|course:${a}`])
      assert.ok(acts.includes(x), '缺少稽核：' + x);
    assert.strictEqual(logs.length, 7, '失敗的請求不寫稽核');
    assert.ok(logs.every(l => l.actor && l.created_at), '每筆有操作者與時間');
    assert.ok(logs.find(l => l.action === 'course.delete').detail.includes('稽核課程一改'), '刪除紀錄留下課程名稱，事後可追');
  } finally { s.stop(); }
});

test('XSS：後台與前台顯示課程文字一律逸出（以真實程式碼在模擬 DOM 中執行）', async () => {
  const PAY = ['<img src=x onerror=alert(1)>', '"><script>alert(2)</script>', "'><svg onload=alert(3)>", '<b onmouseover=alert(4)>x</b>'];
  const s = await startServer();
  try {
    const ad = await adminClient(s.base);
    const id = await mk(ad, { title: PAY[0], instructor: PAY[1], summary: PAY[2], outline: [PAY[3], PAY[0]], category: '法規' });
    // 伺服器以 JSON 原樣保存（逸出是顯示端的責任），確認資料真的帶著 payload
    const stored = (await pub(s.base)).courses[0];
    assert.strictEqual(stored.title, PAY[0]);
    // 判斷「可執行」：先拿掉所有雙引號屬性值（逸出後的文字落在值內是安全的），剩下的不得有危險標籤或 on* 事件屬性。
    // 若逸出失敗（payload 的引號跳出屬性），跳出的標籤會暴露在外而被抓到。
    const danger = /^<(img|script|svg|iframe|object|embed)\b|\son[a-z]+\s*=/i;
    const strip = html => String(html).replace(/="[^"]*"/g, '=""');
    const tagsOf = html => strip(html).match(/<[a-zA-Z][^>]*>/g) || []; // 只檢查真正的標籤（文字節點裡逸出後的 &lt;…&gt; 不算）
    const raw = html => tagsOf(html).some(t => danger.test(t));
    const raw_find = { exec: 0, [Symbol.match]: html => tagsOf(html).filter(t => danger.test(t)) };

    // ---- 前台（app.js 的課程區塊）----
    const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
    const seg = appJs.slice(appJs.indexOf('/*==================== 包租公致富學院'), appJs.indexOf('/*==================== 緊急服務'));
    const els = {}; const el = id => els[id] || (els[id] = { id, innerHTML: '', querySelectorAll() { return []; }, querySelector() { return null; } });
    let modalHtml = '';
    const ctx = vm.createContext({ document: { getElementById: el, querySelector: () => null }, window: {}, openModal: (t, h) => { modalHtml = h; }, console });
    vm.runInContext(seg + '\nthis.__api = { fgjSetCourses: window.fgjSetCourses, openCourse };', ctx);
    ctx.__api.fgjSetCourses((await pub(s.base)).courses, 'ready');
    const listHtml = els.courseList.innerHTML + els.schoolChips.innerHTML;
    assert.ok(listHtml.includes('&lt;img'), '列表有逸出後的文字');
    assert.ok(!raw(listHtml), '前台列表沒有任何可執行標籤：' + listHtml.slice(0, 200));
    ctx.__api.openCourse(id);
    assert.ok(modalHtml.includes('&lt;script&gt;') && !raw(modalHtml), '前台課程詳情已逸出');
    // 未填講師不顯示講師列
    ctx.__api.fgjSetCourses([{ id: 1, category: '法規', title: '無講師', instructor: '', hours: null, summary: '', outline: [], price: null, discounts: { gold: 80, diamond: 60 }, enrollMode: 'line' }], 'ready');
    assert.ok(!els.courseList.innerHTML.includes('class="cby"'), '講師空白就不輸出講師列');
    assert.ok(els.courseList.innerHTML.includes('價格請洽客服'));
    ctx.__api.fgjSetCourses([], 'ready');
    assert.ok(els.courseList.innerHTML.includes('課程準備中'), '沒有課程顯示「課程準備中」');
    ctx.__api.fgjSetCourses([], 'error');
    assert.ok(els.courseList.innerHTML.includes('暫時無法載入') && !els.courseList.innerHTML.includes('課程準備中'));

    // ---- 後台（admin.js 課程管理列表與表單）----
    const adminJs = fs.readFileSync(path.join(ROOT, 'views/admin/admin.js'), 'utf8');
    const aels = {}; const ael = id => aels[id] || (aels[id] = { id, innerHTML: '', textContent: '', value: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {} });
    const handlers = [];
    const adminRows = (await ad.req('GET', '/api/admin/courses')).data;
    const fakeFetch = async url => {
      const u = String(url);
      const body = u.endsWith('/api/session') ? { csrfToken: 'x' } : u.endsWith('/api/admin/me') ? { name: 'a', email: 'a@b' } : u.endsWith('/api/admin/courses') ? adminRows : {};
      return { ok: true, status: 200, json: async () => body };
    };
    const actx = vm.createContext({ document: { getElementById: ael, querySelectorAll: () => [], addEventListener: (t, h) => { if (t === 'click') handlers.push(h); }, createElement: () => ({}) }, fetch: fakeFetch, window: {}, location: {}, alert() {}, confirm: () => true, URLSearchParams, Intl, console });
    vm.runInContext(adminJs, actx);
    await new Promise(r => setTimeout(r, 50));
    const click = async t => { for (const h of handlers) h({ target: { closest: () => t } }); await new Promise(r => setTimeout(r, 50)); };
    await click({ dataset: { sec: 'courses' }, id: '' });
    const view = aels.view.innerHTML;
    assert.ok(view.includes('&lt;img') && !raw(view), '後台課程列表已逸出：' + view.slice(0, 300));
    assert.ok(view.includes('data-act="comove"') && view.includes('data-act="coedit"'), '列表有排序與編輯按鈕');
    await click({ dataset: { act: 'coedit', i: '0' }, id: '' });
    const form = aels.md.innerHTML;
    assert.ok(form.includes('&lt;img'), '後台編輯表單有逸出後的文字');
    assert.ok(!raw(form), '後台編輯表單沒有可執行標籤：' + (form.match(raw_find) || [''])[0]);
  } finally { s.stop(); }
});

test('報名導向：LINE 模式給既有公開連結（免登入）；人工匯款需登入、匯款資訊只來自環境變數、公開列表不含匯款資訊', async () => {
  const s = await startServer(); // 未設定 MANUAL_PAY_INFO
  try {
    const ad = await adminClient(s.base);
    const line = await mk(ad, { title: 'LINE 課', enroll_mode: 'line' });
    const man = await mk(ad, { title: '匯款課', enroll_mode: 'manual', price: 2000 });
    const anon = new Client(s.base); await anon.session();
    let r = await anon.req('GET', `/api/courses/${line}/enroll`);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.data, { mode: 'line', title: 'LINE 課', lineId: '@720makfu', lineUrl: 'https://lin.ee/TMsTOY1' });
    assert.strictEqual((await anon.req('GET', `/api/courses/${man}/enroll`)).status, 401, '匯款說明需要登入');
    const m = await newMember(s.base, 5);
    r = await m.m.req('GET', `/api/courses/${man}/enroll`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.mode, 'manual'); assert.strictEqual(r.data.configured, false); assert.strictEqual(r.data.payInfo, ''); assert.strictEqual(r.data.amount, 2000);
    assert.strictEqual((await ad.req('GET', `/api/courses/${man}/enroll`)).status, 403, '管理員帳號不可用會員功能');
    assert.ok(!JSON.stringify((await pub(s.base))).includes('payInfo'), '公開列表不含匯款資訊欄位');
  } finally { s.stop(); }
  const s2 = await startServer({ extraEnv: { MANUAL_PAY_INFO: FAKE_PAY } });
  try {
    const ad = await adminClient(s2.base);
    const man = await mk(ad, { title: '匯款課', enroll_mode: 'manual', price: 2000 });
    const m = await newMember(s2.base, 6);
    const r = await m.m.req('GET', `/api/courses/${man}/enroll`);
    assert.strictEqual(r.data.configured, true); assert.strictEqual(r.data.payInfo, FAKE_PAY);
    const anonList = JSON.stringify(await pub(s2.base)) + JSON.stringify((await new Client(s2.base).req('GET', '/api/config')).data);
    assert.ok(!anonList.includes('測試銀行'), '匯款資訊不會出現在公開 API');
    assert.ok(!s2.logs.text.includes('測試銀行'), '日誌不含匯款資訊');
  } finally { s2.stop(); }
});

test('公開 API 限流：超過每分鐘 120 次回 429', async () => {
  const s = await startServer();
  try {
    const c = new Client(s.base);
    let last = 200, got429 = false;
    for (let i = 0; i < 130 && !got429; i++) { last = (await c.req('GET', '/api/courses')).status; if (last === 429) got429 = true; }
    assert.ok(got429, '應觸發 429');
  } finally { s.stop(); }
});

test('既有資料庫（沒有 courses 表）啟動 migration 成功、不丟資料；之後重啟不重置、不重複種資料', async () => {
  const s = await startServer();
  let dbFile, memberId;
  try {
    const m = await newMember(s.base, 7);
    memberId = m.id; dbFile = s.dbFile;
    const ad = await adminClient(s.base);
    await ad.req('PATCH', `/api/admin/members/${m.id}`, { tier: 'gold', tier_expires_at: '2099-12-31' });
  } finally { s.stop(); }
  await new Promise(r => setTimeout(r, 400));
  let d = new Database(dbFile);
  d.pragma('wal_checkpoint(TRUNCATE)');
  d.exec('DROP TABLE courses');
  const before = { users: d.prepare('SELECT COUNT(*) c FROM users').get().c, audit: d.prepare('SELECT COUNT(*) c FROM audit_log').get().c, hash: d.prepare('SELECT password_hash h FROM users WHERE id=?').get(memberId).h };
  assert.ok(!d.prepare("SELECT name FROM sqlite_master WHERE name='courses'").get(), '模擬舊版（無 courses 表）');
  d.close();
  const s2 = await startServer({ dbFile });
  let id;
  try {
    assert.strictEqual(countCourses(dbFile), 0, '補表後為空表');
    const d2 = new Database(dbFile, { readonly: true });
    assert.strictEqual(d2.prepare('SELECT password_hash h FROM users WHERE id=?').get(memberId).h, before.hash, '既有會員資料不變');
    assert.ok(d2.prepare('SELECT COUNT(*) c FROM users').get().c >= before.users && d2.prepare('SELECT COUNT(*) c FROM audit_log').get().c >= before.audit, '既有資料筆數未減少');
    d2.close();
    id = await mk(await adminClient(s2.base), { title: '重啟後仍在' });
  } finally { s2.stop(); }
  await new Promise(r => setTimeout(r, 400));
  const s3 = await startServer({ dbFile });
  try {
    assert.deepStrictEqual((await pub(s3.base)).courses.map(c => c.title), ['重啟後仍在'], '重啟不重置、不重複種資料');
    assert.ok(!/error/i.test(s3.logs.text));
    void id;
  } finally { s3.stop(); }
});

test('舊版寫死內容已移除：8 門示範課程、示範講師、折扣、「我的課程」假進度、「導向付款（展示）」', async () => {
  const s = await startServer();
  try {
    const c = new Client(s.base);
    const js = (await c.req('GET', '/js/app.js')).data, html = (await c.req('GET', '/app.html')).data, bridge = (await c.req('GET', '/js/bridge.js')).data;
    const all = js + html + bridge;
    for (const t of ['const COURSES=[', 'const MYC=', 'const DISC=', '張OO', '李OO', '陳OO', '王OO', '劉OO', '黃OO', '吳OO', '執業 15 年', '管理 300 戶', 'prog:60', 'prog:25', '剩 2 堂', '剩 6 堂',
      '租賃專法實務解析 — 房東必懂的 20 條', '房屋租賃契約擬定實戰班', '包租代管創業經營班', '導向付款（展示）', '已加入購物車', '已加入收藏', 'id="myCourses"', '我的課程（進行中）', '鑽石 6 折', '8 堂法規', '含實體班與線上回放'])
      assert.ok(!all.includes(t), '不應再出現：' + t);
    assert.ok(bridge.includes("api('GET', '/api/courses')"), '前台改讀公開 API');
    assert.ok(html.includes('id="courseList"'), '課程商城容器仍在');
    const banned = ['以我20年經驗', '做包租代管20年', '千戶包租公', '穩賺不賠', '20 年經驗', '將近 20 年'];
    const files = ['lib/courses.js', 'server.js', 'views/admin/admin.js', 'public/js/bridge.js'].map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n') + js + html;
    for (const w of banned) assert.ok(!files.includes(w), '不含禁用詞：' + w);
  } finally { s.stop(); }
});
