'use strict';
/* 前台會員價格不得再寫死舊價；/api/config 須與價格設定檔一致。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BANNED = [
  '目前：金牌會員（月繳 $500）',
  '目前：鑽石會員（月繳 $1,000）',
  '目前：鑽石會員（月繳 $1000）',
  '原價 $500',
  '原價 $1,000',
  '原價 $1000',
  '年繳方案較月繳節省 60%',
  '月繳 $1,000'
];
const FRONT_FILES = [
  'public/js/app.js',
  'public/js/bridge.js',
  'public/js/mock-pay.js',
  'public/app.html',
  'views/mock-pay.html'
];

test('前台靜態檔不得出現已作廢的會員價格文字', () => {
  const hits = [];
  for (const rel of FRONT_FILES) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const b of BANNED) {
      if (text.includes(b)) hits.push(rel + '：' + b);
    }
  }
  assert.deepEqual(hits, [], '舊價格殘留：' + hits.join('；'));
});

test('app.js 與 bridge.js 改由 /api/config（FGJ_PRICES／CFG.plans）顯示價格', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const bridge = fs.readFileSync(path.join(ROOT, 'public/js/bridge.js'), 'utf8');
  assert.match(app, /window\.FGJ_PRICES/);
  assert.match(app, /function planSubText/);
  assert.match(app, /function fmtPlanMoney/);
  assert.doesNotMatch(app, /月繳 \$500/);
  assert.doesNotMatch(app, /月繳 \$1,000/);
  assert.match(bridge, /window\.FGJ_PRICES\s*=\s*\{\s*currency:\s*CFG\.currency,\s*plans:\s*CFG\.plans\s*\}/);
  assert.match(bridge, /CFG\.plans/);
  assert.match(bridge, /pl\.monthly/);
  assert.match(bridge, /pl\.yearly/);
});

async function withServer(pricesFile, fn) {
  const PORT = 3600 + Math.floor(Math.random() * 300);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-price-unit-'));
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(PORT),
    DB_FILE: path.join(tmp, 'test.sqlite'),
    PRICES_FILE: pricesFile,
    PAYMENT_PROVIDER: 'mock',
    PAYMENT_WEBHOOK_SECRET: 'price-unit-test-secret',
    AI_FORCE_MOCK: '1',
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: ''
  };
  delete env.GEMINI_API_KEY;
  delete env.LINE_CHANNEL_ACCESS_TOKEN;
  delete env.LINE_CHANNEL_SECRET;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  try {
    const base = 'http://127.0.0.1:' + PORT;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(base + '/api/health')).ok) break; } catch {}
      await new Promise(r => setTimeout(r, 100));
      if (i === 79) throw new Error('server not up\n' + log);
    }
    await fn(base);
  } finally {
    try { srv.kill('SIGTERM'); } catch {}
    await new Promise(r => setTimeout(r, 200));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

test('/api/config 正式價與 config/prices.json 一致', async () => {
  const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/prices.json'), 'utf8'));
  await withServer('./config/prices.json', async (base) => {
    const r = await fetch(base + '/api/config');
    assert.equal(r.ok, true);
    const cfg = await r.json();
    assert.equal(cfg.currency, 'TWD');
    assert.equal(cfg.plans.gold.monthly, prices.plans.gold.monthly);
    assert.equal(cfg.plans.gold.yearly, prices.plans.gold.yearly);
    assert.equal(cfg.plans.diamond.monthly, prices.plans.diamond.monthly);
    assert.equal(cfg.plans.diamond.yearly, prices.plans.diamond.yearly);
    assert.equal(cfg.plans.gold.monthly, 200);
    assert.equal(cfg.plans.gold.yearly, 2000);
    assert.equal(cfg.plans.diamond.monthly, 500);
    assert.equal(cfg.plans.diamond.yearly, 5000);
  });
});

test('/api/config 在測試價檔時回傳 1／10／2／20，不混用正式價', async () => {
  await withServer('./config/prices.test.json', async (base) => {
    const cfg = await (await fetch(base + '/api/config')).json();
    assert.equal(cfg.plans.gold.monthly, 1);
    assert.equal(cfg.plans.gold.yearly, 10);
    assert.equal(cfg.plans.diamond.monthly, 2);
    assert.equal(cfg.plans.diamond.yearly, 20);
  });
});
