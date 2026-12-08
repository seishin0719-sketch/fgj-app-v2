'use strict';
/* 房管家 v2 伺服器：Express + SQLite */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const { open } = require('./lib/db');
const toolsDemo = require('./lib/tools-demo');
const S = require('./lib/security');
const ai = require('./lib/ai');
const payments = require('./lib/payments');
const legal = require('./lib/legal-copy');
const legalPages = require('./lib/legal-pages');
const dailyReports = require('./lib/daily-reports');
const dailyWriteToken = require('./lib/daily-report-write-token');
const manualPay = require('./lib/manual-pay');
const courses = require('./lib/courses');
const clock = require('./lib/clock');
const taipeiCal = require('./public/js/taipei-calendar.js');

// ---------- 設定 ----------
loadDotEnv(path.join(__dirname, '.env'));
const PROD = process.env.NODE_ENV === 'production';
const PORT = +process.env.PORT || 3000;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true' || PROD;
const DB_FILE = path.resolve(__dirname, process.env.DB_FILE || './data/fgj.sqlite');
const PRICES = JSON.parse(fs.readFileSync(path.resolve(__dirname, process.env.PRICES_FILE || './config/prices.json'), 'utf8'));
const PLANS = JSON.parse(fs.readFileSync(path.join(__dirname, 'config/plans.json'), 'utf8'));
// 金流模式（由設定決定，預設 manual＝人工收款）：
//  - manual：建立待付款訂單並顯示人工請款說明；訂單只能由後台管理員「人工對帳」改為已付款。
//  - mock：模擬付款，只供本機／測試。必須同時設定 ALLOW_MOCK_PAYMENT=true 且非 production 才會生效；
//          只設 PAYMENT_PROVIDER=mock 一律退回 manual（避免環境變數殘留造成免費升級）。
//  - ecpay／newebpay：尚未實作。
const REQUESTED_PROVIDER = String(process.env.PAYMENT_PROVIDER || 'manual').trim().toLowerCase();
const MOCK_ALLOWED = process.env.ALLOW_MOCK_PAYMENT === 'true' && process.env.NODE_ENV !== 'production';
const KNOWN_PROVIDERS = ['manual', 'mock', 'ecpay', 'newebpay'];
const PAYMENT_PROVIDER = !KNOWN_PROVIDERS.includes(REQUESTED_PROVIDER) ? 'manual'
  : (REQUESTED_PROVIDER === 'mock' && !MOCK_ALLOWED) ? 'manual' : REQUESTED_PROVIDER;
const MOCK_PAY_ENABLED = PAYMENT_PROVIDER === 'mock';
const MANUAL_PAY_INFO = manualPay.payInfoFromEnv(process.env);
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const ADMIN_SESSION_TTL_MS = 4 * 3600 * 1000; // 後台登入有效期上限 4 小時
const RETIRED_TEST_ADMIN_EMAIL = 'admin@fgj-test.tw';
const TIER_RANK = { free: 0, gold: 1, diamond: 2 };
const LOWER_TIER_MSG = '此會員目前有尚未到期的較高等級，不能開通較低等級的訂單（會縮短原有期限）。此訂單未開通，請改以退款／取消訂單處理，或先與客戶確認。';

if (REQUESTED_PROVIDER !== PAYMENT_PROVIDER) console.warn(`[警告] PAYMENT_PROVIDER=${KNOWN_PROVIDERS.includes(REQUESTED_PROVIDER) ? REQUESTED_PROVIDER : '（未知值）'} 未啟用（模擬金流需 ALLOW_MOCK_PAYMENT=true 且非 production），已改用人工收款（manual）。`);
if (PAYMENT_PROVIDER === 'manual' && !MANUAL_PAY_INFO) console.warn('[警告] 人工收款模式但 MANUAL_PAY_INFO 未設定：會員會看到「匯款資訊尚未設定，請聯絡客服」。');
if (PROD && !COOKIE_SECURE) console.warn('[警告] production 必須使用 HTTPS 與 COOKIE_SECURE=true');

console.log(`[初始化] 資料庫位於 /var/data 掛載磁碟下：${DB_FILE.startsWith('/var/data/') ? '是' : '否'}`); // 只印是／否，不印路徑
const db = open(DB_FILE);
const SERVER_SECRET = loadOrCreateSecret(path.join(path.dirname(DB_FILE), '.server_secret'));
const loginGuard = S.createLoginGuard(db);
removeRetiredTestAdmin();
ensureAdmin();

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY && process.env.TRUST_PROXY !== '0') app.set('trust proxy', +process.env.TRUST_PROXY || 1);

// ---------- 安全標頭 ----------
const baseCsp = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  // 前台沿用原版大量 onclick 屬性，因此前台允許「屬性型」inline handler；後台不允許（見下方 adminCsp）
  scriptSrcAttr: ["'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:'],
  connectSrc: ["'self'"],
  fontSrc: ["'self'", 'data:'],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"], // 接綠界/藍新時需加入其付款網域
  frameAncestors: ["'none'"],
  upgradeInsecureRequests: COOKIE_SECURE ? [] : null
};
app.use(helmet({
  contentSecurityPolicy: { useDefaults: false, directives: baseCsp },
  hsts: PROD ? { maxAge: 15552000, includeSubDomains: true } : false,
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'same-origin' }
}));
const adminCsp = Object.entries({ ...baseCsp, scriptSrcAttr: ["'none'"] })
  .filter(([, v]) => v !== null)
  .map(([k, v]) => k.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) + (v.length ? ' ' + v.join(' ') : '')).join('; ');
function strictCsp(req, res, next) { res.set('Content-Security-Policy', adminCsp); res.set('Cache-Control', 'no-store'); next(); }

// webhook 需要原始 body 驗簽
app.use('/api/payments/webhook', express.raw({ type: '*/*', limit: '64kb' }), (req, res, next) => {
  req.rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : ''; next();
});
app.use(express.json({ limit: '32kb' }));
app.use(cookies);
app.use(loadSession);
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// 日報專用寫入金鑰：只攔「POST /api/admin/daily-reports 且帶 Authorization: Bearer …」。
// 正確 → 直接新增日報，不需管理員 session、不檢查 CSRF；不建立、不改動、不登出任何 session，也不回 Set-Cookie。
// 錯誤或環境變數 DAILY_REPORT_WRITE_TOKEN 未設／為空 → 401。沒帶 Bearer → 不處理，照原本管理員登入＋CSRF 路徑。
app.use(wrap(async (req, res, next) => {
  if (!dailyWriteToken.isBearerDailyCreate(req)) return next();
  if (!dailyWriteToken.tokenMatches(dailyWriteToken.bearerFrom(req))) {
    return res.status(401).json({ error: '日報寫入金鑰無效或未設定' });
  }
  createDailyReport(req, res, { byToken: true });
}));
app.use('/api', csrfGuard);
app.use('/api', forcePasswordChangeGuard);

// ---------- 靜態前台 ----------
app.get('/', (req, res) => res.redirect('/app.html'));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/assets/logo.svg'));
app.get('/admin.html', (req, res) => res.redirect('/admin'));
app.get('/terms.html', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(legalPages.page('terms')); });
app.get('/privacy.html', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(legalPages.page('privacy')); });
app.use(express.static(path.join(__dirname, 'public'), { index: false, extensions: false, redirect: false }));

// ---------- 公開 API ----------
app.get('/api/health', (req, res) => res.json({ ok: true }));

app.get('/api/session', (req, res) => {
  res.json({ user: req.user ? publicUser(req.user) : null, csrfToken: csrfFor(req, res) });
});

app.get('/api/config', (req, res) => {
  res.json({
    currency: PRICES.currency,
    plans: Object.fromEntries(Object.entries(PRICES.plans).map(([k, p]) => [k, { name: p.name, monthly: p.monthly, yearly: p.yearly }])),
    tiers: Object.fromEntries(Object.entries(PLANS.tiers).map(([k, t]) => [k, { label: t.label, aiPerDay: t.aiPerDay, booking: t.booking }])),
    booking: { slots: PLANS.bookingSlots, types: PLANS.bookingTypes, categories: PLANS.bookingCategories },
    paymentProvider: PAYMENT_PROVIDER,
    manualPayConfigured: PAYMENT_PROVIDER === 'manual' ? !!MANUAL_PAY_INFO : undefined,
    legal: legal.publicCopy()
  });
});

