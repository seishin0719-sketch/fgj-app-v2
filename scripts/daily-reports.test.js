'use strict';
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { formatPublishedLabel, parsePublishedAt, publicItem, input, parseLimit } = require('../lib/daily-reports');

describe('每日報日期標籤（Asia/Taipei）', () => {
  // 2026-12-02 00:00:00 台北 = 2026-12-01 16:00:00 UTC
  const now = new Date('2026-12-01T16:00:00.000Z');

  it('當日台北 00:00 整點為今日', () => {
    assert.equal(formatPublishedLabel('2026-12-01 16:00:00', now), '今日');
  });
  it('前一秒（台北前一日 23:59:59）為昨日', () => {
    assert.equal(formatPublishedLabel('2026-12-01 15:59:59', now), '昨日');
  });
  it('同一台北日稍晚仍為今日', () => {
    assert.equal(formatPublishedLabel('2026-12-02 15:59:59', now), '今日');
  });
  it('再早一日顯示 M/D', () => {
    // 2026-11-30 00:00 台北 = 2026-11-29 16:00 UTC；today 為 12/02 時應顯示 11/30
    assert.equal(formatPublishedLabel('2026-11-29 16:00:00', now), '11/30');
  });
  it('跨年顯示 M/D（不含年份）', () => {
    // 2025-12-31 00:00 台北 = 2025-12-30 16:00 UTC
    assert.equal(formatPublishedLabel('2025-12-30 16:00:00', now), '12/31');
  });
  it('翌日 00:00 台北看前一日為昨日', () => {
    const next = new Date('2026-12-02T16:00:00.000Z'); // 2026-12-03 00:00 台北
    assert.equal(formatPublishedLabel('2026-12-02 15:59:59', next), '昨日');
    assert.equal(formatPublishedLabel('2026-12-02 16:00:00', next), '今日');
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
    assert.equal(item.date_label, '今日');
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
