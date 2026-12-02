'use strict';
/* 以臺北時間（Asia/Taipei）計算日曆日。前後端共用（UMD）。
   判斷「今天／明天」必須指定 timeZone，不可用瀏覽器或主機的本地時區。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.fgjTaipeiCalendar = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TZ = 'Asia/Taipei';
  const MSG_TODAY = '預約時間必須是明天之後，當天不能預約';

  function ymd(now) {
    const ms = now == null ? Date.now() : now;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date(ms));
    const g = function (t) { return parts.find(function (p) { return p.type === t; }).value; };
    return g('year') + '-' + g('month') + '-' + g('day');
  }

  function addDays(ymdStr, days) {
    const bits = String(ymdStr).split('-').map(Number);
    const dt = new Date(Date.UTC(bits[0], bits[1] - 1, bits[2] + days));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return yy + '-' + mm + '-' + dd;
  }

  function today(now) { return ymd(now); }
  function tomorrow(now) { return addDays(ymd(now), 1); }
  function minBookableDate(now) { return tomorrow(now); }
  function isBookableDate(dateYmd, now) {
    return typeof dateYmd === 'string' && dateYmd >= tomorrow(now);
  }

  return { TZ, MSG_TODAY, ymd, addDays, today, tomorrow, minBookableDate, isBookableDate };
});