const authLimiter = S.memoryLimiter({ windowMs: 15 * 60 * 1000, max: 20 });

app.post('/api/auth/register', authLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const name = S.V.str(b.name, { min: 1, max: 40, name: '姓名' });
  const phone = S.V.phone(b.phone);
  const email = S.V.email(b.email);
  const identity = S.V.str(b.identity || '其他', { max: 30, name: '身份' });
  const password = S.V.password(b.password);
  if (b.password !== b.password2) throw S.bad('兩次密碼不一致');
  if (b.agree !== true) throw S.bad('請先閱讀並同意服務條款與隱私權政策');
  const dup = db.prepare('SELECT id FROM users WHERE email=? OR phone=?').get(email, phone);
  if (dup) throw S.bad('此 Email 或手機已註冊', 409);
  const r = db.prepare('INSERT INTO users (name,email,phone,identity,password_hash) VALUES (?,?,?,?,?)')
    .run(name, email, phone, identity, S.hashPassword(password));
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
  startSession(res, user, SESSION_TTL_MS);
  audit(user.id, 'register', 'user:' + user.id, null, req);
  res.json({ user: publicUser(user) });
}));

function findByLogin(acc) {
  const a = String(acc || '').trim().toLowerCase();
  const phone = a.replace(/[\s-]/g, '');
  return db.prepare('SELECT * FROM users WHERE email=? OR phone=?').get(a, phone);
}
function checkLogin(b) {
  const acc = S.V.str(b.account, { min: 3, max: 254, name: '帳號' });
  const pw = typeof b.password === 'string' ? b.password : '';
  const u = findByLogin(acc);
  const ok = S.verifyPassword(pw, u ? u.password_hash : S.DUMMY_HASH);
  if (!u || !ok) throw S.bad('帳號或密碼錯誤', 401);
  if (u.status !== 'active') throw S.bad('帳號已停用，請聯繫客服', 403);
  return u;
}

app.post('/api/auth/login', authLimiter, wrap(async (req, res) => {
  const acc = (req.body || {}).account;
  loginGuard.assertNotLocked(req.ip, acc);
  let u;
  try { u = checkLogin(req.body || {}); }
  catch (e) { await loginGuard.noteFailure(req.ip, acc); throw e; }
  if (u.role === 'admin') {
    await loginGuard.noteFailure(req.ip, acc);
    throw S.bad('管理員請由後台登入頁登入', 403);
  }
  loginGuard.noteSuccess(req.ip, acc);
  db.prepare("UPDATE users SET last_login_at=datetime('now') WHERE id=?").run(u.id);
  startSession(res, u, SESSION_TTL_MS);
  res.json({ user: publicUser(u) });
}));

app.post('/api/auth/logout', (req, res) => {
  if (req.sessionId) db.prepare('DELETE FROM sessions WHERE id_hash=?').run(S.sha256(req.sessionId));
  clearCookie(res, 'fgj_sid');
  res.json({ ok: true });
});

// 會員改密碼：管理員重設後（must_change_password=1）必須先走這支才能使用其他功能；平常也可自行改密碼。
// 以目前密碼驗證；每個會員每 15 分鐘最多 10 次嘗試（防止拿 session 猜目前密碼）。
const changePasswordLimiter = S.memoryLimiter({ windowMs: 15 * 60 * 1000, max: 10, key: req => 'u' + (req.user ? req.user.id : req.ip) });
app.post('/api/auth/change-password', requireMember, changePasswordLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const cur = typeof b.current === 'string' ? b.current : '';
  if (!S.verifyPassword(cur, req.user.password_hash)) throw S.bad('目前密碼錯誤', 401);
  const next = S.V.password(b.next);
  if (b.next !== b.next2) throw S.bad('兩次新密碼不一致');
  if (next === cur) throw S.bad('新密碼不可與目前密碼相同');
  const forced = !!req.user.must_change_password;
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?').run(S.hashPassword(next), req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND id_hash<>?').run(req.user.id, S.sha256(req.sessionId));
    audit(req.user.id, 'member.password_changed', 'user:' + req.user.id, JSON.stringify({ forced }), req); // 不記任何密碼
  })();
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  res.set('Cache-Control', 'no-store').json({ ok: true, user: publicUser(u) });
}));

app.get('/api/me', requireMember, (req, res) => {
  const orders = db.prepare('SELECT order_no,plan,cycle,amount,status,created_at,paid_at FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 20').all(req.user.id);
  res.json({ user: publicUser(req.user), orders });
});

