/* 前台「法律工具」LAWS 測試：node --test scripts/laws-condo.test.js
   涵蓋新增類別「公寓大廈管理條例」：條數 14、條號與順序、施行細則標示、
   條文與官方向量檔逐字一致、既有 5 個類別與 e829ed9 完全相同。不使用任何金鑰。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const BASE_COMMIT = 'e829ed9';

function loadLaws(src) {
  const stub = new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : stub),
    apply: () => stub, construct: () => stub, set: () => true
  });
  const ctx = vm.createContext({ document: stub, window: stub, localStorage: stub, console, setTimeout: () => 0, setInterval: () => 0, fetch: () => Promise.reject(new Error('no')), URL, Date, Math, JSON, Intl, location: stub, navigator: stub });
  vm.runInContext(src + '\n;globalThis.__laws=LAWS;', ctx);
  return JSON.parse(JSON.stringify(ctx.__laws));
}
const cur = loadLaws(fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8'));
let base = null;
try { base = loadLaws(execFileSync('git', ['show', `${BASE_COMMIT}:public/js/app.js`], { cwd: ROOT, encoding: 'utf8' })); } catch (_) { base = null; }
const OFFICIAL = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/condo_full_official.json'), 'utf8'));
const condo = cur.find(l => l.t === '公寓大廈管理條例');

test('LAWS 共 6 個類別，新類別「公寓大廈管理條例」在最後', () => {
  assert.equal(cur.length, 6);
  assert.equal(cur[5].t, '公寓大廈管理條例');
  assert.deepEqual(Object.keys(condo).sort(), ['arts', 'd', 'i', 'src', 'sub', 't', 'u']);
  assert.equal(condo.src, '全國法規資料庫');
  assert.equal(condo.u, 'https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=D0070118');
});

test('新類別共 14 條：條例 13 條＋施行細則第 11 條', () => {
  assert.equal(condo.arts.length, 14);
  assert.deepEqual(condo.arts.map(a => a.n), ['第 5 條', '第 6 條', '第 8 條', '第 15 條', '第 16 條', '第 21 條', '第 22 條', '第 23 條', '第 25 條', '第 27 條', '第 31 條', '第 34 條', '第 36 條', '施行細則 第 11 條']);
  assert.ok(!condo.arts.some(a => a.n === '第 11 條'), '不可出現未標示的「第 11 條」');
});

test('新類別每條條文與官方全文逐字一致', () => {
  const law = new Map(OFFICIAL.D0070118.articles.map(a => [a.n, a.c]));
  const rule = new Map(OFFICIAL.D0070119.articles.map(a => [a.n, a.c]));
  for (const a of condo.arts) {
    const isRule = a.n.startsWith('施行細則');
    const key = a.n.replace('施行細則 ', '');
    const want = (isRule ? rule : law).get(key);
    assert.ok(want, `官方資料缺 ${a.n}`);
    assert.equal(a.c, want, `${a.n} 與官方全文不一致`);
  }
});

test('既有 5 個類別與 e829ed9 完全相同', { skip: base ? false : '找不到 git 基底 e829ed9' }, () => {
  assert.equal(base.length, 5);
  assert.deepEqual(cur.slice(0, 5), base);
});
