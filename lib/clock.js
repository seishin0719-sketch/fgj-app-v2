'use strict';
/* 可注入的時鐘：正式環境一律用系統時間；測試可呼叫 setNow，或在非 production 設定 FGJ_NOW_MS（毫秒）。
   不要為了測試去改主機系統時間。 */
let frozen = null;

function now() {
  if (frozen != null) return frozen;
  if (process.env.NODE_ENV !== 'production' && process.env.FGJ_NOW_MS) {
    const n = Number(process.env.FGJ_NOW_MS);
    if (Number.isFinite(n)) return n;
  }
  return Date.now();
}

function setNow(ms) {
  frozen = (ms == null || ms === '') ? null : Number(ms);
  if (frozen != null && !Number.isFinite(frozen)) frozen = null;
}

function reset() { frozen = null; }

module.exports = { now, setNow, reset };