// ---------- AI 代理 ----------
app.post('/api/ai/disclaimer-ack', requireMember, wrap(async (req, res) => {
  const ver = legal.ackVersion();
  const text = legal.COPY.ackCheckbox;
  db.prepare("UPDATE users SET disclaimer_ack_at=datetime('now'), disclaimer_ack_version=?, disclaimer_ack_text=? WHERE id=?").run(ver, text, req.user.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  audit(u.id, 'disclaimer_ack', 'user:' + u.id, JSON.stringify({ version: ver }), req);
  res.json({ ok: true, user: publicUser(u) });
}));

app.post('/api/ai/chat', requireMember, wrap(async (req, res) => {
  const tier = effectiveTier(req.user);
  const lim = PLANS.tiers[tier];
  if (!lim || lim.aiPerDay <= 0) throw S.bad('線上 AI 諮詢為金牌會員以上功能，請先升級', 403);
  if (!legal.hasCurrentAck(req.user)) throw S.bad(legal.COPY.ackRequired, 403);
  const now = Date.now();
  const day = db.prepare('SELECT COUNT(*) c FROM ai_usage WHERE user_id=? AND ts>?').get(req.user.id, startOfTaipeiDay(now)).c;
  const min = db.prepare('SELECT COUNT(*) c FROM ai_usage WHERE user_id=? AND ts>?').get(req.user.id, now - 60000).c;
  if (day >= lim.aiPerDay) throw S.bad(`今日 AI 諮詢次數已達上限（${lim.aiPerDay} 次），明天再試或聯繫專人`, 429);
  if (min >= lim.aiPerMinute) throw S.bad('發問太頻繁，請稍候一分鐘', 429);
  const msgs = Array.isArray(req.body?.messages) ? req.body.messages.slice(-12) : [];
  if (!msgs.length) throw S.bad('請輸入問題');
  const clean = msgs.map(m => ({ role: m.role === 'model' ? 'model' : 'user', text: S.V.str(m.text, { min: 1, max: 2000, name: '訊息' }) }));
  if (clean[clean.length - 1].role !== 'user') throw S.bad('訊息格式錯誤');
  const lastUser = [...clean].reverse().find(m => m.role === 'user') || clean[clean.length - 1];
  const em = legal.detectEmergency(lastUser.text);
  let out;
  try { out = await ai.chat(clean, { emergency: !!em.alert }); }
  catch (e) { console.error('[AI] upstream error:', e.message); throw S.bad('目前 AI 連線較忙，請稍後再試', 502); }
  db.prepare('INSERT INTO ai_usage (user_id,ts,mode) VALUES (?,?,?)').run(req.user.id, now, out.mode);
  res.json({ reply: out.reply, mode: out.mode, remainingToday: lim.aiPerDay - day - 1, emergencyAlert: !!em.alert, emergencyText: em.alert ? em.text : null });
}));

// ---------- 訂單與金流 ----------
app.post('/api/orders', requireMember, wrap(async (req, res) => {
  const plan = S.V.oneOf(req.body?.plan, ['gold', 'diamond'], '方案');
  const cycle = S.V.oneOf(req.body?.cycle, ['monthly', 'yearly'], '繳費週期');
  const amount = PRICES.plans[plan]?.[cycle];
  if (!Number.isInteger(amount) || amount <= 0) throw S.bad('此方案價格尚未公布，暫時無法線上付款', 409);
  // G7：已有未到期的較高等級時，不可再建立較低等級訂單
  if (TIER_RANK[plan] < TIER_RANK[effectiveTier(req.user)]) throw S.bad('您目前已是較高等級會員（尚未到期），不能購買較低等級方案。如有需要請聯絡客服。', 409);
  const provider = payments.get(PAYMENT_PROVIDER);
  // 同一會員 30 分鐘內同方案未付款訂單直接沿用，避免重複建立
  let order = db.prepare("SELECT * FROM orders WHERE user_id=? AND plan=? AND cycle=? AND status='pending' AND created_at>datetime('now','-30 minutes') ORDER BY id DESC").get(req.user.id, plan, cycle);
  if (!order || order.amount !== amount) {
    const orderNo = 'FGJ' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString('hex').toUpperCase();
    db.prepare('INSERT INTO orders (order_no,user_id,plan,cycle,amount,currency,provider) VALUES (?,?,?,?,?,?,?)')
      .run(orderNo, req.user.id, plan, cycle, amount, PRICES.currency, PAYMENT_PROVIDER);
    order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(orderNo);
  }
  const checkout = provider.createCheckout(order, { baseUrl: process.env.PUBLIC_BASE_URL, payInfo: MANUAL_PAY_INFO });
  res.json({ order: { order_no: order.order_no, plan, cycle, amount, status: order.status }, checkout });
}));

app.post('/api/payments/webhook/:provider', wrap(async (req, res) => {
  const name = req.params.provider;
  // 人工收款模式沒有金流通知：任何 webhook 一律 404，訂單只能由後台管理員人工對帳
  if (PAYMENT_PROVIDER === 'manual' || name !== PAYMENT_PROVIDER) return res.status(404).send('not found');
  const p = payments.get(name);
  const r = p.parseWebhook(req);
  db.prepare('INSERT INTO payment_events (provider,order_no,verified,payload) VALUES (?,?,?,?)').run(name, r.orderNo || null, r.verified ? 1 : 0, String(r.raw).slice(0, 4000));
  if (!r.verified) return res.status(400).send('bad signature');
  const order = db.prepare('SELECT * FROM orders WHERE order_no=?').get(r.orderNo);
  if (!order) return res.status(404).send('no order');
  if (r.paid) markPaid(order, r.tradeNo, null, req);
  else if (order.status === 'pending') db.prepare("UPDATE orders SET status='failed' WHERE id=?").run(order.id);
  res.type('text/plain').send(r.ackBody || 'OK');
}));

function markPaid(order, tradeNo, actorId, req) {
  // 人工收款模式：只有後台管理員（有 actorId）可標記已付款；金流通知路徑（actorId=null）一律拒絕
  if (PAYMENT_PROVIDER === 'manual' && !actorId) return false;
  const tx = db.transaction(() => {
    const cur = db.prepare('SELECT * FROM orders WHERE id=?').get(order.id);
    if (cur.status === 'paid') return false; // 冪等：重複通知不重複加值
    if (!['pending', 'failed'].includes(cur.status)) return false;
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(cur.user_id);
    // G7：會員目前有「未到期的較高等級」時，不開通較低等級訂單（否則等級維持高階、到期日卻被改成較短的低階日期）。
    // 訂單維持原狀（待付款），由管理員處理（例如退款／取消訂單，或另行決定補償方式）。
    if (TIER_RANK[cur.plan] < TIER_RANK[effectiveTier(u)]) throw S.bad(LOWER_TIER_MSG, 409);
    db.prepare("UPDATE orders SET status='paid', paid_at=datetime('now'), provider_trade_no=? WHERE id=?").run(tradeNo, cur.id);
    const now = Date.now();
    let base = now;
    if (u.tier === cur.plan && u.tier_expires_at && parseDbTime(u.tier_expires_at) > now) base = parseDbTime(u.tier_expires_at);
    const d = new Date(base);
    if (cur.cycle === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1); else d.setUTCFullYear(d.getUTCFullYear() + 1);
    const newTier = TIER_RANK[cur.plan] >= TIER_RANK[effectiveTier(u)] ? cur.plan : u.tier;
    db.prepare('UPDATE users SET tier=?, tier_expires_at=? WHERE id=?').run(newTier, d.toISOString().slice(0, 19).replace('T', ' '), u.id);
    return true;
  });
  const changed = tx();
  if (changed) audit(actorId, actorId ? 'order.mark_paid_manual' : 'order.paid_webhook', 'order:' + order.order_no, null, req);
  return changed;
}

// 模擬付款頁（僅 PAYMENT_PROVIDER=mock 且 ALLOW_MOCK_PAYMENT=true 且非 production；其餘一律 404）
app.get('/pay/mock/:orderNo', strictCsp, (req, res) => {
  if (!MOCK_PAY_ENABLED) return res.status(404).send('Not found');
  res.sendFile(path.join(__dirname, 'views/mock-pay.html'));
});
app.get('/api/pay/mock/:orderNo', requireMember, (req, res) => {
  if (!MOCK_PAY_ENABLED) return res.status(404).json({ error: 'not found' });
  const o = db.prepare('SELECT order_no,plan,cycle,amount,status FROM orders WHERE order_no=? AND user_id=?').get(req.params.orderNo, req.user.id);
  if (!o) return res.status(404).json({ error: '找不到訂單' });
  res.json({ order: o });
});
app.post('/api/pay/mock/:orderNo/complete', requireMember, wrap(async (req, res) => {
  if (!MOCK_PAY_ENABLED) return res.status(404).json({ error: 'not found' });
  const o = db.prepare('SELECT * FROM orders WHERE order_no=? AND user_id=?').get(req.params.orderNo, req.user.id);
  if (!o) throw S.bad('找不到訂單', 404);
  const result = req.body?.result === 'fail' ? 'failed' : 'paid';
  // 模擬「金流商伺服器 → 我方 webhook」的完整路徑（含簽章驗證）
  const payload = JSON.stringify({ orderNo: o.order_no, status: result, tradeNo: 'MOCK' + Date.now() });
  const sig = require('./lib/payments/mock').sign(payload);
  const r = await fetch(`http://127.0.0.1:${PORT}/api/payments/webhook/mock`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': sig }, body: payload });
  if (!r.ok) throw S.bad('模擬通知失敗', 502);
  const after = db.prepare('SELECT status FROM orders WHERE id=?').get(o.id);
  res.json({ status: after.status });
}));

// ---------- 鑽石預約 ----------
app.post('/api/bookings', requireMember, wrap(async (req, res) => {
  if (!PLANS.tiers[effectiveTier(req.user)].booking) throw S.bad('預約 Live 諮詢為鑽石會員功能', 403);
  const b = req.body || {};
  const type = S.V.oneOf(b.type, PLANS.bookingTypes, '諮詢方式');
  const category = S.V.oneOf(b.category, PLANS.bookingCategories, '問題類別');
  const date = S.V.date(b.date);
  const slot = S.V.oneOf(b.slot, PLANS.bookingSlots, '時段');
  const summary = S.V.str(b.summary, { min: 5, max: 1000, name: '問題簡述' });
  // 以臺北時間判斷「今天」；當天與過去日期都擋下。已存在的當天預約不會在此刪除。
  if (!taipeiCal.isBookableDate(date, clock.now())) throw S.bad(taipeiCal.MSG_TODAY);
  const open = db.prepare("SELECT COUNT(*) c FROM bookings WHERE user_id=? AND status IN ('pending','confirmed')").get(req.user.id).c;
  if (open >= 5) throw S.bad('您已有 5 筆待處理預約，請等候確認');
  const no = 'BK' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
  db.prepare('INSERT INTO bookings (booking_no,user_id,type,category,date,slot,summary) VALUES (?,?,?,?,?,?,?)').run(no, req.user.id, type, category, date, slot, summary);
  res.json({ booking_no: no, status: 'pending' });
}));
app.get('/api/bookings', requireMember, (req, res) => {
  res.json({ bookings: db.prepare('SELECT booking_no,type,category,date,slot,status,created_at FROM bookings WHERE user_id=? ORDER BY id DESC LIMIT 50').all(req.user.id) });
});

// ---------- 鑽石會員：進階管理工具（示範資料／稅務概估） ----------
function requireDiamond(req, res, next) {
  if (effectiveTier(req.user) !== 'diamond') return res.status(403).json({ error: '此功能為鑽石會員專屬' });
  next();
}
// 不信任前端傳來的等級（query／body 的 tier 一律忽略），只依 session 對應資料庫的有效等級。
app.get('/api/tools/properties', requireMember, requireDiamond, (req, res) => {
  res.json(toolsDemo.DEMO_PROPERTIES);
});
app.post('/api/tools/tax-estimate', requireMember, requireDiamond, (req, res) => {
  const b = req.body || {};
  const mode = S.V.oneOf(b.mode, ['bag', 'agent'], '經營模式');
  const income = toolsDemo.parseAmount(b.income, '每月租金收入');
  const cost = toolsDemo.parseAmount(b.cost, '每月成本支出');
  res.json(toolsDemo.estimateTax(mode, income, cost));
});

// ---------- 知識庫與範本（前台讀取） ----------
app.get('/api/kb', (req, res) => {
  const tier = req.user ? effectiveTier(req.user) : 'free';
  const rows = db.prepare('SELECT id,category,title,body,source_url,min_tier,updated_at FROM kb_articles WHERE published=1 ORDER BY id').all();
  res.json({ articles: rows.map(r => TIER_RANK[tier] >= TIER_RANK[r.min_tier] ? { ...r, locked: false } : { ...r, body: '', locked: true }) });
});
app.get('/api/templates', (req, res) => {
  const tier = req.user ? effectiveTier(req.user) : 'free';
  const rows = db.prepare('SELECT id,category,name,description,fields,body,min_tier FROM templates WHERE published=1 ORDER BY id').all();
  res.json({ templates: rows.map(r => ({ ...r, fields: JSON.parse(r.fields), body: TIER_RANK[tier] >= TIER_RANK[r.min_tier] ? r.body : '', locked: TIER_RANK[tier] < TIER_RANK[r.min_tier] })) });
});

app.get('/api/daily-reports', (req, res) => {
  const limit = dailyReports.parseLimit(req.query.limit);
  const paid = !!(req.user && req.user.role === 'member' && TIER_RANK[effectiveTier(req.user)] >= TIER_RANK.gold);
  const rows = db.prepare("SELECT * FROM daily_reports WHERE status='published' AND published_at IS NOT NULL ORDER BY published_at DESC, id DESC LIMIT ?").all(limit + 1);
  const hasMore = rows.length > limit;
  res.json({ reports: (hasMore ? rows.slice(0, limit) : rows).map(r => dailyReports.publicItem(r, { paid, now: new Date() })), hasMore });
});

// ---------- 包租公致富學院課程（前台只讀已上架；草稿與內部欄位不外流） ----------
const coursesLimiter = S.memoryLimiter({ windowMs: 60 * 1000, max: 120 });
app.get('/api/courses', coursesLimiter, (req, res) => {
  const tier = req.user && req.user.role === 'member' ? effectiveTier(req.user) : 'free';
  const rows = db.prepare("SELECT * FROM courses WHERE status='published' ORDER BY sort_order, id").all();
  res.json({ courses: rows.map(r => courses.publicItem(r, tier)), categories: courses.CATEGORIES });
});
// 報名導向：line＝導向既有公開 LINE 官方帳號；manual＝人工匯款說明（匯款資訊只來自環境變數 MANUAL_PAY_INFO，需登入會員才看得到，與升級方案的人工收款一致）。不建立訂單、不代表已報名。
app.get('/api/courses/:id/enroll', coursesLimiter, wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const row = db.prepare("SELECT * FROM courses WHERE id=? AND status='published'").get(id);
  if (!row) throw S.bad('找不到課程', 404);
  if (row.enroll_mode === 'line') return res.json({ mode: 'line', title: row.title, lineId: courses.LINE_ID, lineUrl: courses.LINE_URL });
  if (!req.user) throw S.bad('請先登入會員，再查看匯款說明', 401);
  if (req.user.role !== 'member') throw S.bad('管理員帳號不可使用會員功能', 403);
  const p = courses.priceFor(row, effectiveTier(req.user));
  res.json({ mode: 'manual', title: row.title, amount: p ? p.now : null, configured: !!MANUAL_PAY_INFO, payInfo: MANUAL_PAY_INFO || '', lineId: courses.LINE_ID, lineUrl: courses.LINE_URL });
}));

