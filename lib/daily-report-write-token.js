'use strict';
/* 日報專用寫入金鑰（DAILY_REPORT_WRITE_TOKEN）
   - 只用於 POST /api/admin/daily-reports（新增日報），Header：Authorization: Bearer <token>
   - 以 SHA-256 雜湊後用 crypto.timingSafeEqual 比對（雜湊長度固定，不洩漏長度）
   - 環境變數未設或為空字串時，一律視為不符（401）
   - 不建立、不修改、不刪除任何 session，也不寫 Set-Cookie */
const crypto = require('crypto');

const TARGET_PATH = '/api/admin/daily-reports';

function sha256(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest(); }

/** 取出 Bearer token。沒有 Authorization 或不是 Bearer 格式 → 回傳 null（走原本管理員登入路徑）。
 *  「Bearer」後面沒有值 → 回傳空字串（視為帶了 Bearer，但不符 → 401）。 */
function bearerFrom(req) {
  const h = req.headers && req.headers.authorization;
  if (typeof h !== 'string') return null;
  const m = /^\s*Bearer(?:\s+(.*?))?\s*$/i.exec(h);
  if (!m) return null;
  return m[1] == null ? '' : m[1];
}

function requestPath(req) {
  const raw = String(req.originalUrl || req.url || '').split('?')[0];
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
}

/** 是否為「POST /api/admin/daily-reports 且帶 Authorization: Bearer …」。用 originalUrl，不受 router 掛載路徑影響。 */
function isBearerDailyCreate(req) {
  return req.method === 'POST' && requestPath(req) === TARGET_PATH && bearerFrom(req) !== null;
}

function configuredToken() {
  const v = process.env.DAILY_REPORT_WRITE_TOKEN;
  return typeof v === 'string' ? v : '';
}

function tokenMatches(presented) {
  const expected = configuredToken();
  if (expected === '') return false; // 未設或空字串 → 一律不符
  if (typeof presented !== 'string' || presented === '') return false;
  return crypto.timingSafeEqual(sha256(presented), sha256(expected));
}

module.exports = { bearerFrom, isBearerDailyCreate, tokenMatches, TARGET_PATH };
