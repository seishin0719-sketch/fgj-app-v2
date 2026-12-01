/* 靜態內容測試：node --test scripts/legal-content.test.js
   涵蓋 SOP I3／I4／I6／I9／I10、範本 t2／t4／t6／t15／t16、緊急指南 G4／G6 依阿法修訂稿落實；
   以及條款 v0.8／隱私權政策 v0.6 頁面的內部標記清理。不使用任何金鑰。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');

function loadFront() {
  const src = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const stub = new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : stub),
    apply: () => stub, construct: () => stub, set: () => true
  });
  const ctx = vm.createContext({ document: stub, window: stub, localStorage: stub, console, setTimeout: () => 0, setInterval: () => 0, fetch: () => Promise.reject(new Error('no')), URL, Date, Math, JSON, Intl, location: stub, navigator: stub });
  vm.runInContext(src + '\n;globalThis.__out={ISSUES,TEMPLATES,GUIDES,CATS};', ctx);
  return ctx.__out;
}
// 專案規定頁面不得出現的專線號碼（以拼接方式寫，避免測試檔自己被全專案掃描抓到）
const NO_A = ['412', '8518'].join('-'), NO_B = ['19', '58'].join('');
const F = loadFront();
const issue = t => F.ISSUES.find(x => x.t.includes(t));
const tpl = id => F.TEMPLATES.find(x => x.id === id);
const text = i => [i.t, i.law, i.tip, i.src || '', i.lawyer || '', ...i.steps.flat()].join('\n');

test('SOP 共 12 則、每則六步；有範本連結者都對得到實際範本', () => {
  assert.equal(F.ISSUES.length, 12);
  for (const i of F.ISSUES) {
    assert.equal(i.steps.length, 6, i.t);
    const norm = s => s.replace(/／/g, '/').replace(/（[^）]*）/g, '').trim();
    assert.ok(F.TEMPLATES.some(t => norm(t.name) === norm(i.tpl)), i.t + ' 的範本「' + i.tpl + '」找不到');
  }
});

test('I6 失聯／遺留物：不要自己開門進去；不再有「會同開鎖」「僅負保管義務」', () => {
  const i = issue('失聯');
  const s = text(i);
  assert.match(s, /不要自己開門進去/);
  assert.match(s, /專法第 12 條第 1 項/);
  assert.match(s, /視為拋棄/);
  assert.doesNotMatch(s, /會同里長、警員或律師開啟門鎖|僅負保管義務|所有權仍屬承租人/);
  assert.equal(i.tpl, '遺留物限時取回催告通知書');
  assert.match(i.lawyer, /相當期限/);
  assert.match(i.lawyer, /貴重物品/);
});

test('I10：標題改為「租期到了不續約、為重建收回房屋」；土地法第 100 條標待律師確認；不再說「不得拒絕續租」', () => {
  const i = issue('不續約');
  assert.equal(i.t, '租期到了不續約、為重建收回房屋');
  assert.ok(!F.ISSUES.some(x => x.t.includes('都更')));
  const s = text(i);
  assert.match(s, /土地法第 100 條[^。]*待律師確認/);
  assert.match(i.lawyer, /土地法第 100 條/);
  assert.match(s, /民法第 450 條第 1 項/);
  assert.match(s, /三個月/);
  assert.doesNotMatch(s, /必須有「正當事由」並提前 3 個月通知|否則不得拒絕續租/);
  assert.match(i.tip, /不要以「收回自用」為理由/);
});

test('I3 提前終止：民法第 453 條改引原文（依第 450 條第 3 項先期通知）；法定事由不得要求賠償；違約金上限一個月；範本接 t15', () => {
  const i = issue('提前終止');
  const s = text(i);
  assert.match(i.law, /應依第四百五十條第三項之規定，先期通知/);
  assert.doesNotMatch(i.law, /其終止契約應依約定，並應先期通知/);
  assert.match(s, /房東不得要求任何賠償/);
  assert.match(s, /最高不得超過一個月租金/);
  assert.equal(i.tpl, '提前終止租約協議書');
  assert.equal(tpl('t15').name, i.tpl);
});

test('I9 租金調漲：租期中不得片面調漲；民法第 442 條引原文；範本接 t16；分類改「其他」', () => {
  const i = issue('租金調漲');
  assert.equal(i.c, '其他');
  const s = text(i);
  assert.match(i.law, /但其租賃定有期限者，不在此限/);
  assert.match(s, /不得藉任何理由要求調漲租金/);
  assert.match(s, /房客不同意，房東不能片面調漲/);
  assert.doesNotMatch(s, /每屆滿一年得調整租金|每屆滿一年，出租人得依公告地價/);
  assert.equal(i.tpl, '租金調整同意書');
  assert.equal(tpl('t16').name, i.tpl);
  assert.ok(F.CATS.includes(i.c));
});

test('I4 請求遷讓：專法第 10 條沒有收回自用；調解須法院核定；強執第 124 條「得」；公證限制；不再寫 7–15 日', () => {
  const i = issue('遷讓');
  const s = text(i);
  assert.match(s, /專法第 10 條<\/?b?>?[^。]*沒有「收回自用」/);
  assert.match(s, /要經法院核定/);
  assert.match(s, /公證法第 13 條第 1 項第 3 款/);
  assert.match(s, /執行法院「得」解除/);
  assert.doesNotMatch(s, /7-15 日|7–15 日|應解除/);
  assert.doesNotMatch(s, /出租人收回自用/);
});

test('SOP 稿內指向尚未上線之補寫稿 B3／B5 的交叉引用已拿掉；內部資料夾字樣不外露；不含專線號碼', () => {
  const all = ['失聯', '不續約', '提前終止', '租金調漲', '遷讓'].map(k => text(issue(k))).join('\n');
  assert.doesNotMatch(all, /補寫 B\d|見 B\d|statutes\/|同 pcode|同上/);
  assert.ok(!all.includes(NO_A) && !all.includes(NO_B));
  for (const k of ['失聯', '不續約', '提前終止', '租金調漲', '遷讓']) {
    const i = issue(k);
    assert.match(i.disc, /不是律師或會計師對個案的法律意見/);
    assert.match(i.src, /查核日 2026-11-25/);
  }
});

test('範本 t2：不再寫「送達即終止」，改為專法第 10 條預告期並說明公證界線', () => {
  const t = tpl('t2');
  assert.ok(!t.fields.some(f => f.k === 'dl' || f.id === 'dl'), '遷讓期限（日）欄位已由終止日取代');
  const out = t.gen({ tn: '王小明', ta: '高雄市某路1號', ds: '2026-01-01', de: '2026-03-31', amt: '56000', td: '2027-01-15', ll: '張三', la: 'x', ln: '0' });
  assert.doesNotMatch(out, /自本函送達台端之日起，雙方租賃關係即告終止/);
  assert.match(out, /第10條第1項第2款、第2項第1款/);
  assert.match(out, /終止前三十日」屆滿之日（即 2027-01-15）/);
  assert.match(out, /並非本函送達之日/);
  assert.match(out, /公證法第13條第1項第3款/);
  assert.match(out, /不會自行換鎖、斷水斷電或進入房屋/);
});

test('範本 t4：依專法第 12 條（點交後催告、視為拋棄、處理費用得由押金扣除），不再寫「所有權仍屬台端」', () => {
  const out = tpl('t4').gen({ tn: '王小明', addr: '某地', items: '沙發', dl: '30', place: '倉庫', fee: '0', ll: '張三' });
  assert.doesNotMatch(out, /所有權仍屬台端|保管義務|逕為廢棄處理/);
  assert.match(out, /第12條第2項，視為台端拋棄/);
  assert.match(out, /處理費用得由押金扣除/);
  assert.match(out, /第12條第1項視為完成點交/);
});

test('範本 t6：不續約改依民法第 450、451 條，不再寫「收回自用」「專法 3 個月」', () => {
  const t = tpl('t6');
  const out = t.gen({ yn: '不續約', tn: '王小明', addr: '某地', end: '2027-03-31', ll: '張三', rep: '租期屆滿前30日' });
  assert.doesNotMatch(out, /收回自用|於租期屆滿前 3 個月以書面通知/);
  assert.match(out, /民法第450條第1項/);
  assert.match(out, /民法第451條/);
  const keep = t.gen({ yn: '續約', tn: '王小明', addr: '某地', end: '2027-03-31', ll: '張三', rent: '28000', rep: '租期屆滿前30日' });
  assert.match(keep, /同意於租期屆滿後續約/);
});

test('緊急指南 G4、G6：不再叫人會同里長或警員開門；改為報警／先確認租約消滅、催告點交', () => {
  const g4 = F.GUIDES.find(g => g.t === '房客反鎖或失聯');
  const g6 = F.GUIDES.find(g => g.t === '房客欠租失聯搬空');
  assert.match(g4.c, /不要自行開門進入/);
  assert.match(g4.c, /110 或 119/);
  assert.doesNotMatch(g4.c, /會同里長或警員到場/);
  assert.match(g6.c, /視為完成點交/);
  assert.match(g6.c, /視為拋棄/);
  assert.doesNotMatch(g6.c, /會同第三方清點遺留物|妥善保管切勿丟棄/);
  for (const g of [g4, g6]) assert.ok(!g.c.includes(NO_A));
});

test('條款 v0.8／隱私權政策 v0.6 頁面檔：已獲回答的內部標記已清除；待決標記仍保留；無內部引言框', () => {
  const T = fs.readFileSync(path.join(ROOT, 'content/legal/01_服務條款_v0.8.md'), 'utf8');
  const P = fs.readFileSync(path.join(ROOT, 'content/legal/04_隱私權政策_v0.6.md'), 'utf8');
  const cut = '▼▼▼ 以下為內部起草說明';
  const tv = T.slice(0, T.indexOf(cut)), pv = P.slice(0, P.indexOf(cut));
  for (const v of [tv, pv]) {
    const left = (v.match(/【育誠已確認[^】]*】/g) || []).filter(x => !/待/.test(x)); // 含「待」的是仍待決定的混合標記，依規則保留
    assert.deepEqual(left, [], '純確認標記必須全部清除');
    assert.doesNotMatch(v, /【內部標示/);
    assert.doesNotMatch(v, /^>/m);
  }
  assert.doesNotMatch(tv, /育誠 2026-12-02 通話確認正確/);
  assert.doesNotMatch(tv, /【待育誠回答：重大修改是否重新勾選】/);
  assert.doesNotMatch(tv, /6\. 未使用之次數：【待育誠決定】/);
  assert.match(tv, /本公司不對 Live 諮詢錄音或錄影。/);
  assert.match(tv, /【連結待補：隱私權政策網址】/);
  // 仍待決定者必須保留，不可被誤刪
  for (const m of ['【待補：合作律師或律師事務所名稱', '【待育誠決定，⚖️A20 請律師確認】', '【待育誠回答：時數，例如 72 小時】', '【待育誠回答：版本保存位置】', '七日內已使用之 Live 諮詢，是否另行收費【待育誠決定】']) {
    assert.ok(tv.includes(m), '應保留：' + m);
  }
  assert.ok(pv.includes('【待確認】'));
  assert.doesNotMatch(pv, /小編須於上線前確認網頁前端沒有第三方追蹤工具/);
  assert.match(pv, /fgj_sid：登入狀態，會員有效 7 天、後台管理員有效 4 小時/);
  assert.match(pv, /fgj_pre：登入前的安全防護識別碼/);
});

test('條款頁渲染：不得殘留未轉換的 Markdown 表格線，第 7 條算例兩例俱在', () => {
  const { convert } = require('../lib/md-simple');
  const T = fs.readFileSync(path.join(ROOT, 'content/legal/01_服務條款_v0.8.md'), 'utf8');
  const html = convert(T.slice(0, T.indexOf('▼▼▼ 以下為內部起草說明')));
  assert.doesNotMatch(html, /\|---\||\| 情況 \|/);
  assert.match(html, /例一：用了 3 個月又 10 天/);
  assert.match(html, /例二：用了 3 個月又 15 天/);
  assert.match(html, /NT\$1,333/);
});