// ================= 後台 =================
const adminLoginLimiter = S.memoryLimiter({ windowMs: 15 * 60 * 1000, max: 10, message: '登入失敗次數過多，請 15 分鐘後再試' });
app.get('/admin/login', strictCsp, (req, res) => {
  if (isAdmin(req)) return res.redirect('/admin');
  res.sendFile(path.join(__dirname, 'views/admin/login.html'));
});
app.get('/admin/login.js', strictCsp, (req, res) => res.sendFile(path.join(__dirname, 'views/admin/login.js')));
app.get('/admin/admin.css', strictCsp, (req, res) => res.sendFile(path.join(__dirname, 'views/admin/admin.css')));
// 其餘 /admin 一律需管理員登入
app.use('/admin', strictCsp, (req, res, next) => {
  if (!isAdmin(req)) return res.redirect('/admin/login');
  next();
});
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'views/admin/index.html')));
app.get('/admin/admin.js', (req, res) => res.sendFile(path.join(__dirname, 'views/admin/admin.js')));

app.post('/api/admin/login', adminLoginLimiter, wrap(async (req, res) => {
  const acc = (req.body || {}).account;
  loginGuard.assertNotLocked(req.ip, acc);
  let u;
  try { u = checkLogin(req.body || {}); }
  catch (e) { audit(null, 'admin.login_failed', null, null, req); await loginGuard.noteFailure(req.ip, acc); throw e; }
  if (u.role !== 'admin') {
    audit(u.id, 'admin.login_denied', null, null, req);
    await loginGuard.noteFailure(req.ip, acc);
    throw S.bad('帳號或密碼錯誤', 401);
  }
  loginGuard.noteSuccess(req.ip, acc);
  db.prepare("UPDATE users SET last_login_at=datetime('now') WHERE id=?").run(u.id);
  startSession(res, u, ADMIN_SESSION_TTL_MS, { exclusive: true });
  audit(u.id, 'admin.login', null, null, req);
  res.json({ ok: true });
}));

const admin = express.Router();
app.use('/api/admin', requireAdmin, admin);

