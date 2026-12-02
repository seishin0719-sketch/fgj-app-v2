/* 臺北日曆日與跨日邊界。node --test scripts/taipei-calendar.test.js
   以注入的 now 固定時間，不改系統時鐘。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/taipei-calendar.js');
const clock = require('../lib/clock.js');

const MSG = '預約時間必須是明天之後，當天不能預約';

test('文案與時區常數', () => {
  assert.equal(cal.TZ, 'Asia/Taipei');
  assert.equal(cal.MSG_TODAY, MSG);
});

test('台北 23:59：當天不可約、明天可約', () => {
  const now = Date.parse('2026-12-02T15:59:59.000Z'); // 台北 2026-12-02 23:59:59
  assert.equal(cal.today(now), '2026-12-02');
  assert.equal(cal.tomorrow(now), '2026-12-03');
  assert.equal(cal.minBookableDate(now), '2026-12-03');
  assert.equal(cal.isBookableDate('2026-12-02', now), false);
  assert.equal(cal.isBookableDate('2026-12-01', now), false);
  assert.equal(cal.isBookableDate('2026-12-03', now), true);
});

test('台北 00:00：日期已翻日，前一日與當天都不可約', () => {
  const now = Date.parse('2026-12-02T16:00:00.000Z'); // 台北 2026-12-03 00:00:00
  assert.equal(cal.today(now), '2026-12-03');
  assert.equal(cal.tomorrow(now), '2026-12-04');
  assert.equal(cal.isBookableDate('2026-12-02', now), false);
  assert.equal(cal.isBookableDate('2026-12-03', now), false);
  assert.equal(cal.isBookableDate('2026-12-04', now), true);
});

test('UTC 日期與台北日期不同（UTC 16:30＝台北隔日 00:30）', () => {
  const now = Date.parse('2026-12-02T16:30:00.000Z');
  const utcYmd = new Date(now).toISOString().slice(0, 10);
  assert.equal(utcYmd, '2026-12-02');
  assert.equal(cal.today(now), '2026-12-03');
  assert.equal(cal.isBookableDate('2026-12-02', now), false);
  assert.equal(cal.isBookableDate('2026-12-03', now), false);
  assert.equal(cal.isBookableDate('2026-12-04', now), true);
});

test('UTC 與台北日期相同的午後（UTC 07:00＝台北 15:00）', () => {
  const now = Date.parse('2026-12-02T07:00:00.000Z');
  assert.equal(new Date(now).toISOString().slice(0, 10), '2026-12-02');
  assert.equal(cal.today(now), '2026-12-02');
  assert.equal(cal.tomorrow(now), '2026-12-03');
});

test('跨年：台北 12/31 23:59 與 1/1 00:00', () => {
  const nye = Date.parse('2026-12-31T15:59:59.000Z');
  assert.equal(cal.today(nye), '2026-12-31');
  assert.equal(cal.tomorrow(nye), '2027-01-01');
  assert.equal(cal.isBookableDate('2026-12-31', nye), false);
  assert.equal(cal.isBookableDate('2027-01-01', nye), true);
  const ny = Date.parse('2026-12-31T16:00:00.000Z');
  assert.equal(cal.today(ny), '2027-01-01');
  assert.equal(cal.tomorrow(ny), '2027-01-02');
  assert.equal(cal.isBookableDate('2027-01-01', ny), false);
  assert.equal(cal.isBookableDate('2027-01-02', ny), true);
});

test('clock.setNow 可注入且 reset 後恢復；production 不吃 FGJ_NOW_MS', () => {
  const frozen = Date.parse('2026-12-02T15:59:59.000Z');
  clock.reset();
  clock.setNow(frozen);
  assert.equal(clock.now(), frozen);
  clock.reset();
  const a = clock.now();
  const b = Date.now();
  assert.ok(Math.abs(a - b) < 50);
  const prevEnv = process.env.NODE_ENV;
  const prevMs = process.env.FGJ_NOW_MS;
  try {
    process.env.NODE_ENV = 'production';
    process.env.FGJ_NOW_MS = String(frozen);
    clock.reset();
    assert.ok(Math.abs(clock.now() - Date.now()) < 50, 'production 不可用 FGJ_NOW_MS 把時鐘凍住');
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevMs == null) delete process.env.FGJ_NOW_MS;
    else process.env.FGJ_NOW_MS = prevMs;
    clock.reset();
  }
});
