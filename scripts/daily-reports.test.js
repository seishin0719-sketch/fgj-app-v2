'use strict';
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { formatPublishedLabel, parsePublishedAt, publicItem, input, parseLimit } = require('../lib/daily-reports');

describe('每日報日期時間（Asia/Taipei，不再有「今日／昨日」標籤）', () => {
  it('台北 00:00 整點顯示該日日期與 00:00', () => {
    assert.equal(formatPublishedLabel('2026-12-01 16:00:00'), '12/2 00:00');
  });
  it('台北前一日 23:59 顯示前一日', () => {
    assert.equal(formatPublishedLabel('2026-12-01 15:59:59'), '12/1 23:59');
  });
  it('12/17 日報（UTC 00:0x）顯示 12/17 08:0x', () => {
    assert.equal(formatPublishedLabel('2026-12-17 00:06:00'), '12/17 08:06');
    assert.equal(formatPublishedLabel('2026-12-17 00:01:00'), '12/17 08:01');
  });
  it('UTC 跨日：UTC 12/16 16:30 = 台北 12/17 00:30', () => {
    assert.equal(formatPublishedLabel('2026-12-16 16:30:00'), '12/17 00:30');
  });
  it('再早一日顯示 M/D', () => {
    assert.equal(formatPublishedLabel('2026-11-29 16:00:00'), '11/30 00:00');
  });
  it('跨年顯示 M/D（不含年份）', () => {
    assert.equal(formatPublishedLabel('2025-12-30 16:00:00'), '12/31 00:00');
  });
  it('不論哪一天，都不會出現「今日」「昨日」', () => {
    for (const v of ['2026-12-17 00:06:00', '2026-12-16 02:00:00', '2026-12-03 02:51:00']) {
      assert.doesNotMatch(formatPublishedLabel(v), /今日|昨日/);
    }
  });
  it('空值或無效值回空字串', () => {
    assert.equal(formatPublishedLabel(null), '');
    assert.equal(formatPublishedLabel('bad'), '');
  });
  it('前台列表與詳情不再寫死「今日／昨日」（空狀態「今日尚無更新」除外）', () => {
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const i = js.indexOf('function renderDailyReports');
    const j = js.indexOf('function openNews');
    const list = js.slice(i, j);
    const modal = js.slice(j, j + 2500);
    assert.doesNotMatch(list, /今日(?!尚無更新)|昨日/);
    assert.doesNotMatch(modal, /今日|昨日/);
  });
});

describe('發布時間解析', () => {
  it('datetime-local 視為台北時間並存 UTC', () => {
    assert.equal(parsePublishedAt('2026-12-02T00:00'), '2026-12-01 16:00:00');
  });
  it('空白且可選時回傳 null', () => {
    assert.equal(parsePublishedAt('', { optional: true }), null);
  });
  it('空白且必填時丟錯', () => {
    assert.throws(() => parsePublishedAt('', { optional: false }), /發布時間/);
  });
});

describe('公開輸出與驗證', () => {
  const row = {
    id: 1, title: '<b>標題</b>', category: '新聞', source_name: '來源',
    source_url: 'https://example.com/a', featured: 1,
    published_at: '2026-12-01 16:00:00', summary: '摘要', body: '內文<script>'
  };
  it('未付費只回標題，不含摘要、內文與原文網址', () => {
    const item = publicItem(row, { paid: false, now: new Date('2026-12-01T16:00:00Z') });
    assert.equal(item.locked, true);
    assert.equal(item.title, '<b>標題</b>');
    assert.equal(item.summary, '');
    assert.equal(item.body, '');
    assert.equal(item.source_url, '');
    assert.equal(item.date_label, '12/2 00:00');
    assert.equal(item.featured, true);
  });
  it('付費會員看得到完整內容', () => {
    const item = publicItem(row, { paid: true, now: new Date('2026-12-01T16:00:00Z') });
    assert.equal(item.locked, false);
    assert.equal(item.body, '內文<script>');
    assert.equal(item.source_url, 'https://example.com/a');
  });
  it('網址必填且須 http(s)', () => {
    const base = { title: 't', source_name: 's', category: '新聞', body: 'b' };
    assert.throws(() => input({ ...base, source_url: '' }), /連結|http/);
    assert.throws(() => input({ ...base, source_url: 'javascript:alert(1)' }), /連結|http/);
    assert.throws(() => input({ ...base, source_url: 'https://example.com', category: '其他' }), /類別/);
    const d = input({ ...base, source_url: 'https://example.com/x', status: 'draft' });
    assert.equal(d.status, 'draft');
    assert.match(d.source_url, /^https:\/\/example.com\/x/);
  });
  it('limit 預設 20、上限 50', () => {
    assert.equal(parseLimit(), 20);
    assert.equal(parseLimit('50'), 50);
    assert.equal(parseLimit('99'), 50);
    assert.throws(() => parseLimit('0'), /筆數/);
  });
});

describe('資料表遷移不寫入示範新聞', () => {
  it('兩次開啟同一資料庫後 daily_reports 仍為空，且既有表不受影響', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-dr-'));
    const file = path.join(dir, 't.sqlite');
    try {
      const { open } = require('../lib/db');
      const db1 = open(file);
      const users = db1.prepare("SELECT COUNT(*) c FROM users").get().c;
      const kb = db1.prepare("SELECT COUNT(*) c FROM kb_articles").get().c;
      assert.equal(db1.prepare("SELECT COUNT(*) c FROM daily_reports").get().c, 0);
      db1.close();
      const db2 = open(file);
      assert.equal(db2.prepare("SELECT COUNT(*) c FROM daily_reports").get().c, 0);
      assert.equal(db2.prepare("SELECT COUNT(*) c FROM users").get().c, users);
      assert.equal(db2.prepare("SELECT COUNT(*) c FROM kb_articles").get().c, kb);
      const names = db2.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='daily_reports'").get();
      assert.ok(names);
      db2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