admin.get('/me', (req, res) => res.json({ name: req.user.name, email: req.user.email }));
admin.post('/password', wrap(async (req, res) => {
  const b = req.body || {};
  if (!S.verifyPassword(String(b.current || ''), req.user.password_hash)) throw S.bad('目前密碼錯誤', 401);
  const pw = S.V.password(b.next);
  if (pw.length < 12) throw S.bad('管理員密碼至少 12 碼');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(S.hashPassword(pw), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND id_hash<>?').run(req.user.id, S.sha256(req.sessionId));
  audit(req.user.id, 'admin.password_changed', null, null, req);
  res.json({ ok: true });
}));

admin.get('/stats', (req, res) => {
  const q = sql => db.prepare(sql).get();
  res.json({
    members: q("SELECT COUNT(*) c FROM users WHERE role='member'").c,
    paid: q("SELECT COUNT(*) c FROM users WHERE role='member' AND tier<>'free' AND tier_expires_at>datetime('now')").c,
    gold: q("SELECT COUNT(*) c FROM users WHERE role='member' AND tier='gold' AND tier_expires_at>datetime('now')").c,
    diamond: q("SELECT COUNT(*) c FROM users WHERE role='member' AND tier='diamond' AND tier_expires_at>datetime('now')").c,
    revenueThisMonth: q("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status='paid' AND strftime('%Y-%m',paid_at,'+8 hours')=strftime('%Y-%m','now','+8 hours')").s,
    pendingOrders: q("SELECT COUNT(*) c FROM orders WHERE status='pending'").c,
    pendingBookings: q("SELECT COUNT(*) c FROM bookings WHERE status='pending'").c,
    aiToday: db.prepare('SELECT COUNT(*) c FROM ai_usage WHERE ts>?').get(startOfTaipeiDay(Date.now())).c,
    paymentProvider: PAYMENT_PROVIDER,
    manualPayConfigured: !!MANUAL_PAY_INFO,
    aiMode: process.env.GEMINI_API_KEY ? 'gemini' : 'mock'
  });
});

admin.get('/members', (req, res) => {
  const { q = '', tier = '', status = '' } = req.query;
  let sql = "SELECT id,name,email,phone,identity,tier,tier_expires_at,status,created_at,last_login_at,must_change_password,admin_note FROM users WHERE role='member'";
  const args = [];
  if (q) { sql += ' AND (name LIKE ? OR email LIKE ? OR phone LIKE ?)'; const l = '%' + String(q).slice(0, 50) + '%'; args.push(l, l, l); }
  if (['free', 'gold', 'diamond'].includes(tier)) { sql += ' AND tier=?'; args.push(tier); }
  if (['active', 'disabled'].includes(status)) { sql += ' AND status=?'; args.push(status); }
  sql += ' ORDER BY id DESC LIMIT 500';
  const members = db.prepare(sql).all(...args).map(m => ({ ...m, effectiveTier: effectiveTier(m) }));
  // 後台僅管理員可進，列表改回明文 Email／手機；進入／搜尋會員管理時留一筆稽核（不含個資本文，只記篩選條件與筆數）。
  audit(req.user.id, 'member.list_pii', 'members', JSON.stringify({
    q: String(q).slice(0, 50),
    tier: String(tier).slice(0, 20),
    status: String(status).slice(0, 20),
    count: members.length
  }), req);
  res.json({ members });
});
admin.post('/members/:id/reveal', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const m = db.prepare("SELECT email,phone FROM users WHERE id=? AND role='member'").get(id);
  if (!m) throw S.bad('找不到會員', 404);
  audit(req.user.id, 'member.reveal_pii', 'user:' + id, String(req.body?.reason || '').slice(0, 200), req);
  res.json(m);
}));
// 管理員重設會員密碼（會員用「忘記密碼」找客服時）。
//  mode=temp（預設）：伺服器產生隨機臨時密碼，只在這一次回應回傳給管理員；mode=custom：管理員自訂（需符合一般密碼規則），回應不回傳密碼。
//  兩種都：用 scrypt 雜湊儲存、強制會員下次登入先改密碼（must_change_password=1）、刪除該會員全部既有 session、寫 member.reset_password 稽核（只記誰／哪個會員／模式，不含密碼）。
//  防濫用：每位管理員每分鐘最多 RESET_PW.perAdminPerMin 次請求（含失敗）；每位管理員每小時最多 RESET_PW.perAdminPerHour 次成功重設、每位會員每小時最多 RESET_PW.perTargetPerHour 次（以稽核紀錄計，重啟不歸零）。
const RESET_PW = { perAdminPerMin: 10, perAdminPerHour: 30, perTargetPerHour: 3 };
const resetPwMinuteLimiter = S.memoryLimiter({ windowMs: 60 * 1000, max: RESET_PW.perAdminPerMin, key: req => 'resetpw:' + req.user.id, message: '重設密碼操作過於頻繁，請稍後再試' });
admin.post('/members/:id/reset-password', resetPwMinuteLimiter, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = S.V.id(req.params.id);
  const b = req.body || {};
  const mode = b.mode === undefined ? 'temp' : S.V.oneOf(b.mode, ['temp', 'custom'], '重設方式');
  const m = db.prepare("SELECT id FROM users WHERE id=? AND role='member'").get(id);
  if (!m) throw S.bad('找不到會員', 404);
  let pw;
  if (mode === 'custom') {
    pw = S.V.password(b.newPassword);
  } else pw = S.generateTempPassword();
  const hourAgo = "datetime('now','-1 hour')";
  const nAdmin = db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action='member.reset_password' AND actor_id=? AND created_at>${hourAgo}`).get(req.user.id).c;
  const nTarget = db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action='member.reset_password' AND target=? AND created_at>${hourAgo}`).get('user:' + id).c;
  if (nAdmin >= RESET_PW.perAdminPerHour || nTarget >= RESET_PW.perTargetPerHour) {
    const e = S.bad(nTarget >= RESET_PW.perTargetPerHour ? '此會員 1 小時內已重設多次，請稍後再試' : '您 1 小時內重設次數已達上限，請稍後再試', 429);
    e.retryAfter = 600; throw e;
  }
  const hash = S.hashPassword(pw);
  let revoked = 0;
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash=?, must_change_password=1 WHERE id=?').run(hash, id);
    revoked = db.prepare('DELETE FROM sessions WHERE user_id=?').run(id).changes;
    audit(req.user.id, 'member.reset_password', 'user:' + id, JSON.stringify({ mode, forceChange: true, sessionsRevoked: revoked }), req); // 不記任何密碼
  })();
  res.json(mode === 'temp' ? { ok: true, mode, tempPassword: pw, mustChangePassword: true } : { ok: true, mode, mustChangePassword: true });
}));
admin.patch('/members/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const m = db.prepare("SELECT * FROM users WHERE id=? AND role='member'").get(id);
  if (!m) throw S.bad('找不到會員', 404);
  const b = req.body || {};
  const tier = b.tier !== undefined ? S.V.oneOf(b.tier, ['free', 'gold', 'diamond'], '等級') : m.tier;
  const status = b.status !== undefined ? S.V.oneOf(b.status, ['active', 'disabled'], '狀態') : m.status;
  let exp = m.tier_expires_at;
  if (b.tier_expires_at !== undefined) exp = b.tier_expires_at ? S.V.date(b.tier_expires_at) + ' 15:59:59' /* = 台北時間 23:59:59 */ : null;
  if (tier !== 'free' && !exp) throw S.bad('付費等級需設定到期日');
  // 備註未傳入時維持原值，避免「只調整等級」時把備註清掉；傳入空字串則清除。最多 500 字，純文字儲存。
  let note = m.admin_note || '';
  if (b.admin_note !== undefined) note = S.V.str(b.admin_note, { max: 500, name: '備註' });
  db.prepare('UPDATE users SET tier=?, tier_expires_at=?, status=?, admin_note=? WHERE id=?').run(tier, exp, status, note, id);
  if (status === 'disabled') db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  audit(req.user.id, 'member.update', 'user:' + id, JSON.stringify({ tier, exp, status, reason: String(b.reason || '').slice(0, 200), admin_note: note.slice(0, 200) }), req);
  res.json({ ok: true, admin_note: note });
}));

admin.get('/orders', (req, res) => {
  const st = req.query.status;
  let sql = 'SELECT o.id,o.order_no,o.plan,o.cycle,o.amount,o.currency,o.provider,o.status,o.provider_trade_no,o.created_at,o.paid_at,u.name member_name FROM orders o JOIN users u ON u.id=o.user_id';
  const args = [];
  if (['pending', 'paid', 'failed', 'cancelled', 'refunded'].includes(st)) { sql += ' WHERE o.status=?'; args.push(st); }
  res.json({ orders: db.prepare(sql + ' ORDER BY o.id DESC LIMIT 500').all(...args) });
});
admin.post('/orders/:id/mark-paid', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const note = S.V.str(req.body?.note || '', { min: 2, max: 200, name: '對帳備註' });
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  if (!o) throw S.bad('找不到訂單', 404);
  if (!markPaid(o, 'MANUAL', req.user.id, req)) throw S.bad('訂單狀態不允許標記已付款');
  audit(req.user.id, 'order.manual_note', 'order:' + o.order_no, note, req);
  res.json({ ok: true });
}));
admin.post('/orders/:id/cancel', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const r = db.prepare("UPDATE orders SET status='cancelled' WHERE id=? AND status IN ('pending','failed')").run(id);
  if (!r.changes) throw S.bad('只有待付款／失敗的訂單可取消');
  audit(req.user.id, 'order.cancel', 'order:' + id, null, req);
  res.json({ ok: true });
}));

