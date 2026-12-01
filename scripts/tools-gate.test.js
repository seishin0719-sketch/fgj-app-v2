/* 鑽石工具閘道測試：node --test scripts/tools-gate.test.js
   涵蓋：稅務概估公式不變、未登入 401、免費／金牌 403、鑽石 200、
   偽造前端等級無效、過期或降級後立即失效、公開前台不含示範資料。
   全程 mock，不使用真實金鑰。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('../node_modules/better-sqlite3');
const { estimateTax, DEMO_PROPERTIES } = require('../lib/tools-demo');

const ROOT = path.join(__dirname, '..');
const DEMO_MARKERS = [
  '$182K', '182K',
  '忠孝東路三段', '南京東路五段', '信義路二段',
  '羅斯福路 · 7F', '板橋文化路', '桃園中正路',
  '忠孝東路 3F 租約到期', '南京東路 5F 租金未繳', '信義路 2F 熱水器報修'
];

test('稅務概估公式與原前台一致（包租／代管）', () => {
  const bag = estimateTax('bag', 300000, 220000);
  assert.equal(bag.profit, 80000);
  assert.equal(bag.businessTaxMonth, 4000);
  assert.equal(bag.incomeTaxYear, 96000);
  assert.equal(bag.yearlyTotal, 144000);
  assert.equal(bag.modeLabel, '包租（轉租）');

  const agent = estimateTax('agent', 300000, 220000);
  assert.equal(agent.fee, 30000);
  assert.equal(agent.businessTaxMonth, 1500);
  assert.equal(agent.incomeTaxYear, 36000);
  assert.equal(agent.yearlyTotal, 54000);
  assert.equal(agent.modeLabel, '代管（受託管理）');

  // 代管模式成本不納入稅額計算（沿用原前台）
  const agent2 = estimateTax('agent', 300000, 0);
  assert.equal(agent2.yearlyTotal, agent.yearlyTotal);

  const zero = estimateTax('bag', 100, 200);
  assert.equal(zero.profit, 0);
  assert.equal(zero.yearlyTotal, 0);

  assert.throws(() => estimateTax('other', 1, 1));
});

test('示範資料為 6 戶且本月租金標示 $182K，並標示為示範', () => {
  assert.equal(DEMO_PROPERTIES.demo, true);
  assert.equal(DEMO_PROPERTIES.stats.propertyCount, 6);
  assert.equal(DEMO_PROPERTIES.stats.monthlyRentLabel, '$182K');
  assert.equal(DEMO_PROPERTIES.stats.monthlyRent, 182000);
  assert.equal(DEMO_PROPERTIES.properties.length, 6);
  assert.equal(DEMO_PROPERTIES.reminders.length, 3);
  assert.match(DEMO_PROPERTIES.demoNote, /示範資料/);
});

test('公開前台（app.html／app.js／bridge.js）不再內嵌示範物件資料', () => {
  const files = [
    path.join(ROOT, 'public/app.html'),
    path.join(ROOT, 'public/js/app.js'),
    path.join(ROOT, 'public/js/bridge.js')
  ];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const m of DEMO_MARKERS) {
      assert.equal(text.includes(m), false, `${path.relative(ROOT, f)} 不應含 ${m}`);
    }
  }
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /fgjRequireDiamondTool/);
  assert.match(appJs, /applyToolsDeepLink/);
});

function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-tools-'));
  const port = 3300 + Math.floor(Math.random() * 200);
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(port),
    DB_FILE: path.join(dir, 'test.sqlite'),
    PRICES_FILE: './config/prices.test.json',
    ADMIN_EMAIL: 'admin@test.local',
    ADMIN_PASSWORD: 'TestAdmin12345',
    PAYMENT_PROVIDER: 'mock',
    AI_FORCE_MOCK: '1'
  };
  delete env.GEMINI_API_KEY;
  delete env.LINE_CHANNEL_ACCESS_TOKEN;
  delete env.LINE_CHANNEL_SECRET;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  return { dir, port, srv, log: () => log, base: 'http://127.0.0.1:' + port, dbFile: path.join(dir, 'test.sqlite') };
}

async function waitHealth(base) {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('server not up');
}

class Client {
  constructor(base) { this.base = base; this.jar = {}; this.csrf = null; }
  cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  eat(r) {
    (r.headers.getSetCookie?.() || []).forEach(c => {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0/.test(c)) delete this.jar[k]; else this.jar[k] = v;
    });
  }
  async req(method, url, body, extra = {}) {
    const h = { Cookie: this.cookie(), ...(extra.headers || {}) };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf && !extra.noCsrf) h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(this.base + url, {
      method, headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    this.eat(r);
    let data = null; const t = await r.text(); try { data = JSON.parse(t); } catch { data = t; }
    return { status: r.status, data };
  }
  async session() {
    const r = await this.req('GET', '/api/session');
    this.csrf = r.data.csrfToken;
    return r.data;
  }
  async register(n, email, phone) {
    await this.session();
    const r = await this.req('POST', '/api/auth/register', {
      name: n, phone, email, identity: '其他',
      password: 'abc12345', password2: 'abc12345', agree: true
    });
    if (r.status !== 200) throw new Error('register failed ' + r.status + ' ' + JSON.stringify(r.data));
    await this.session();
    return r;
  }
}

function setTier(dbFile, email, tier, expiresSql) {
  const db = new Database(dbFile);
  if (tier === 'free') {
    db.prepare('UPDATE users SET tier=?, tier_expires_at=? WHERE email=?').run('free', null, email);
  } else {
    db.prepare(`UPDATE users SET tier=?, tier_expires_at=${expiresSql} WHERE email=?`).run(tier, email);
  }
  const row = db.prepare('SELECT tier, tier_expires_at FROM users WHERE email=?').get(email);
  db.close();
  return row;
}

test('API：未登入 401、免費 403、金牌 403、鑽石 200；偽造等級無效；過期與降級立即失效', async () => {
  const ctx = startServer();
  try {
    await waitHealth(ctx.base);

    const anon = new Client(ctx.base);
    let r = await anon.req('GET', '/api/tools/properties');
    assert.equal(r.status, 401, '未登入 GET properties → 401');
    r = await anon.req('POST', '/api/tools/tax-estimate', { mode: 'bag', income: 300000, cost: 220000 });
    assert.equal(r.status, 403, '未登入且無 CSRF → 先被 CSRF 擋下 403');

    await anon.session();
    r = await anon.req('POST', '/api/tools/tax-estimate', { mode: 'bag', income: 300000, cost: 220000, tier: 'diamond' });
    assert.equal(r.status, 401, '已取 CSRF 但未登入，即使帶 tier=diamond → 401');

    const free = new Client(ctx.base);
    await free.register('免費會員', 'free@example.com', '0900000101');
    r = await free.req('GET', '/api/tools/properties');
    assert.equal(r.status, 403);
    assert.match(String(r.data.error), /鑽石會員專屬/);
    r = await free.req('GET', '/api/tools/properties?tier=diamond');
    assert.equal(r.status, 403, '免費會員 query.tier=diamond 無法取得資料');
    r = await free.req('POST', '/api/tools/tax-estimate', { mode: 'bag', income: 300000, cost: 220000, tier: 'diamond' });
    assert.equal(r.status, 403, '免費會員 body.tier=diamond 無法試算');

    const gold = new Client(ctx.base);
    await gold.register('金牌會員', 'gold@example.com', '0900000102');
    setTier(ctx.dbFile, 'gold@example.com', 'gold', "datetime('now','+30 days')");
    const meGold = await gold.req('GET', '/api/me');
    assert.equal(meGold.data.user.tier, 'gold');
    r = await gold.req('GET', '/api/tools/properties');
    assert.equal(r.status, 403, '金牌 GET properties → 403');
    r = await gold.req('POST', '/api/tools/tax-estimate', { mode: 'agent', income: 1, cost: 0, tier: 'diamond', level: 'diamond' });
    assert.equal(r.status, 403, '金牌偽造請求參數無法試算');

    const dia = new Client(ctx.base);
    await dia.register('鑽石會員', 'dia@example.com', '0900000103');
    setTier(ctx.dbFile, 'dia@example.com', 'diamond', "datetime('now','+30 days')");
    const meDia = await dia.req('GET', '/api/me');
    assert.equal(meDia.data.user.tier, 'diamond');
    r = await dia.req('GET', '/api/tools/properties');
    assert.equal(r.status, 200, '鑽石 GET properties → 200');
    assert.equal(r.data.demo, true);
    assert.equal(r.data.stats.propertyCount, 6);
    assert.equal(r.data.stats.monthlyRentLabel, '$182K');
    assert.equal(r.data.properties.length, 6);
    assert.equal(r.data.properties[0].title, '忠孝東路三段 · 3F');
    r = await dia.req('POST', '/api/tools/tax-estimate', { mode: 'bag', income: 300000, cost: 220000 });
    assert.equal(r.status, 200, '鑽石 POST tax-estimate → 200');
    assert.equal(r.data.yearlyTotal, 144000);
    assert.equal(r.data.businessTaxMonth, 4000);
    r = await dia.req('POST', '/api/tools/tax-estimate', { mode: 'agent', income: 300000, cost: 220000 });
    assert.equal(r.status, 200);
    assert.equal(r.data.yearlyTotal, 54000);

    // 過期後不需重登，下一請求立即失效
    setTier(ctx.dbFile, 'dia@example.com', 'diamond', "datetime('now','-1 minutes')");
    const meExp = await dia.req('GET', '/api/me');
    assert.equal(meExp.data.user.tier, 'free', '過期後 /api/me 有效等級為免費');
    r = await dia.req('GET', '/api/tools/properties');
    assert.equal(r.status, 403, '過期後立即 403');
    r = await dia.req('POST', '/api/tools/tax-estimate', { mode: 'bag', income: 1, cost: 0 });
    assert.equal(r.status, 403, '過期後試算立即 403');

    // 重新開通後再降級為金牌，立即失效
    setTier(ctx.dbFile, 'dia@example.com', 'diamond', "datetime('now','+30 days')");
    r = await dia.req('GET', '/api/tools/properties');
    assert.equal(r.status, 200, '重新開通鑽石後可再取資料');
    setTier(ctx.dbFile, 'dia@example.com', 'gold', "datetime('now','+30 days')");
    const meDown = await dia.req('GET', '/api/me');
    assert.equal(meDown.data.user.tier, 'gold');
    r = await dia.req('GET', '/api/tools/properties');
    assert.equal(r.status, 403, '降級金牌後立即 403');
    r = await dia.req('POST', '/api/tools/tax-estimate', { mode: 'bag', income: 1, cost: 0, tier: 'diamond' });
    assert.equal(r.status, 403, '降級後即使偽造 tier 仍 403');

    // 公開檔案經伺服器送出亦不含示範資料
    const appHtml = await dia.req('GET', '/app.html');
    assert.equal(appHtml.status, 200);
    const appJs = await dia.req('GET', '/js/app.js');
    const bridge = await dia.req('GET', '/js/bridge.js');
    for (const [name, body] of [['app.html', appHtml.data], ['app.js', appJs.data], ['bridge.js', bridge.data]]) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      for (const m of DEMO_MARKERS) {
        assert.equal(text.includes(m), false, `伺服器送出的 ${name} 不應含 ${m}`);
      }
    }

    assert.doesNotMatch(ctx.log(), /AQ\.[A-Za-z0-9_-]{20,}|AIza/);
  } finally {
    try { ctx.srv.kill('SIGTERM'); } catch {}
    try { fs.rmSync(ctx.dir, { recursive: true, force: true }); } catch {}
  }
});
