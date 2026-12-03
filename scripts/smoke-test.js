/* 本機自動測試：node scripts/smoke-test.js（會啟動一個使用暫存資料庫的伺服器） */
'use strict';
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os');
const PORT = 3100 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-'));
const ADMIN_EMAIL = 'admin@test.local', ADMIN_PW = 'TestAdmin12345';
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log('  ✅', name); } else { fail++; console.log('  ❌', name); } }

class Client {
  constructor(base = BASE) { this.base = base; this.jar = {}; this.csrf = null; }
  cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body, extra = {}) {
    const h = { Cookie: this.cookie(), ...(extra.headers || {}) };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf && !extra.noCsrf) h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(this.base + url, { method, headers: h, body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined, redirect: 'manual' });
    (r.headers.getSetCookie?.() || []).forEach(c => { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/.test(c)) delete this.jar[k]; else this.jar[k] = v; });
    let data = null; const t = await r.text(); try { data = JSON.parse(t); } catch { data = t; }
    return { status: r.status, data, headers: r.headers };
  }
  async session() { const r = await this.req('GET', '/api/session'); this.csrf = r.data.csrfToken; return r.data; }
}

(async () => {
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(PORT), DB_FILE: path.join(tmp, 'test.sqlite'), PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, PAYMENT_PROVIDER: 'mock', ALLOW_MOCK_PAYMENT: 'true', PAYMENT_WEBHOOK_SECRET: 'test-secret-0123456789abcdef', GEMINI_API_KEY: '' };
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let srv2, tmp2, srv3, tmp3, srv4, srv5, srv6, srv7;
  try {
    console.log('\n[1] 後台未登入不可進入');
    const anon = new Client();
    let r = await anon.req('GET', '/admin'); ok(r.status === 302 && r.headers.get('location') === '/admin/login', 'GET /admin → 轉址登入頁');
    r = await anon.req('GET', '/admin/admin.js'); ok(r.status === 302, 'GET /admin/admin.js → 轉址（後台程式也不外流）');
    r = await anon.req('GET', '/admin.html'); ok(r.status === 302, '舊網址 /admin.html → 轉址');
    r = await anon.req('GET', '/api/admin/stats'); ok(r.status === 401, 'GET /api/admin/stats → 401');
    r = await anon.req('GET', '/api/admin/members'); ok(r.status === 401, 'GET /api/admin/members → 401');
    r = await anon.req('GET', '/admin/login'); ok(r.status === 200, '登入頁可開啟');

    console.log('\n[2] 安全標頭與金鑰');
    r = await anon.req('GET', '/app.html');
    ok(r.status === 200, '前台 app.html 可開啟');
    const hiddenMarks = ['內部標示', '未經律師審閱、未發布', '草稿，尚待'];
    function hasHidden(html) { return hiddenMarks.some(s => String(html).includes(s)); }
    r = await anon.req('GET', '/terms.html');
    ok(r.status === 200 && !hasHidden(r.data) && !String(r.data).includes('draft-banner'), '服務條款頁可開啟且不含內部標示與草稿固定條');
    ok(String(r.data).includes('服務條款 v0.8') && !String(r.data).includes('▼▼▼ 以下為內部起草說明，正式版整段刪除 ▼▼▼') && !String(r.data).includes('待阿法提供'), '服務條款頁含 v0.8 原文入口、無占位句');
    r = await anon.req('GET', '/privacy.html');
    ok(r.status === 200 && !hasHidden(r.data) && !String(r.data).includes('draft-banner'), '隱私權政策頁可開啟且不含內部標示與草稿固定條');
    ok(String(r.data).includes('隱私權政策 v0.6') && !String(r.data).includes('▼▼▼ 以下為內部起草說明，正式版整段刪除 ▼▼▼') && !String(r.data).includes('待阿法提供'), '隱私權政策頁含 v0.6 原文入口、無占位句');
    const prices = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/prices.json'), 'utf8'));
    const priceNotice = '草稿內價格與功能說明僅供參考，實際價格以 App 為準（金牌月 '
      + prices.plans.gold.monthly + '／年 ' + prices.plans.gold.yearly
      + '、鑽石月 ' + prices.plans.diamond.monthly + '／年 ' + prices.plans.diamond.yearly
      + '），待確認。';
    const termsHtml = (await anon.req('GET', '/terms.html')).data;
    const privacyHtml = (await anon.req('GET', '/privacy.html')).data;
    ok(String(termsHtml).includes(priceNotice), '服務條款頁含價格以 App 為準標示，數字與 prices.json 一致');
    ok(String(privacyHtml).includes(priceNotice), '隱私權政策頁含價格以 App 為準標示，數字與 prices.json 一致');
    ok(String(termsHtml).includes('文字版本：勾選 '), '服務條款頁含版次文字行');
    ok(String(privacyHtml).includes('文字版本：勾選 '), '隱私權政策頁含版次文字行');
    const appHtml = (await anon.req('GET', '/app.html')).data;
    const loginHtml = (await anon.req('GET', '/admin/login')).data;
    ok(!hasHidden(appHtml) && !hasHidden(loginHtml), '前台與後台登入頁也不含內部標示或草稿固定條字樣');
    ok(/script-src 'self'/.test(r.headers.get('content-security-policy') || ''), 'CSP 標頭存在');
    ok(r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('x-frame-options'), 'nosniff / X-Frame-Options');
    const js = (await anon.req('GET', '/js/app.js')).data;
    const bridge = (await anon.req('GET', '/js/bridge.js')).data;
    ok(!/AQ\.[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|generativelanguage/.test(String(r.data) + js), '前端不含任何 API 金鑰或直連 Gemini');
    ok(!String(appHtml).includes('包租代管租金補貼加碼') && !String(js).includes('const NEWS=[') && !String(js).includes('房管家法務專欄'), '前台已移除寫死示範新聞');
    ok(String(appHtml).includes('dailyReportList') && String(js).includes('今日尚無更新'), '前台空狀態為「今日尚無更新」');
    const oldPriceMarks = ['目前：金牌會員（月繳 $500）', '目前：鑽石會員（月繳 $1,000）', '原價 $500', '原價 $1,000', '年繳方案較月繳節省 60%'];
    ok(!oldPriceMarks.some(t => String(js).includes(t) || String(bridge).includes(t)), '前台 JS 不含已作廢的會員價格文字');
    const oldCourseMarks = ['租賃專法實務解析', '房屋租賃契約擬定實戰班', '包租代管創業經營班', '導向付款（展示）', '剩 2 堂', '已完成 60%'];
    ok(!oldCourseMarks.some(t => String(js).includes(t) || String(appHtml).includes(t) || String(bridge).includes(t)), '前台已移除寫死的示範課程與「我的課程」假進度');
    ok(String(js).includes('課程準備中') && String(bridge).includes("'/api/courses'"), '前台課程改讀公開 API，空清單顯示「課程準備中」');
    r = await anon.req('GET', '/api/courses'); ok(r.status === 200 && Array.isArray(r.data.courses) && r.data.courses.length === 0, '公開課程 API：預設空陣列（不種示範課程）');
    r = await anon.req('GET', '/api/admin/courses'); ok(r.status === 401, '後台課程 API 未登入 → 401');
    r = await anon.req('GET', '/admin/login'); ok(/script-src-attr 'none'/.test(r.headers.get('content-security-policy') || ''), '後台使用更嚴格 CSP');

    console.log('\n[3] 註冊 / CSRF / 驗證');
    const m = new Client();
    r = await m.req('POST', '/api/auth/register', { name: '測試', phone: '0900000001', email: 't1@example.com', password: 'abc12345', password2: 'abc12345', agree: true });
    ok(r.status === 403, '沒有 CSRF token → 403');
    await m.session();
    r = await m.req('POST', '/api/auth/register', { name: '測試', phone: '0900000001', email: 't1@example.com', password: '12345678', password2: '12345678', agree: true });
    ok(r.status === 400, '弱密碼（無英文）→ 400');
    r = await m.req('POST', '/api/auth/register', { name: '測試', phone: '123', email: 't1@example.com', password: 'abc12345', password2: 'abc12345', agree: true });
    ok(r.status === 400, '手機格式錯誤 → 400');
    r = await m.req('POST', '/api/auth/register', { name: '測試', phone: '0900000001', email: 't1@example.com', password: 'abc12345', password2: 'abc12345', agree: false });
    ok(r.status === 400, '未勾選同意條款 → 400');
    r = await m.req('POST', '/api/auth/register', { name: '測試會員', phone: '0900-000-001', email: 'T1@example.com', identity: '房東（自有房屋出租）', password: 'abc12345', password2: 'abc12345', agree: true });
    ok(r.status === 200 && r.data.user.tier === 'free', '註冊成功，預設免費');
    ok(r.data.user.email !== 't1@example.com' && r.data.user.phone.includes('*'), '回傳的個資已遮罩');
    r = await m.req('POST', '/api/auth/register', { name: 'x', phone: '0900000001', email: 'other@example.com', password: 'abc12345', password2: 'abc12345', agree: true }, { noCsrf: false });
    await m.session();
    r = await m.req('POST', '/api/auth/register', { name: 'x', phone: '0900000001', email: 'other@example.com', password: 'abc12345', password2: 'abc12345', agree: true });
    ok(r.status === 409, '重複手機 → 409');
    r = await m.req('POST', '/api/auth/logout', {}); await m.session();
    r = await m.req('POST', '/api/auth/login', { account: 't1@example.com', password: 'wrong1234' }); ok(r.status === 401, '錯誤密碼 → 401');
    r = await m.req('POST', '/api/auth/login', { account: '0900-000-001', password: 'abc12345' }); ok(r.status === 200, '以手機登入成功');
    await m.session();
    r = await m.req('POST', '/api/auth/logout', {}, { headers: { Origin: 'https://evil.example' } }); ok(r.status === 403, '跨站 Origin → 403');

    console.log('\n[4] 會員不可進後台');
    r = await m.req('GET', '/api/admin/stats'); ok(r.status === 403, '會員呼叫後台 API → 403');
    r = await m.req('GET', '/admin'); ok(r.status === 302, '會員開 /admin → 轉址');
    r = await m.req('POST', '/api/admin/login', { account: 't1@example.com', password: 'abc12345' }); ok(r.status === 401, '會員帳號用後台登入 → 拒絕');
    await m.session();

    console.log('\n[5] AI 代理（無金鑰 → 模擬）');
    r = await m.req('POST', '/api/ai/chat', { messages: [{ role: 'user', text: '房客欠租怎麼辦' }] }); ok(r.status === 403, '免費會員使用 AI → 403');

    console.log('\n[6] 升級流程（金流 stub）');
    r = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' });
    ok(r.status === 200 && r.data.order.status === 'pending' && r.data.checkout.url.startsWith('/pay/mock/'), '建立訂單 → 待付款，導向模擬付款頁');
    const orderNo = r.data.order.order_no;
    r = await m.req('GET', '/api/me'); ok(r.data.user.tier === 'free', '尚未付款 → 仍是免費');
    r = await m.req('POST', '/api/orders', { plan: 'platinum', cycle: 'monthly' }); ok(r.status === 400, '不存在的方案 → 400');
    const fake = JSON.stringify({ orderNo, status: 'paid' });
    r = await anon.req('POST', '/api/payments/webhook/mock', fake, { headers: { 'X-Mock-Signature': 'deadbeef' } }); ok(r.status === 400, '偽造 webhook（簽章錯）→ 400');
    r = await m.req('GET', '/api/me'); ok(r.data.user.tier === 'free', '偽造通知後仍是免費');
    r = await m.req('POST', `/api/pay/mock/${orderNo}/complete`, { result: 'paid' }); ok(r.status === 200 && r.data.status === 'paid', '模擬付款成功 → webhook 驗簽 → 已付款');
    r = await m.req('GET', '/api/me'); ok(r.data.user.tier === 'gold', '會員已升級金牌');
    const exp1 = r.data.user.tierExpiresAt;
    r = await m.req('POST', `/api/pay/mock/${orderNo}/complete`, { result: 'paid' });
    r = await m.req('GET', '/api/me'); ok(r.data.user.tierExpiresAt === exp1, '重複通知不重複加值（冪等）');

    console.log('\n[7] AI 代理（金牌）與限流');
    r = await m.req('POST', '/api/ai/chat', { messages: [{ role: 'user', text: '房客欠租怎麼辦' }] });
    ok(r.status === 403 && /勾選確認/.test(r.data.error || ''), '未確認免責不得送出問題');
    r = await m.req('POST', '/api/ai/disclaimer-ack');
    ok(r.status === 200 && r.data.user.disclaimerAcked && r.data.user.disclaimerAckVersion, '確認免責並記錄文字版本');
    r = await m.req('POST', '/api/ai/chat', { messages: [{ role: 'user', text: '房客欠租怎麼辦' }] });
    ok(r.status === 200 && r.data.mode === 'mock' && /測試模式/.test(r.data.reply) && !r.data.emergencyAlert, '金牌會員取得模擬回覆（未設金鑰）');
    r = await m.req('POST', '/api/ai/chat', { messages: [{ role: 'user', text: 'x'.repeat(2001) }] }); ok(r.status === 400, '超長訊息 → 400');
    let last; for (let i = 0; i < 5; i++) last = await m.req('POST', '/api/ai/chat', { messages: [{ role: 'user', text: '第' + i + '題' }] });
    ok(last.status === 429, '金牌每分鐘上限 5 次 → 第 6 次 429');

    console.log('\n[8] 鑽石預約');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date: '2099-01-01', slot: '13:00-13:30', summary: '測試預約內容' }); ok(r.status === 403, '金牌預約 → 403');
    r = await m.req('POST', '/api/orders', { plan: 'diamond', cycle: 'yearly' }); const o2 = r.data.order.order_no;
    await m.req('POST', `/api/pay/mock/${o2}/complete`, { result: 'paid' });
    r = await m.req('GET', '/api/me'); ok(r.data.user.tier === 'diamond', '付款後升級鑽石');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date: '2020-01-01', slot: '13:00-13:30', summary: '測試預約內容' }); ok(r.status === 400, '過去日期 → 400');
    ok(r.data && r.data.error === '預約時間必須是明天之後，當天不能預約', '過去日期錯誤文案為「當天不能預約」');
    const taipeiToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const g = typ => taipeiToday.find(p => p.type === typ).value;
    const todayYmd = g('year') + '-' + g('month') + '-' + g('day');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date: todayYmd, slot: '13:00-13:30', summary: '測試預約內容' });
    ok(r.status === 400 && r.data.error === '預約時間必須是明天之後，當天不能預約', '當天日期 → 400 且文案正確');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date: '2099-01-01', slot: '03:00-04:00', summary: '測試預約內容' }); ok(r.status === 400, '不存在時段 → 400');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date: '2099-01-01', slot: '09:00-09:30', summary: '測試預約內容' }); ok(r.status === 400, '不在清單的上午時段 09:00-09:30 → 400');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '租金／欠租糾紛', date: '2099-01-01', slot: '13:00-13:30', summary: '房客欠租三個月<script>alert(1)</script>' }); ok(r.status === 200, '鑽石會員預約成功');
    const expectSlots = ['10:00-10:30','10:30-11:00','11:00-11:30','11:30-12:00','13:00-13:30','13:30-14:00','14:00-14:30','14:30-15:00','15:00-15:30','15:30-16:00','16:00-16:30','16:30-17:00','17:00-17:30','17:30-18:00','18:00-18:30','18:30-19:00','19:00-19:30','19:30-20:00','20:00-20:30','20:30-21:00'];
    r = await m.req('GET', '/api/config');
    ok(Array.isArray(r.data.booking.slots) && r.data.booking.slots.length === 20, '設定檔時段數量為 20');
    ok(JSON.stringify(r.data.booking.slots) === JSON.stringify(expectSlots), '20 個時段文字與順序正確');
    ok(r.data.plans && r.data.plans.gold.monthly === 1 && r.data.plans.gold.yearly === 10, '/api/config 金牌為測試價 1／10');
    ok(r.data.plans.diamond.monthly === 2 && r.data.plans.diamond.yearly === 20, '/api/config 鑽石為測試價 2／20');
    r = await m.req('POST', '/api/bookings', { type: '電話諮詢', category: '其他', date: '2099-01-01', slot: '13:00-13:30', summary: '同日同時段第二筆申請' }); ok(r.status === 200, '同日同時段第二筆申請（待確認）仍可送出');
    r = await m.req('POST', '/api/orders', { plan: 'gold', cycle: 'monthly' }); ok(r.status === 409, '鑽石未到期時不可建立金牌訂單（G7）→ 409');
    r = await m.req('POST', '/api/orders', { plan: 'diamond', cycle: 'monthly' }); const o3 = r.data.order.order_no;
    await m.req('POST', `/api/pay/mock/${o3}/complete`, { result: 'fail' });
    r = await m.req('GET', '/api/me'); ok(r.data.user.tier === 'diamond' && r.data.orders.find(o => o.order_no === o3).status === 'failed', '付款失敗 → 訂單 failed，等級不變');

    console.log('\n[9] 管理員');
    const ad = new Client(); await ad.session();
    r = await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW }, { noCsrf: true }); ok(r.status === 403, '後台登入沒有 CSRF → 403');
    r = await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: 'wrongpassword1' }); ok(r.status === 401, '管理員錯誤密碼 → 401');
    r = await ad.req('POST', '/api/auth/login', { account: ADMIN_EMAIL, password: ADMIN_PW }); ok(r.status === 403, '管理員不可從前台登入');
    r = await ad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW });
    ok(r.status === 200, '管理員登入成功');
    const sidCookie = (r.headers.getSetCookie?.() || []).find(c => c.startsWith('fgj_sid=')) || '';
    ok(/HttpOnly/i.test(sidCookie) && /SameSite=Strict/i.test(sidCookie), '後台 Session Cookie 為 HttpOnly、SameSite=Strict');
    await ad.session();
    r = await ad.req('GET', '/admin'); ok(r.status === 200 && /後台管理系統 v2/.test(r.data), '登入後可開 /admin');
    r = await ad.req('GET', '/api/admin/stats'); ok(r.status === 200 && r.data.members === 1 && r.data.diamond === 1, '儀表板統計正確（1 位會員、1 位鑽石）');
    r = await ad.req('GET', '/api/admin/members'); const mem = r.data.members[0];
    ok(mem && mem.email === 't1@example.com' && mem.phone === '0900000001' && !mem.email.includes('*') && !mem.phone.includes('*') && !('password_hash' in mem), '會員列表明文顯示 Email／手機，不回傳密碼雜湊');
    ok('admin_note' in mem && mem.admin_note === '', '會員列表含空的備註欄');
    r = await ad.req('POST', `/api/admin/members/${mem.id}/reveal`, { reason: '客服核對' }); ok(r.data.email === 't1@example.com' && r.data.phone === '0900000001', '單筆查看 API 仍可用並回傳完整個資（留紀錄）');
    r = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: '包租公硬功夫學員' }); ok(r.status === 200, '管理員可寫會員備註');
    r = await ad.req('GET', '/api/admin/members'); ok(r.data.members[0].admin_note === '包租公硬功夫學員', '列表看得到剛寫的備註');
    r = await m.req('GET', '/api/me'); ok(!('admin_note' in r.data.user) && !JSON.stringify(r.data).includes('admin_note') && !JSON.stringify(r.data).includes('包租公硬功夫學員'), '會員 /api/me 不含備註欄與備註內容');
    r = await m.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 'hack' }); ok(r.status === 403, '一般會員不可改備註');
    r = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { admin_note: 'x'.repeat(501) }); ok(r.status === 400, '備註超過 500 字 → 400');
    r = await ad.req('GET', '/api/admin/members'); ok(r.data.members[0].admin_note === '包租公硬功夫學員', '超長寫入失敗後原備註不變');
    r = await ad.req('PATCH', `/api/admin/members/${mem.id}`, { tier: 'gold', tier_expires_at: null }); ok(r.status === 400, '付費等級未給到期日 → 400');
    r = await ad.req('GET', '/api/admin/orders'); ok(r.data.orders.length === 3, '訂單列表 3 筆');
    r = await ad.req('GET', '/api/admin/revenue'); ok(r.data.total === 1 + 20 && r.data.count === 2, '營收報表 = 已付款訂單加總（測試價 1+20）');
    r = await ad.req('GET', '/api/admin/bookings');
    const pending = (r.data.bookings || []).filter(b => b.status === 'pending' && b.date === '2099-01-01' && b.slot === '13:00-13:30');
    ok(pending.length === 2, '後台看得到同日同時段兩筆待確認預約');
    r = await ad.req('PATCH', `/api/admin/bookings/${pending[0].id}`, { status: 'confirmed', admin_note: '已安排律師' }); ok(r.status === 200, '確認第一筆預約');
    r = await ad.req('PATCH', `/api/admin/bookings/${pending[1].id}`, { status: 'confirmed', admin_note: '重複確認' }); ok(r.status === 409, '同日同時段第二筆改已確認 → 409');
    r = await m.req('GET', '/api/bookings');
    ok(r.data.bookings.some(b => b.status === 'confirmed') && r.data.bookings.some(b => b.status === 'pending'), '前台一筆已確認、一筆仍待確認');
    r = await ad.req('POST', '/api/admin/kb', { category: '法規', title: '<img src=x onerror=alert(1)>', body: '內容', source_url: 'javascript:alert(1)', min_tier: 'free', published: true }); ok(r.status === 400, 'javascript: 連結 → 400');
    r = await ad.req('POST', '/api/admin/kb', { category: '實務', title: '付費條目', body: '付費內容', source_url: 'https://law.moj.gov.tw/', min_tier: 'gold', published: true }); ok(r.status === 200, '新增知識庫條目');
    const kid = r.data.id;
    r = await anon.req('GET', '/api/kb'); const lockedItem = r.data.articles.find(a => a.id === kid); ok(lockedItem && lockedItem.locked && lockedItem.body === '', '未登入看付費條目 → 只見標題、內容鎖住');
    r = await m.req('GET', '/api/kb'); ok(r.data.articles.find(a => a.id === kid).body === '付費內容', '鑽石會員看得到內容（前後台同步）');
    r = await ad.req('PUT', `/api/admin/kb/${kid}`, { category: '實務', title: '付費條目（改）', body: '新內容', source_url: '', min_tier: 'gold', published: false }); ok(r.status === 200, '編輯條目（下架）');
    r = await m.req('GET', '/api/kb'); ok(!r.data.articles.find(a => a.id === kid), '下架後前台不顯示');
    r = await ad.req('DELETE', `/api/admin/kb/${kid}`); ok(r.status === 200, '刪除條目');
    r = await ad.req('POST', '/api/admin/templates', { category: '通知書', name: '測試範本', description: '', fields: [{ k: 'a', l: '姓名' }], body: '你好 {{a}}', min_tier: 'gold', published: true }); ok(r.status === 200, '新增範本');
    r = await anon.req('GET', '/api/templates'); ok(r.data.templates.find(t => t.name === '測試範本').body === '', '未付費看不到範本內容');
    r = await m.req('GET', '/api/templates'); ok(r.data.templates.find(t => t.name === '測試範本').body === '你好 {{a}}', '付費會員取得範本內容');

    r = await anon.req('GET', '/api/daily-reports'); ok(r.status === 200 && Array.isArray(r.data.reports) && r.data.reports.length === 0, '尚無已發布日報時前台回空陣列');
    await anon.session();
    r = await anon.req('POST', '/api/admin/daily-reports', { title: 'x', category: '新聞', source_name: 's', source_url: 'https://example.com', body: 'b' });
    ok(r.status === 401, '未登入不能寫每日報');
    r = await m.req('POST', '/api/admin/daily-reports', { title: 'x', category: '新聞', source_name: 's', source_url: 'https://example.com', body: 'b' });
    ok(r.status === 403, '非管理員不能寫每日報');
    r = await ad.req('POST', '/api/admin/daily-reports', { title: '缺網址', category: '新聞', source_name: '來源', body: '內文' });
    ok(r.status === 400, '來源網址必填');
    r = await ad.req('POST', '/api/admin/daily-reports', { title: '惡意網址', category: '新聞', source_name: '來源', source_url: 'javascript:alert(1)', body: '內文' });
    ok(r.status === 400, 'javascript: 日報網址 → 400');
    const xssTitle = '<img src=x onerror=alert(1)>日報標題';
    const xssBody = '內文<script>alert(1)</script>';
    r = await ad.req('POST', '/api/admin/daily-reports', { title: xssTitle, summary: '摘要', body: xssBody, source_name: '測試來源', source_url: 'https://example.com/law', category: '政策變動', featured: true, status: 'draft' });
    ok(r.status === 200 && r.data.id, '新增日報草稿');
    const rid = r.data.id;
    r = await anon.req('GET', '/api/daily-reports'); ok(r.data.reports.length === 0, '草稿不會出現在前台');
    r = await ad.req('POST', `/api/admin/daily-reports/${rid}/publish`); ok(r.status === 200, '發布日報');
    r = await anon.req('GET', '/api/daily-reports');
    const lockedR = r.data.reports.find(x => x.id === rid);
    ok(lockedR && lockedR.locked && lockedR.title === xssTitle && lockedR.body === '' && lockedR.summary === '' && lockedR.source_url === '', '未登入／免費只見標題，完整內容鎖住');
    ok(lockedR.featured === true && lockedR.category === '政策變動', '熱門與類別正確');
    r = await m.req('GET', '/api/daily-reports');
    const paidR = r.data.reports.find(x => x.id === rid);
    ok(paidR && paidR.locked === false && paidR.body === xssBody && paidR.source_url.startsWith('https://example.com/law'), '鑽石會員看得到完整內容與原文網址');
    const free = new Client(); await free.session();
    r = await free.req('POST', '/api/auth/register', { name: '免費讀者', phone: '0900000008', email: 'free-news@example.com', password: 'abc12345', password2: 'abc12345', agree: true });
    ok(r.status === 200 && r.data.user.tier === 'free', '另註冊免費會員以測每日報鎖定');
    r = await free.req('GET', '/api/daily-reports');
    const freeR = r.data.reports.find(x => x.id === rid);
    ok(freeR && freeR.locked && freeR.body === '', '已登入免費會員仍鎖完整內容');
    r = await ad.req('POST', `/api/admin/daily-reports/${rid}/unpublish`); ok(r.status === 200, '下架日報');
    r = await m.req('GET', '/api/daily-reports'); ok(!r.data.reports.find(x => x.id === rid), '下架後前台不顯示');
    r = await ad.req('POST', '/api/admin/daily-reports/import', { reports: [{ title: '匯入測試', source_name: '來源', source_url: 'https://example.com', category: '新聞', body: '不應寫入' }] });
    ok(r.status === 403, '匯入 API 預設關閉');
    r = await ad.req('GET', '/api/admin/audit');
    const drLogs = r.data.logs.filter(l => String(l.action).startsWith('daily_report.'));
    ok(drLogs.some(l => l.action === 'daily_report.publish' && l.target === 'daily_report:' + rid), '操作紀錄含發布動作與對象 id');
    ok(drLogs.every(l => !String(l.detail || '').includes(xssBody) && !String(l.detail || '').includes('<script>')), '操作紀錄不寫入日報內文');
    r = await ad.req('DELETE', `/api/admin/daily-reports/${rid}`); ok(r.status === 200, '刪除日報');

    r = await ad.req('GET', '/api/admin/audit'); ok(r.data.logs.some(l => l.action === 'member.list_pii') && r.data.logs.some(l => l.action === 'member.reveal_pii') && r.data.logs.some(l => l.action === 'order.paid_webhook'), '操作紀錄含會員列表檢視、單筆查看與付款入帳');
    r = await ad.req('POST', '/api/ai/chat', { messages: [{ role: 'user', text: 'hi' }] }); ok(r.status === 403, '管理員帳號不可用會員 AI');
    r = await ad.req('POST', '/api/auth/logout', {}); r = await ad.req('GET', '/api/admin/stats'); ok(r.status === 401, '管理員登出後無法存取');

    console.log('\n[9b] 管理員重設會員密碼（基本把關；完整情境見 scripts/admin-pw-reset.test.js）');
    {
      const pa = new Client(); await pa.session();
      r = await pa.req('POST', '/api/admin/members/1/reset-password', {}); ok(r.status === 401, '未登入呼叫重設密碼 → 401');
      r = await m.req('POST', '/api/admin/members/1/reset-password', {}); ok(r.status === 403, '一般會員呼叫重設密碼 → 403');
      const pad = new Client(); await pad.session();
      r = await pad.req('POST', '/api/admin/login', { account: ADMIN_EMAIL, password: ADMIN_PW }); await pad.session();
      ok(r.status === 200, '管理員重新登入');
      r = await pad.req('POST', '/api/admin/members/1/reset-password', {}, { noCsrf: true }); ok(r.status === 403, '管理員沒有 CSRF → 403');
      r = await pad.req('POST', '/api/admin/members/99999/reset-password', {}); ok(r.status === 404, '不存在的會員 → 404');
      const forgot = (await anon.req('GET', '/app.html')).data;
      ok(String(forgot).includes('不會自動寄出重設密碼的信件或連結') && !String(forgot).includes('密碼重設連結已寄出'), '忘記密碼頁誠實說明人工重設、不自動寄信');
    }

    console.log('\n[10] 登入失敗鎖定');
    const bf = new Client(); await bf.session();
    let st;
    for (let i = 0; i < 5; i++) st = (await bf.req('POST', '/api/admin/login', { account: 'attacker@test.local', password: 'guess' + i + 'xxxxxxx' })).status;
    ok(st === 401, '同一帳號前 5 次錯誤登入 → 401');
    r = await bf.req('POST', '/api/admin/login', { account: 'attacker@test.local', password: 'guess5xxxxxxx' });
    ok(r.status === 429, '同一帳號第 6 次失敗 → 鎖定 429');
    r = await bf.req('POST', '/api/admin/login', { account: 'attacker@test.local', password: ADMIN_PW });
    ok(r.status === 429, '鎖定期間即使改猜密碼仍拒絕');

    console.log('\n[11] 未設定管理員環境變數時不自動建帳');
    tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-'));
    const PORT2 = PORT + 1, BASE2 = 'http://127.0.0.1:' + PORT2;
    const env2 = { ...env, PORT: String(PORT2), DB_FILE: path.join(tmp2, 'test.sqlite'), ADMIN_EMAIL: '', ADMIN_PASSWORD: '' };
    srv2 = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: env2, stdio: ['ignore', 'pipe', 'pipe'] });
    let log2 = ''; srv2.stdout.on('data', d => log2 += d); srv2.stderr.on('data', d => log2 += d);
    let up2 = false;
    for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE2 + '/api/health')).ok) { up2 = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
    ok(up2, '未設定管理員環境變數時伺服器仍啟動');
    ok(/沒有管理員帳號/.test(log2) && /不會自動建立測試帳號/.test(log2), '日誌有不含帳密的安全提示');
    ok(!log2.includes(ADMIN_PW) && !/已建立管理員帳號：/.test(log2), '日誌不印出密碼或帳號');
    const c2 = new Client(BASE2); await c2.session();
    r = await c2.req('POST', '/api/admin/login', { account: 'admin@example.com', password: ADMIN_PW });
    ok(r.status === 401, '沒有管理員時後台登入失敗');
    r = await c2.req('GET', '/admin'); ok(r.status === 302, '後台仍需登入');

    console.log('\n[12] 啟動時移除舊測試管理員，保留其他會員資料');
    const { open } = require('../lib/db');
    const Sec = require('../lib/security');
    function seedRetiredAdminDb(file, { extraAdminEmail = null, withAudit = false, failDelete = false } = {}) {
      const d = open(file);
      d.prepare("INSERT INTO users (role,name,email,password_hash) VALUES ('admin','測試管理員',?,?)")
        .run('admin@fgj-test.tw', Sec.hashPassword('OldTestAdmin12345'));
      const retiredId = d.prepare("SELECT id FROM users WHERE email='admin@fgj-test.tw'").get().id;
      if (extraAdminEmail) {
        d.prepare("INSERT INTO users (role,name,email,password_hash) VALUES ('admin','既有管理員',?,?)")
          .run(extraAdminEmail, Sec.hashPassword('KeepAdmin12345x'));
      }
      const mem = d.prepare("INSERT INTO users (role,name,email,phone,password_hash) VALUES ('member','留存會員',?,?,?)")
        .run('keep@example.com', '0900111222', Sec.hashPassword('abc12345'));
      d.prepare("INSERT INTO orders (order_no,user_id,plan,cycle,amount,currency,provider,status) VALUES ('KEEP1',?,'gold','monthly',1,'TWD','mock','paid')")
        .run(mem.lastInsertRowid);
      if (withAudit) {
        d.prepare("INSERT INTO audit_log (actor_id,action,target,detail,ip) VALUES (?,'admin.login',null,'seed','127.0.0.1')").run(retiredId);
        d.prepare("INSERT INTO login_attempts (ip,account,failed_at) VALUES ('127.0.0.1','admin@fgj-test.tw',?)").run(Date.now());
      }
      if (failDelete) {
        d.exec("CREATE TRIGGER fail_delete_retired_admin BEFORE DELETE ON users WHEN lower(OLD.email)='admin@fgj-test.tw' BEGIN SELECT RAISE(ABORT, 'test-forced-delete-failure'); END;");
      }
      d.close();
    }
    function userEmails(file) {
      const Database = require('better-sqlite3');
      const d = new Database(file, { readonly: true });
      const rows = d.prepare('SELECT email, role FROM users ORDER BY id').all();
      const orders = d.prepare("SELECT order_no FROM orders WHERE order_no='KEEP1'").all();
      const audits = d.prepare('SELECT actor_id, action FROM audit_log').all();
      const attempts = d.prepare("SELECT account FROM login_attempts WHERE lower(account)='admin@fgj-test.tw'").all();
      d.close();
      return { emails: rows.map(r => r.email), roles: rows, hasKeepOrder: orders.length === 1, audits, attempts };
    }
    async function waitHealth(base) {
      for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) return true; } catch {} await new Promise(r => setTimeout(r, 100)); }
      return false;
    }

    tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-'));
    const db3 = path.join(tmp3, 'a.sqlite');
    seedRetiredAdminDb(db3);
    const PORT3 = PORT + 2, BASE3 = 'http://127.0.0.1:' + PORT3;
    const NEW_ADMIN_EMAIL = 'new-admin@test.local', NEW_ADMIN_PW = 'NewAdmin12345x';
    const env3 = { ...env, PORT: String(PORT3), DB_FILE: db3, ADMIN_EMAIL: NEW_ADMIN_EMAIL, ADMIN_PASSWORD: NEW_ADMIN_PW };
    srv3 = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: env3, stdio: ['ignore', 'pipe', 'pipe'] });
    let log3 = ''; srv3.stdout.on('data', d => log3 += d); srv3.stderr.on('data', d => log3 += d);
    ok(await waitHealth(BASE3), '有舊測試管理員時伺服器仍啟動');
    ok(/已移除內建測試管理員帳號及其工作階段/.test(log3), '日誌記錄已移除測試管理員');
    ok(/已建立管理員帳號/.test(log3), '移除後若沒有其他管理員，依環境變數建立新帳號');
    ok(!/admin@fgj-test\.tw/.test(log3) && !log3.includes(NEW_ADMIN_PW) && !log3.includes('OldTestAdmin12345') && !log3.includes(NEW_ADMIN_EMAIL), '移除／建帳日誌不印出 email 或密碼');
    const snap3 = userEmails(db3);
    ok(!snap3.emails.includes('admin@fgj-test.tw'), '資料庫已沒有舊測試管理員');
    ok(snap3.emails.includes('keep@example.com') && snap3.hasKeepOrder, '其他會員與其訂單仍在');
    ok(snap3.emails.includes(NEW_ADMIN_EMAIL), '新環境變數帳號已建立');
    const c3 = new Client(BASE3); await c3.session();
    r = await c3.req('POST', '/api/admin/login', { account: 'admin@fgj-test.tw', password: 'OldTestAdmin12345' });
    ok(r.status === 401, '舊測試管理員無法再登入');
    r = await c3.req('POST', '/api/admin/login', { account: NEW_ADMIN_EMAIL, password: NEW_ADMIN_PW });
    ok(r.status === 200, '新環境變數帳號可登入');
    srv3.kill(); srv3 = null;

    const db4 = path.join(tmp3, 'b.sqlite');
    seedRetiredAdminDb(db4);
    const PORT4 = PORT + 3, BASE4 = 'http://127.0.0.1:' + PORT4;
    const env4 = { ...env, PORT: String(PORT4), DB_FILE: db4, ADMIN_EMAIL: '', ADMIN_PASSWORD: '' };
    srv4 = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: env4, stdio: ['ignore', 'pipe', 'pipe'] });
    let log4 = ''; srv4.stdout.on('data', d => log4 += d); srv4.stderr.on('data', d => log4 += d);
    ok(await waitHealth(BASE4), '移除舊測試管理員且未設環境變數時伺服器仍啟動');
    ok(/已移除內建測試管理員帳號及其工作階段/.test(log4), '日誌記錄已移除測試管理員（無環境變數）');
    ok(/沒有管理員帳號/.test(log4) && !/已建立管理員帳號/.test(log4), '環境變數無效時不建帳，並有安全提示');
    srv4.kill();
    const snap4 = userEmails(db4);
    ok(!snap4.emails.includes('admin@fgj-test.tw'), '無環境變數時舊測試管理員仍會被移除');
    ok(!snap4.roles.some(r => r.role === 'admin'), '環境變數無效時不會新建管理員');
    ok(snap4.emails.includes('keep@example.com') && snap4.hasKeepOrder, '無環境變數時其他會員與訂單仍在');
    ok(!/admin@fgj-test\.tw/.test(log4) && !log4.includes('OldTestAdmin12345'), '無環境變數的日誌也不印出 email 或密碼');

    const db5 = path.join(tmp3, 'c.sqlite');
    seedRetiredAdminDb(db5, { extraAdminEmail: 'keep-admin@test.local' });
    const PORT5 = PORT + 4, BASE5 = 'http://127.0.0.1:' + PORT5;
    const env5 = { ...env, PORT: String(PORT5), DB_FILE: db5, ADMIN_EMAIL: NEW_ADMIN_EMAIL, ADMIN_PASSWORD: NEW_ADMIN_PW };
    srv5 = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: env5, stdio: ['ignore', 'pipe', 'pipe'] });
    let log5 = ''; srv5.stdout.on('data', d => log5 += d); srv5.stderr.on('data', d => log5 += d);
    ok(await waitHealth(BASE5), '另有其他管理員時伺服器仍啟動');
    const snap5 = userEmails(db5);
    ok(!snap5.emails.includes('admin@fgj-test.tw'), '即使已有其他管理員，舊測試帳號仍會被移除');
    ok(snap5.emails.includes('keep-admin@test.local') && !snap5.emails.includes(NEW_ADMIN_EMAIL), '其他管理員保留，且不再依環境變數多建一個');
    ok(snap5.emails.includes('keep@example.com') && snap5.hasKeepOrder, '有其他管理員時會員與訂單仍在');
    const c5 = new Client(BASE5); await c5.session();
    r = await c5.req('POST', '/api/admin/login', { account: 'keep-admin@test.local', password: 'KeepAdmin12345x' });
    ok(r.status === 200, '既有的非測試管理員仍可登入');
    srv5.kill();

    const db6 = path.join(tmp3, 'd.sqlite');
    seedRetiredAdminDb(db6, { withAudit: true });
    const PORT6 = PORT + 5, BASE6 = 'http://127.0.0.1:' + PORT6;
    const env6 = { ...env, PORT: String(PORT6), DB_FILE: db6, ADMIN_EMAIL: NEW_ADMIN_EMAIL, ADMIN_PASSWORD: NEW_ADMIN_PW };
    srv6 = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: env6, stdio: ['ignore', 'pipe', 'pipe'] });
    let log6 = ''; srv6.stdout.on('data', d => log6 += d); srv6.stderr.on('data', d => log6 += d);
    ok(await waitHealth(BASE6), '舊測試管理員有稽核紀錄時伺服器仍啟動');
    ok(/已移除內建測試管理員帳號及其工作階段/.test(log6), '有稽核紀錄時仍會移除舊測試管理員');
    ok(/已建立管理員帳號/.test(log6), '有稽核紀錄且移除成功後依環境變數建立新帳號');
    const snap6 = userEmails(db6);
    ok(!snap6.emails.includes('admin@fgj-test.tw') && snap6.emails.includes(NEW_ADMIN_EMAIL), '有稽核紀錄時舊帳號已移除、新帳號已建立');
    ok(snap6.emails.includes('keep@example.com') && snap6.hasKeepOrder, '有稽核紀錄時其他會員與訂單仍在');
    ok(snap6.audits.length === 1 && snap6.audits[0].actor_id == null && snap6.audits[0].action === 'admin.login', '該帳號的稽核列保留，actor_id 改為空');
    ok(snap6.attempts.length === 0, '該帳號的登入嘗試紀錄已清除');
    ok(!/admin@fgj-test\.tw/.test(log6) && !log6.includes(NEW_ADMIN_PW) && !log6.includes(NEW_ADMIN_EMAIL), '有稽核紀錄時日誌仍不印出 email 或密碼');
    srv6.kill();

    const db7 = path.join(tmp3, 'e.sqlite');
    seedRetiredAdminDb(db7, { failDelete: true });
    const PORT7 = PORT + 6, BASE7 = 'http://127.0.0.1:' + PORT7;
    const env7 = { ...env, PORT: String(PORT7), DB_FILE: db7, ADMIN_EMAIL: NEW_ADMIN_EMAIL, ADMIN_PASSWORD: NEW_ADMIN_PW };
    srv7 = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: env7, stdio: ['ignore', 'pipe', 'pipe'] });
    let log7 = ''; srv7.stdout.on('data', d => log7 += d); srv7.stderr.on('data', d => log7 += d);
    ok(await waitHealth(BASE7), '移除失敗時伺服器仍啟動');
    ok(/移除內建測試管理員失敗，已略過/.test(log7), '移除失敗時只印安全訊息');
    ok(!/test-forced-delete-failure/.test(log7) && !/admin@fgj-test\.tw/.test(log7) && !log7.includes(NEW_ADMIN_PW), '移除失敗時日誌不含原始錯誤、email 或密碼');
    ok(!/已移除內建測試管理員帳號及其工作階段/.test(log7), '移除失敗時不會印成功訊息');
    const snap7 = userEmails(db7);
    ok(snap7.emails.includes('admin@fgj-test.tw'), '移除失敗時交易回滾，舊測試管理員仍在');
    ok(!snap7.emails.includes(NEW_ADMIN_EMAIL), '移除失敗且舊管理員仍在時，ensureAdmin 照常執行但不另建帳');
    ok(snap7.emails.includes('keep@example.com') && snap7.hasKeepOrder, '移除失敗時其他會員與訂單仍在');
    srv7.kill();
  } catch (e) { fail++; console.error(e); }
  finally {
    try { srv2 && srv2.kill(); } catch {}
    try { srv3 && srv3.kill(); } catch {}
    try { srv4 && srv4.kill(); } catch {}
    try { srv5 && srv5.kill(); } catch {}
    try { srv6 && srv6.kill(); } catch {}
    try { srv7 && srv7.kill(); } catch {}
    if (tmp2) try { fs.rmSync(tmp2, { recursive: true, force: true }); } catch {}
    if (tmp3) try { fs.rmSync(tmp3, { recursive: true, force: true }); } catch {}
    srv.kill();
    if (/AQ\.[A-Za-z0-9_-]{20,}|AIza/.test(log)) { fail++; console.log('  ❌ 伺服器日誌含金鑰'); }
    console.log(`\n結果：${pass} 通過，${fail} 失敗`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
  }
})();