admin.get('/revenue', (req, res) => {
  const byMonth = db.prepare("SELECT strftime('%Y-%m',paid_at,'+8 hours') month, plan, cycle, COUNT(*) n, SUM(amount) total FROM orders WHERE status='paid' GROUP BY month,plan,cycle ORDER BY month DESC LIMIT 120").all();
  const total = db.prepare("SELECT COALESCE(SUM(amount),0) s, COUNT(*) n FROM orders WHERE status='paid'").get();
  res.json({ byMonth, total: total.s, count: total.n, currency: PRICES.currency, note: '金額為訂單金額（含稅），未扣除金流手續費與退款。' });
});

// 知識庫 CRUD
function kbInput(b) {
  return {
    category: S.V.str(b.category, { min: 1, max: 30, name: '分類' }),
    title: S.V.str(b.title, { min: 1, max: 120, name: '標題' }),
    body: S.V.str(b.body || '', { max: 20000, name: '內容' }),
    source_url: S.V.url(b.source_url),
    min_tier: S.V.oneOf(b.min_tier || 'free', ['free', 'gold', 'diamond'], '等級'),
    published: b.published ? 1 : 0
  };
}
admin.get('/kb', (req, res) => res.json({ articles: db.prepare('SELECT * FROM kb_articles ORDER BY id DESC').all() }));
admin.post('/kb', wrap(async (req, res) => {
  const d = kbInput(req.body || {});
  const r = db.prepare('INSERT INTO kb_articles (category,title,body,source_url,min_tier,published) VALUES (@category,@title,@body,@source_url,@min_tier,@published)').run(d);
  audit(req.user.id, 'kb.create', 'kb:' + r.lastInsertRowid, d.title, req);
  res.json({ id: r.lastInsertRowid });
}));
admin.put('/kb/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id); const d = kbInput(req.body || {});
  const r = db.prepare("UPDATE kb_articles SET category=@category,title=@title,body=@body,source_url=@source_url,min_tier=@min_tier,published=@published,updated_at=datetime('now') WHERE id=@id").run({ ...d, id });
  if (!r.changes) throw S.bad('找不到資料', 404);
  audit(req.user.id, 'kb.update', 'kb:' + id, d.title, req);
  res.json({ ok: true });
}));
admin.delete('/kb/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  if (!db.prepare('DELETE FROM kb_articles WHERE id=?').run(id).changes) throw S.bad('找不到資料', 404);
  audit(req.user.id, 'kb.delete', 'kb:' + id, null, req);
  res.json({ ok: true });
}));

// 範本 CRUD
function tplInput(b) {
  let fields = b.fields;
  if (typeof fields === 'string') { try { fields = JSON.parse(fields); } catch { throw S.bad('欄位格式需為 JSON 陣列'); } }
  if (!Array.isArray(fields) || fields.length > 30) throw S.bad('欄位格式需為陣列（最多 30 個）');
  fields = fields.map(f => ({ k: S.V.str(f.k, { min: 1, max: 30, name: '欄位代號' }).replace(/[^\w]/g, ''), l: S.V.str(f.l, { min: 1, max: 40, name: '欄位名稱' }) }));
  return {
    category: S.V.str(b.category, { min: 1, max: 30, name: '分類' }),
    name: S.V.str(b.name, { min: 1, max: 80, name: '範本名稱' }),
    description: S.V.str(b.description || '', { max: 300, name: '說明' }),
    fields: JSON.stringify(fields),
    body: S.V.str(b.body || '', { max: 20000, name: '範本內容' }),
    min_tier: S.V.oneOf(b.min_tier || 'gold', ['free', 'gold', 'diamond'], '等級'),
    published: b.published ? 1 : 0
  };
}
admin.get('/templates', (req, res) => res.json({ templates: db.prepare('SELECT * FROM templates ORDER BY id DESC').all() }));
admin.post('/templates', wrap(async (req, res) => {
  const d = tplInput(req.body || {});
  const r = db.prepare('INSERT INTO templates (category,name,description,fields,body,min_tier,published) VALUES (@category,@name,@description,@fields,@body,@min_tier,@published)').run(d);
  audit(req.user.id, 'template.create', 'tpl:' + r.lastInsertRowid, d.name, req);
  res.json({ id: r.lastInsertRowid });
}));
admin.put('/templates/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id); const d = tplInput(req.body || {});
  const r = db.prepare("UPDATE templates SET category=@category,name=@name,description=@description,fields=@fields,body=@body,min_tier=@min_tier,published=@published,updated_at=datetime('now') WHERE id=@id").run({ ...d, id });
  if (!r.changes) throw S.bad('找不到資料', 404);
  audit(req.user.id, 'template.update', 'tpl:' + id, d.name, req);
  res.json({ ok: true });
}));
admin.delete('/templates/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  if (!db.prepare('DELETE FROM templates WHERE id=?').run(id).changes) throw S.bad('找不到資料', 404);
  audit(req.user.id, 'template.delete', 'tpl:' + id, null, req);
  res.json({ ok: true });
}));

// 每日報 CRUD（audit_log 只記動作與對象 id，不寫內文）
function reportRow(id) {
  const row = db.prepare('SELECT * FROM daily_reports WHERE id=?').get(id);
  if (!row) throw S.bad('找不到日報', 404);
  return row;
}
admin.get('/daily-reports', (req, res) => {
  res.json({ reports: db.prepare('SELECT * FROM daily_reports ORDER BY COALESCE(published_at, created_at) DESC, id DESC').all() });
});
admin.get('/daily-reports/:id', (req, res) => {
  res.json({ report: reportRow(S.V.id(req.params.id)) });
});
// 新增日報（後台管理員 session 與日報專用寫入金鑰共用；欄位驗證完全照 dailyReports.input 原規則）。
function createDailyReport(req, res, { byToken = false } = {}) {
  const d = dailyReports.input(req.body || {});
  if (d.status === 'published' && !d.published_at) d.published_at = utcNow();
  const r = db.prepare('INSERT INTO daily_reports (title,summary,body,source_name,source_url,category,published_at,status,featured) VALUES (@title,@summary,@body,@source_name,@source_url,@category,@published_at,@status,@featured)').run(d);
  // 金鑰寫入：actor_id 為 NULL，detail 前綴 daily-report-token（不記錄金鑰本身）。
  if (byToken) audit(null, 'daily_report.create', 'daily_report:' + r.lastInsertRowid, 'daily-report-token; status=' + d.status, req);
  else audit(req.user.id, 'daily_report.create', 'daily_report:' + r.lastInsertRowid, d.status, req);
  res.json({ id: r.lastInsertRowid });
}
admin.post('/daily-reports', wrap(async (req, res) => {
  createDailyReport(req, res);
}));
admin.put('/daily-reports/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  reportRow(id);
  const d = dailyReports.input(req.body || {});
  if (d.status === 'published' && !d.published_at) d.published_at = utcNow();
  const r = db.prepare("UPDATE daily_reports SET title=@title,summary=@summary,body=@body,source_name=@source_name,source_url=@source_url,category=@category,published_at=@published_at,status=@status,featured=@featured,updated_at=datetime('now') WHERE id=@id").run({ ...d, id });
  if (!r.changes) throw S.bad('找不到日報', 404);
  audit(req.user.id, 'daily_report.update', 'daily_report:' + id, d.status, req);
  res.json({ ok: true });
}));
admin.post('/daily-reports/:id/publish', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const row = reportRow(id);
  const publishedAt = row.published_at || utcNow();
  db.prepare("UPDATE daily_reports SET status='published', published_at=?, updated_at=datetime('now') WHERE id=?").run(publishedAt, id);
  audit(req.user.id, 'daily_report.publish', 'daily_report:' + id, null, req);
  res.json({ ok: true, published_at: publishedAt });
}));
admin.post('/daily-reports/:id/unpublish', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  reportRow(id);
  db.prepare("UPDATE daily_reports SET status='draft', updated_at=datetime('now') WHERE id=?").run(id);
  audit(req.user.id, 'daily_report.unpublish', 'daily_report:' + id, null, req);
  res.json({ ok: true });
}));
admin.delete('/daily-reports/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  if (!db.prepare('DELETE FROM daily_reports WHERE id=?').run(id).changes) throw S.bad('找不到日報', 404);
  audit(req.user.id, 'daily_report.delete', 'daily_report:' + id, null, req);
  res.json({ ok: true });
}));
// 匯入 API：預設關閉。啟用後也只建成草稿，不會自動發布。
admin.post('/daily-reports/import', wrap(async (req, res) => {
  if (!dailyReports.importEnabled()) throw S.bad('匯入 API 預設關閉。若要啟用請設定環境變數 DAILY_REPORT_IMPORT_ENABLED=1，匯入後仍只會建成草稿，須由人審後發布。', 403);
  const list = (req.body || {}).reports;
  if (!Array.isArray(list) || !list.length) throw S.bad('請提供 reports 陣列');
  if (list.length > 50) throw S.bad('單次最多匯入 50 則');
  const ids = [];
  const ins = db.prepare('INSERT INTO daily_reports (title,summary,body,source_name,source_url,category,published_at,status,featured) VALUES (@title,@summary,@body,@source_name,@source_url,@category,@published_at,@status,@featured)');
  for (const item of list) {
    const d = dailyReports.input({ ...item, status: 'draft' });
    d.status = 'draft';
    ids.push(ins.run(d).lastInsertRowid);
  }
  audit(req.user.id, 'daily_report.import', 'daily_report_batch', String(ids.length), req);
  res.json({ ids, count: ids.length });
}));

