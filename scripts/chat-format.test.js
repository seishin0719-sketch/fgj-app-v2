/* 單元測試：node --test scripts/chat-format.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { formatChatText, escapeHtml } = require('../public/js/chat-format');

test('黏在同一段的步驟會拆成一行一點', () => {
  const src = '這是測試回覆，僅供檢查版面。 1. 先確認契約與現況 2. 再與對方書面溝通 3. 必要時申請調解 以上僅供參考，不保證結果，最終仍請律師確認。';
  const out = formatChatText(src);
  const lines = out.split('\n');
  assert.ok(lines[0].startsWith('這是測試回覆'));
  assert.equal(lines[1], '1. 先確認契約與現況');
  assert.equal(lines[2], '2. 再與對方書面溝通');
  assert.equal(lines[3], '3. 必要時申請調解');
  assert.match(lines[4], /以上僅供參考/);
});

test('已有換行的步驟不會重複插入空行', () => {
  const src = '結論先說。\n1. 第一步\n2. 第二步\n以上僅供參考，不保證結果，最終仍請律師確認。';
  assert.equal(formatChatText(src), src);
});

test('不會把金額或條號誤拆行', () => {
  const src = '修繕費用約 2.5 萬元，可依民法第429條與第430條處理。';
  assert.equal(formatChatText(src), src);
});

test('escapeHtml 保留換行並跳脫 HTML', () => {
  const html = escapeHtml('結論。<b>注意</b> 1. 先拍照 2. 再通知');
  assert.match(html, /結論。&lt;b&gt;注意&lt;\/b&gt;<br>1\. 先拍照<br>2\. 再通知/);
});
