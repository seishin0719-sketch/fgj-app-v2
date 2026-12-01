'use strict';
const fs = require('fs');
const path = require('path');
const md = require('./md-simple');
const legal = require('./legal-copy');

const DIR = path.join(__dirname, '../content/legal');
const FILES = {
  terms: '01_服務條款_v0.7.md',
  privacy: '04_隱私權政策_v0.5.md'
};

const DRAFT_BANNER = '草稿，尚待育誠與律師確認，非正式版本';
const PRICES_PATH = path.join(__dirname, '../config/prices.json');

function officialPriceNotice() {
  const prices = JSON.parse(fs.readFileSync(PRICES_PATH, 'utf8'));
  const g = prices.plans.gold;
  const d = prices.plans.diamond;
  return '草稿內價格與功能說明僅供參考，實際價格以 App 為準（金牌月 '
    + g.monthly + '／年 ' + g.yearly
    + '、鑽石月 ' + d.monthly + '／年 ' + d.yearly
    + '），待確認。';
}

const DRAFT_CUT = '▼▼▼ 以下為內部起草說明，正式版整段刪除 ▼▼▼';

function publicMarkdown(raw) {
  const src = String(raw || '');
  const i = src.indexOf(DRAFT_CUT);
  let out = i >= 0 ? src.slice(0, i) : src;
  out = out.replace(/(?:\r?\n\s*)+$/, '');
  out = out.replace(/(?:\r?\n---\s*)+$/, '');
  return out.replace(/(?:\r?\n\s*)+$/, '') + '\n';
}

function readDoc(kind) {
  const file = FILES[kind];
  if (!file) throw new Error('unknown legal page');
  const raw = fs.readFileSync(path.join(DIR, file), 'utf8');
  const visible = publicMarkdown(raw);
  return { file, raw, visible, html: md.convert(visible) };
}

function page(kind) {
  const L = legal.publicCopy();
  const isTerms = kind === 'terms';
  const title = isTerms ? (L.termsLabel + ' ' + L.termsVersion) : (L.privacyLabel + ' ' + L.privacyVersion);
  const other = isTerms
    ? '<a href="' + L.privacyUrl + '">' + md.escapeHtml(L.privacyLabel) + ' ' + md.escapeHtml(L.privacyVersion) + '</a>'
    : '<a href="' + L.termsUrl + '">' + md.escapeHtml(L.termsLabel) + ' ' + md.escapeHtml(L.termsVersion) + '</a>';
  const doc = readDoc(kind);
  return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Cache-Control" content="no-store">
<title>${md.escapeHtml(title)} — 房管家</title>
<style>
  body{font-family:"PingFang TC","Microsoft JhengHei",sans-serif;background:#F8F7FC;color:#1F2937;margin:0;line-height:1.75}
  .draft-banner{position:sticky;top:0;z-index:20;background:#9F1239;color:#fff;text-align:center;padding:10px 16px 10px;box-shadow:0 2px 8px rgba(0,0,0,.15)}
  .draft-banner-main{font-size:16px;font-weight:800;letter-spacing:.5px}
  .draft-banner-price{margin:8px auto 0;max-width:640px;background:#FFF7ED;color:#9F1239;border:1px solid #FECACA;border-radius:8px;padding:8px 12px;font-size:13px;font-weight:700;line-height:1.6}
  main{max-width:800px;margin:0 auto;background:#fff;padding:28px 24px 48px;box-shadow:0 4px 16px rgba(91,33,182,.08)}
  h1{color:#2E1065;font-size:22px;margin:0 0 8px;line-height:1.4}
  h2{color:#5B21B6;font-size:18px;margin:28px 0 10px}
  h3{color:#2E1065;font-size:16px;margin:20px 0 8px}
  p{margin:0 0 12px}
  blockquote{margin:12px 0;padding:10px 14px;background:#FFF7ED;border-left:4px solid #D4AF37;color:#7C2D12}
  hr{border:none;border-top:1px solid #EDE9FE;margin:24px 0}
  a{color:#5B21B6}
  ol,ul{margin:0 0 14px;padding-left:1.4em}
  li{margin:4px 0}
  table{border-collapse:collapse;width:100%;margin:12px 0 18px;font-size:14px}
  th,td{border:1px solid #EDE9FE;padding:8px 10px;text-align:left;vertical-align:top}
  th{background:#F5F3FF;color:#2E1065}
  .meta{font-size:13px;color:#6B7280;margin-bottom:16px}
  .nav{margin:20px 0 0;font-size:14px}
</style>
</head>
<body>
<div class="draft-banner">
  <div class="draft-banner-main">${md.escapeHtml(DRAFT_BANNER)}</div>
  <div class="draft-banner-price">${md.escapeHtml(officialPriceNotice())}</div>
</div>
<main>
  <div class="meta">文字版本：勾選 ${md.escapeHtml(L.version)}　｜　服務條款 ${md.escapeHtml(L.termsVersion)}　｜　隱私權政策 ${md.escapeHtml(L.privacyVersion)}</div>
  ${doc.html}
  <p class="nav"><a href="/app.html">返回 App</a>　｜　${other}</p>
</main>
</body>
</html>`;
}

module.exports = { page, readDoc, publicMarkdown, DRAFT_BANNER, DRAFT_CUT, officialPriceNotice, FILES, PRICES_PATH };