// 課程管理（audit_log 只記動作、課程 id 與名稱）。下架（改回草稿）為主；硬刪只允許草稿，已上架需先下架。
function courseRow(id) {
  const row = db.prepare('SELECT * FROM courses WHERE id=?').get(id);
  if (!row) throw S.bad('找不到課程', 404);
  return row;
}
const courseDetail = row => JSON.stringify({ title: row.title.slice(0, 100) });
admin.get('/courses', (req, res) => {
  res.json({ courses: db.prepare('SELECT * FROM courses ORDER BY sort_order, id').all().map(courses.adminItem), categories: courses.CATEGORIES, defaults: courses.DEFAULT_DISCOUNT });
});
admin.post('/courses', wrap(async (req, res) => {
  const d = courses.input(req.body || {});
  const next = (db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM courses').get().n);
  const r = db.prepare('INSERT INTO courses (category,title,instructor,hours,price,summary,outline,discount_gold,discount_diamond,enroll_mode,status,sort_order) VALUES (@category,@title,@instructor,@hours,@price,@summary,@outline,@discount_gold,@discount_diamond,@enroll_mode,@status,@sort_order)').run({ ...d, sort_order: next });
  audit(req.user.id, 'course.create', 'course:' + r.lastInsertRowid, JSON.stringify({ title: d.title.slice(0, 100), status: d.status }), req);
  res.json({ id: r.lastInsertRowid });
}));
admin.put('/courses/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  courseRow(id);
  const d = courses.input(req.body || {});
  db.prepare("UPDATE courses SET category=@category,title=@title,instructor=@instructor,hours=@hours,price=@price,summary=@summary,outline=@outline,discount_gold=@discount_gold,discount_diamond=@discount_diamond,enroll_mode=@enroll_mode,status=@status,updated_at=datetime('now') WHERE id=@id").run({ ...d, id });
  audit(req.user.id, 'course.update', 'course:' + id, JSON.stringify({ title: d.title.slice(0, 100), status: d.status }), req);
  res.json({ ok: true });
}));
admin.post('/courses/:id/publish', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const row = courseRow(id);
  db.prepare("UPDATE courses SET status='published', updated_at=datetime('now') WHERE id=?").run(id);
  audit(req.user.id, 'course.publish', 'course:' + id, courseDetail(row), req);
  res.json({ ok: true });
}));
admin.post('/courses/:id/unpublish', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const row = courseRow(id);
  db.prepare("UPDATE courses SET status='draft', updated_at=datetime('now') WHERE id=?").run(id);
  audit(req.user.id, 'course.unpublish', 'course:' + id, courseDetail(row), req);
  res.json({ ok: true });
}));
admin.post('/courses/:id/move', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const row = courseRow(id);
  const dir = S.V.oneOf((req.body || {}).direction, ['up', 'down'], '方向');
  let moved = false;
  db.transaction(() => {
    const ids = db.prepare('SELECT id FROM courses ORDER BY sort_order, id').all().map(r => r.id);
    const i = ids.indexOf(id), j = dir === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < ids.length) { [ids[i], ids[j]] = [ids[j], ids[i]]; moved = true; }
    const up = db.prepare('UPDATE courses SET sort_order=? WHERE id=?');
    ids.forEach((cid, k) => up.run(k + 1, cid)); // 順便把排序整理成 1..n
  })();
  if (moved) audit(req.user.id, 'course.move', 'course:' + id, JSON.stringify({ title: row.title.slice(0, 100), direction: dir }), req);
  res.json({ ok: true, moved });
}));
admin.delete('/courses/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const row = courseRow(id);
  if (row.status === 'published') throw S.bad('已上架的課程不能直接刪除，請先下架（改回草稿）再刪除', 409);
  db.prepare('DELETE FROM courses WHERE id=?').run(id);
  audit(req.user.id, 'course.delete', 'course:' + id, courseDetail(row), req);
  res.json({ ok: true });
}));

// 預約管理
admin.get('/bookings', (req, res) => {
  const st = req.query.status;
  let sql = 'SELECT b.id,b.booking_no,b.type,b.category,b.date,b.slot,b.summary,b.status,b.admin_note,b.created_at,u.name member_name FROM bookings b JOIN users u ON u.id=b.user_id';
  const args = [];
  if (['pending', 'confirmed', 'done', 'cancelled'].includes(st)) { sql += ' WHERE b.status=?'; args.push(st); }
  res.json({ bookings: db.prepare(sql + ' ORDER BY b.date DESC, b.id DESC LIMIT 500').all(...args) });
});
admin.patch('/bookings/:id', wrap(async (req, res) => {
  const id = S.V.id(req.params.id);
  const status = S.V.oneOf(req.body?.status, ['pending', 'confirmed', 'done', 'cancelled'], '狀態');
  const note = S.V.str(req.body?.admin_note || '', { max: 1000, name: '備註' });
  const row = db.prepare('SELECT id,date,slot,status FROM bookings WHERE id=?').get(id);
  if (!row) throw S.bad('找不到預約', 404);
  if (status === 'confirmed') {
    const clash = db.prepare("SELECT id FROM bookings WHERE date=? AND slot=? AND status='confirmed' AND id!=?").get(row.date, row.slot, id);
    if (clash) throw S.bad('此時段已有另一筆已確認的預約，請改選其他時段或取消原預約後再確認', 409);
  }
  try {
    if (!db.prepare("UPDATE bookings SET status=?, admin_note=?, updated_at=datetime('now') WHERE id=?").run(status, note, id).changes) throw S.bad('找不到預約', 404);
  } catch (e) {
    if (e && (e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT' || /UNIQUE/i.test(String(e.message || '')))) {
      throw S.bad('此時段已有另一筆已確認的預約，請改選其他時段或取消原預約後再確認', 409);
    }
    throw e;
  }
  audit(req.user.id, 'booking.update', 'booking:' + id, status, req);
  res.json({ ok: true });
}));

admin.get('/audit', (req, res) => {
  res.json({ logs: db.prepare("SELECT a.id,a.action,a.target,a.detail,a.created_at,CASE WHEN a.actor_id IS NULL AND a.detail LIKE 'daily-report-token%' THEN 'daily-report-token' ELSE u.name END actor FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 300").all() });
});
admin.get('/config', (req, res) => res.json({ prices: PRICES, plans: PLANS }));

// ---------- 404 與錯誤 ----------
app.use('/api', (req, res) => res.status(404).json({ error: '找不到 API' }));
app.use((req, res) => res.status(404).send('Not found'));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500 && !err.expose) console.error(err);
  if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
  res.status(status).json({ error: err.expose || status < 500 ? (err.type === 'entity.parse.failed' ? '資料格式錯誤' : err.message) : '伺服器錯誤，請稍後再試' });
});

