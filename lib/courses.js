'use strict';
/* 「包租公致富學院」課程：後台管理＋前台讀取。
 * 資料表預設為空（不種任何示範課程／示範講師），真實內容由後台填寫。 */
const S = require('./security');

const CATEGORIES = ['法規', '契約', '稅務', '糾紛', '經營', '其他'];
const STATUSES = ['draft', 'published'];
const ENROLL_MODES = ['line', 'manual'];
// 既有公開的客服資訊（App「我的／客服」與隱私權政策已公開），不新增任何聯絡方式。
const LINE_ID = '@720makfu';
const LINE_URL = 'https://lin.ee/TMsTOY1';
const DEFAULT_DISCOUNT = { gold: 80, diamond: 60 }; // 付費比例（%）：80 = 8 折、60 = 6 折
const LIMITS = { title: 100, instructor: 40, summary: 1000, outlineItems: 20, outlineItem: 120, maxPrice: 1000000, maxHours: 200 };

function optNumber(v, name, { min, max, int = false, decimals } = {}) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN);
  if (!Number.isFinite(n)) throw S.bad(`${name}格式錯誤`);
  if (int && !Number.isInteger(n)) throw S.bad(`${name}必須是整數`);
  if (decimals !== undefined && Math.abs(n * 10 ** decimals - Math.round(n * 10 ** decimals)) > 1e-9) throw S.bad(`${name}最多 ${decimals} 位小數`);
  if (n < min || n > max) throw S.bad(`${name}需介於 ${min} 到 ${max}`);
  return n;
}
function pct(v, name, def) {
  if (v === undefined || v === null || v === '') return def;
  const n = optNumber(v, name, { min: 10, max: 100, int: true });
  return n;
}

/** 驗證後台輸入。回傳可直接寫入 courses 的欄位（不含 id、sort_order）。 */
function input(b) {
  const body = b || {};
  if (body.outline !== undefined && !Array.isArray(body.outline)) throw S.bad('大綱格式錯誤（需為陣列）');
  const outlineRaw = body.outline || [];
  if (outlineRaw.length > LIMITS.outlineItems) throw S.bad(`大綱最多 ${LIMITS.outlineItems} 項`);
  const outline = outlineRaw.map(x => S.V.str(x, { max: LIMITS.outlineItem, name: '大綱項目' })).filter(x => x.length);
  return {
    category: S.V.oneOf(body.category, CATEGORIES, '分類'),
    title: S.V.str(body.title, { min: 1, max: LIMITS.title, name: '課程名稱' }),
    instructor: S.V.str(body.instructor == null ? '' : body.instructor, { max: LIMITS.instructor, name: '講師' }),
    hours: optNumber(body.hours, '時數', { min: 0.5, max: LIMITS.maxHours, decimals: 1 }),
    price: optNumber(body.price, '價格', { min: 0, max: LIMITS.maxPrice, int: true }),
    summary: S.V.str(body.summary == null ? '' : body.summary, { max: LIMITS.summary, name: '簡介' }),
    outline: JSON.stringify(outline),
    discount_gold: pct(body.discount_gold, '金牌折數', DEFAULT_DISCOUNT.gold),
    discount_diamond: pct(body.discount_diamond, '鑽石折數', DEFAULT_DISCOUNT.diamond),
    enroll_mode: S.V.oneOf(body.enroll_mode == null ? 'line' : body.enroll_mode, ENROLL_MODES, '報名方式'),
    status: body.status == null ? 'draft' : S.V.oneOf(body.status, STATUSES, '狀態')
  };
}

/** 折扣價：沿用原版前台算法（付費比例 × 定價，四捨五入到 10 元）。tier: free|gold|diamond */
function priceFor(row, tier) {
  if (row.price == null) return null;
  const p = tier === 'gold' ? row.discount_gold : tier === 'diamond' ? row.discount_diamond : 100;
  const now = p >= 100 ? row.price : Math.round(row.price * p / 100 / 10) * 10;
  return { list: row.price, now, savePct: p >= 100 ? 0 : 100 - p };
}

function parseOutline(s) {
  try { const a = JSON.parse(s); return Array.isArray(a) ? a.filter(x => typeof x === 'string') : []; } catch { return []; }
}

/** 前台公開欄位：不含 status、sort_order、時間戳記等內部欄位。 */
function publicItem(row, tier) {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    instructor: row.instructor || '',
    hours: row.hours,
    summary: row.summary || '',
    outline: parseOutline(row.outline),
    price: priceFor(row, tier),
    discounts: { gold: row.discount_gold, diamond: row.discount_diamond },
    enrollMode: row.enroll_mode
  };
}

/** 後台列表／編輯用：完整欄位（outline 轉陣列）。 */
function adminItem(row) { return { ...row, outline: parseOutline(row.outline) }; }

module.exports = { CATEGORIES, STATUSES, ENROLL_MODES, LINE_ID, LINE_URL, DEFAULT_DISCOUNT, LIMITS, input, priceFor, publicItem, adminItem, parseOutline };
