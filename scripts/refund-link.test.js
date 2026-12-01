/* 付款頁「退款見服務條款第 7 條」：node --test scripts/refund-link.test.js
   確認條款第 7 條確為退款條文、付款頁（前台升級方案視窗）有連結且連到條款頁該條錨點。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

test('條款第 7 條確為「七日內解除契約與退款」，付款頁含「退款見服務條款第 7 條」並連到條款頁', () => {
  const terms = fs.readFileSync(path.join(ROOT, 'content/legal/01_服務條款_v0.8.md'), 'utf8');
  assert.match(terms, /^## 第 7 條　七日內解除契約與退款$/m);
  for (const f of ['public/js/bridge.js', 'public/js/app.js']) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.match(t, /退款規則見<a[^>]*href="\/terms\.html#art-7"[^>]*>服務條款第 7 條<\/a>/, f);
  }
  const pages = require('../lib/legal-pages');
  assert.match(pages.page('terms'), /<h2 id="art-7">第 7 條　七日內解除契約與退款<\/h2>/);
});