if (require.main === module) {
  require('./lib/retention').schedule(db);
  app.listen(PORT, () => console.log(`房管家 v2 已啟動：http://localhost:${PORT}  （AI：${process.env.GEMINI_API_KEY ? 'Gemini' : '測試模式'}；金流：${PAYMENT_PROVIDER}）`));
}
module.exports = app;

// ================= 輔助函式 =================
function wrap(fn) { return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); }

function cookies(req, res, next) {
  req.cookies = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) req.cookies[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  next();
}
function setCookie(res, name, value, maxAgeMs) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (maxAgeMs) parts.push('Max-Age=' + Math.floor(maxAgeMs / 1000));
  if (COOKIE_SECURE) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function clearCookie(res, name) { res.append('Set-Cookie', `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}`); }

function startSession(res, user, ttl, { exclusive = false } = {}) {
  const sid = S.randomToken(32);
  if (exclusive) db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
  db.prepare('INSERT INTO sessions (id_hash,user_id,csrf,expires_at) VALUES (?,?,?,?)').run(S.sha256(sid), user.id, S.randomToken(24), Date.now() + ttl);
  setCookie(res, 'fgj_sid', sid, ttl);
}
function loadSession(req, res, next) {
  const sid = req.cookies.fgj_sid;
  if (sid && sid.length < 100) {
    const s = db.prepare('SELECT * FROM sessions WHERE id_hash=?').get(S.sha256(sid));
    if (s && s.expires_at > Date.now()) {
      const u = db.prepare('SELECT * FROM users WHERE id=?').get(s.user_id);
      if (u && u.status === 'active') { req.user = u; req.session = s; req.sessionId = sid; }
    } else if (s) db.prepare('DELETE FROM sessions WHERE id_hash=?').run(s.id_hash);
  }
  next();
}
// CSRF：已登入用 session 內 token；未登入用 HttpOnly 預備 cookie 的 HMAC。另檢查 Origin。
function csrfFor(req, res) {
  if (req.session) return req.session.csrf;
  let pre = req.cookies.fgj_pre;
  if (!pre || pre.length > 100) { pre = S.randomToken(24); setCookie(res, 'fgj_pre', pre, 24 * 3600e3); req.cookies.fgj_pre = pre; }
  return crypto.createHmac('sha256', SERVER_SECRET).update(pre).digest('base64url');
}
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path.startsWith('/payments/webhook/')) return next(); // 以金流簽章驗證
  const origin = req.get('Origin');
  if (origin) {
    const host = req.get('Host');
    try { if (new URL(origin).host !== host) return res.status(403).json({ error: '來源不符（CSRF 防護）' }); } catch { return res.status(403).json({ error: '來源不符' }); }
  }
  const sent = req.get('X-CSRF-Token') || '';
  let expect;
  if (req.session) expect = req.session.csrf;
  else if (req.cookies.fgj_pre) expect = crypto.createHmac('sha256', SERVER_SECRET).update(req.cookies.fgj_pre).digest('base64url');
  if (!expect || !S.safeEqual(sent, expect)) return res.status(403).json({ error: '安全驗證失敗，請重新整理頁面（CSRF）' });
  next();
}
// 被管理員重設密碼的會員：改密碼完成前，除下列端點外一律 403（code=MUST_CHANGE_PASSWORD），前端據此導向改密碼畫面。
const FORCE_PW_ALLOW = new Set(['/session', '/config', '/health', '/auth/login', '/auth/logout', '/auth/change-password']);
function forcePasswordChangeGuard(req, res, next) {
  if (req.user && req.user.role === 'member' && req.user.must_change_password && !FORCE_PW_ALLOW.has(req.path)) {
    return res.status(403).json({ error: '請先設定新密碼後再使用', code: 'MUST_CHANGE_PASSWORD' });
  }
  next();
}
function requireMember(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '請先登入' });
  if (req.user.role !== 'member') return res.status(403).json({ error: '管理員帳號不可使用會員功能' });
  next();
}
function isAdmin(req) { return !!(req.user && req.user.role === 'admin'); }
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '請先登入後台' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: '沒有後台權限' });
  next();
}
function effectiveTier(u) {
  if (u.tier === 'free') return 'free';
  if (!u.tier_expires_at || parseDbTime(u.tier_expires_at) < Date.now()) return 'free';
  return u.tier;
}
function publicUser(u) {
  return { id: u.id, name: u.name, email: S.maskEmail(u.email), phone: S.maskPhone(u.phone), identity: u.identity, tier: effectiveTier(u), tierExpiresAt: u.tier_expires_at, disclaimerAcked: legal.hasCurrentAck(u), disclaimerAckVersion: u.disclaimer_ack_version || null, mustChangePassword: !!u.must_change_password };
}
function parseDbTime(s) { return Date.parse(String(s).replace(' ', 'T') + 'Z'); } // DB 時間一律存 UTC
function utcNow() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }
function startOfTaipeiDay(ms) { const off = 8 * 3600e3; return Math.floor((ms + off) / 86400e3) * 86400e3 - off; }
function audit(actorId, action, target, detail, req) {
  db.prepare('INSERT INTO audit_log (actor_id,action,target,detail,ip) VALUES (?,?,?,?,?)').run(actorId, action, target, detail, req ? req.ip : null);
}
// 僅移除已知的內建測試管理員（email 固定為 RETIRED_TEST_ADMIN_EMAIL）；其工作階段與該帳號自己的使用紀錄一併刪除，不動其他會員或他們的訂單。
// audit_log.actor_id 沒有 FK，但為保留稽核列、避免日後加上 FK 時刪除失敗，只把該帳號的 actor_id 設為 NULL。
// 失敗時整筆交易回滾，只印安全訊息，不讓啟動中斷。
function removeRetiredTestAdmin() {
  try {
    const u = db.prepare('SELECT id FROM users WHERE lower(email)=?').get(RETIRED_TEST_ADMIN_EMAIL);
    if (!u) return;
    db.transaction(() => {
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
      db.prepare('DELETE FROM ai_usage WHERE user_id=?').run(u.id);
      db.prepare('DELETE FROM bookings WHERE user_id=?').run(u.id);
      const nos = db.prepare('SELECT order_no FROM orders WHERE user_id=?').all(u.id);
      const delEv = db.prepare('DELETE FROM payment_events WHERE order_no=?');
      for (const o of nos) delEv.run(o.order_no);
      db.prepare('DELETE FROM orders WHERE user_id=?').run(u.id);
      db.prepare('UPDATE audit_log SET actor_id=NULL WHERE actor_id=?').run(u.id);
      db.prepare('DELETE FROM login_attempts WHERE lower(account)=?').run(RETIRED_TEST_ADMIN_EMAIL);
      db.prepare('DELETE FROM users WHERE id=? AND lower(email)=?').run(u.id, RETIRED_TEST_ADMIN_EMAIL);
    })();
    console.log('[初始化] 已移除內建測試管理員帳號及其工作階段。');
  } catch {
    console.warn('[初始化] 移除內建測試管理員失敗，已略過');
  }
}

function ensureAdmin() {
  const has = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").get().c;
  if (has) return;
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!email || pw.length < 12 || /請改/.test(pw)) {
    console.warn('[初始化] 資料庫沒有管理員帳號，且未設定有效的 ADMIN_EMAIL／ADMIN_PASSWORD。後台現在無法登入；請由負責人在主機環境（例如 Render 後台）以遮罩方式設定這兩個環境變數後重新啟動。不會自動建立測試帳號。');
    return;
  }
  try { S.V.email(email); S.V.password(pw); }
  catch {
    console.warn('[初始化] ADMIN_EMAIL 或 ADMIN_PASSWORD 格式不符，未建立管理員。後台現在無法登入。');
    return;
  }
  db.prepare("INSERT INTO users (role,name,email,password_hash) VALUES ('admin','管理員',?,?)").run(email, S.hashPassword(pw));
  console.log('[初始化] 已建立管理員帳號。請立即登入後台修改密碼，並從環境變數移除 ADMIN_PASSWORD。');
}
function loadOrCreateSecret(file) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try { return fs.readFileSync(file, 'utf8').trim(); } catch {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
