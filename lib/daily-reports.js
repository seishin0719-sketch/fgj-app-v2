'use strict';
const S = require('./security');

const CATEGORIES = ['新聞', '政策變動', '熱門討論'];
const STATUSES = ['draft', 'published'];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const ICONS = { '新聞': '📰', '政策變動': '⚖️', '熱門討論': '💬' };

function parseDbTime(s) {
  if (s == null || s === '') return NaN;
  const raw = String(s);
  if (/[zZ]$/.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw)) return Date.parse(raw);
  if (raw.includes('T')) return Date.parse(raw + 'Z');
  return Date.parse(raw.replace(' ', 'T') + 'Z');
}

function taipeiYmd(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric'
  }).formatToParts(new Date(ms));
  const get = t => +parts.find(p => p.type === t).value;
  return { y: get('year'), m: get('month'), d: get('day') };
}

function dayKey({ y, m, d }) { return y * 10000 + m * 100 + d; }

/** 依發布時間（UTC）與現在時間，以台灣時區顯示「今日／昨日／M/D」。 */
function formatPublishedLabel(publishedAt, now = new Date()) {
  const ms = parseDbTime(publishedAt);
  if (!Number.isFinite(ms)) return '';
  const nowMs = now instanceof Date ? now.getTime() : +now;
  const pub = taipeiYmd(ms);
  const today = taipeiYmd(nowMs);
  if (dayKey(pub) === dayKey(today)) return '今日';
  // 台灣無日光節約，往前 24 小時即為「昨日」的日曆日。
  const yest = taipeiYmd(nowMs - 24 * 3600e3);
  if (dayKey(pub) === dayKey(yest)) return '昨日';
  return `${pub.m}/${pub.d}`;
}

function parsePublishedAt(v, { optional = true } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (optional) return null;
    throw S.bad('請填發布時間');
  }
  if (typeof v !== 'string') throw S.bad('發布時間格式錯誤');
  const s = v.trim();
  let d;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
    d = new Date(s + ':00+08:00');
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s) && !/[zZ]$/.test(s) && !/[+-]\d{2}:\d{2}$/.test(s)) {
    const norm = s.replace(' ', 'T');
    const withSec = /:\d{2}:\d{2}$/.test(norm) ? norm : norm + ':00';
    d = new Date(withSec + '+08:00');
  } else {
    d = new Date(s);
  }
  if (isNaN(d.getTime())) throw S.bad('發布時間格式錯誤');
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function toDatetimeLocalTaipei(s) {
  if (!s) return '';
  const ms = parseDbTime(s);
  if (!Number.isFinite(ms)) return '';
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(ms));
  return fmt.replace(' ', 'T');
}

function input(b) {
  const body = b || {};
  const status = body.status != null ? S.V.oneOf(body.status, STATUSES, '狀態') : 'draft';
  return {
    title: S.V.str(body.title, { min: 1, max: 160, name: '標題' }),
    summary: S.V.str(body.summary || '', { max: 500, name: '摘要' }),
    body: S.V.str(body.body || '', { max: 20000, name: '內文' }),
    source_name: S.V.str(body.source_name != null ? body.source_name : body.sourceName, { min: 1, max: 80, name: '來源名稱' }),
    source_url: S.V.url(body.source_url != null ? body.source_url : body.sourceUrl, { optional: false }),
    category: S.V.oneOf(body.category, CATEGORIES, '類別'),
    published_at: parsePublishedAt(body.published_at != null ? body.published_at : body.publishedAt, { optional: status !== 'published' }),
    status,
    featured: body.featured ? 1 : 0
  };
}

function publicItem(row, { paid, now } = {}) {
  const locked = !paid;
  const item = {
    id: row.id,
    title: row.title,
    category: row.category,
    source_name: row.source_name,
    featured: !!row.featured,
    published_at: row.published_at,
    date_label: formatPublishedLabel(row.published_at, now),
    locked
  };
  if (locked) {
    item.summary = '';
    item.body = '';
    item.source_url = '';
  } else {
    item.summary = row.summary || '';
    item.body = row.body || '';
    item.source_url = row.source_url;
  }
  return item;
}

function parseLimit(q, def = DEFAULT_LIMIT) {
  if (q == null || q === '') return def;
  const n = Number(q);
  if (!Number.isInteger(n) || n <= 0) throw S.bad('筆數不正確');
  return Math.min(n, MAX_LIMIT);
}

function importEnabled() {
  return process.env.DAILY_REPORT_IMPORT_ENABLED === '1';
}

module.exports = {
  CATEGORIES, STATUSES, DEFAULT_LIMIT, MAX_LIMIT, ICONS,
  parseDbTime, formatPublishedLabel, parsePublishedAt, toDatetimeLocalTaipei,
  input, publicItem, parseLimit, importEnabled
};
