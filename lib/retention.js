'use strict';
/* 資料保存期間自動清理（隱私權政策 v0.6 第二點第 4、5 項；育誠 2026-12-02 U15、U16 決定）
   - audit_log（後台操作紀錄）：滾動保存 1 年。
   - bookings（預約）：狀態為「已完成（done）」或「已取消（cancelled）」後保存 1 年，之後刪除。
     起算點＝該筆預約最後一次狀態更新時間（updated_at；後台改狀態時會更新）。
   - 有糾紛或調查者保留到處理完畢：資料表有 retention_hold 欄位，設為 1 的列一律不清；目前沒有後台按鈕，需以資料庫指令設定（待決定是否做介面）。
   - 只刪「超過 1 年」者；未完成（pending／confirmed）的預約不動。
   - audit_log 中 action = 'disclaimer_ack'（勾選同意紀錄的操作列，含 IP）預設不清：隱私權政策第二點第 7 項要求同意紀錄於訂閱結束或帳號刪除後保存 1 年，與「操作紀錄滾動 1 年」起算點不同，先保守保留，待育誠／律師確認。
   - 每次清理都寫一筆 audit_log（action = 'retention.cleanup'，只記筆數與截止時間，不含個資）。 */
const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_KEEP_ACTIONS = ['disclaimer_ack'];

function sqlTime(ms) { return new Date(ms).toISOString().slice(0, 19).replace('T', ' '); }

function cleanup(db, opts) {
  const o = Object.assign({ now: Date.now(), days: 365, dryRun: false, keepAuditActions: DEFAULT_KEEP_ACTIONS }, opts || {});
  if (!Number.isFinite(o.days) || o.days < 365) throw new Error('保存天數不得少於 365 天');
  const cutoff = sqlTime(o.now - o.days * DAY_MS);
  const keep = o.keepAuditActions;
  const ph = keep.length ? keep.map(() => '?').join(',') : null;
  const auditWhere = 'created_at < ? AND retention_hold = 0 AND action != \'retention.cleanup\'' + (ph ? ' AND action NOT IN (' + ph + ')' : '');
  const auditArgs = [cutoff].concat(keep);
  const bookWhere = "status IN ('done','cancelled') AND updated_at < ? AND retention_hold = 0";
  const result = { cutoff, dryRun: !!o.dryRun };
  const run = db.transaction(() => {
    result.auditLog = db.prepare('SELECT COUNT(*) c FROM audit_log WHERE ' + auditWhere).get(...auditArgs).c;
    result.bookings = db.prepare('SELECT COUNT(*) c FROM bookings WHERE ' + bookWhere).get(cutoff).c;
    if (o.dryRun) return;
    db.prepare('DELETE FROM audit_log WHERE ' + auditWhere).run(...auditArgs);
    db.prepare('DELETE FROM bookings WHERE ' + bookWhere).run(cutoff);
    db.prepare("INSERT INTO audit_log (actor_id,action,target,detail,ip) VALUES (NULL,'retention.cleanup','system',?,NULL)")
      .run(JSON.stringify({ cutoff, auditLog: result.auditLog, bookings: result.bookings }));
  });
  run();
  return result;
}

/* 排程：啟動後 5 分鐘先跑一次，之後每 24 小時一次。RETENTION_CLEANUP=off 可關閉。只印筆數，不印內容。 */
function schedule(db, log) {
  if (process.env.RETENTION_CLEANUP === 'off') return null;
  const say = log || console.log;
  const tick = () => {
    try {
      const r = cleanup(db);
      if (r.auditLog || r.bookings) say(`資料保存清理：刪除操作紀錄 ${r.auditLog} 筆、預約 ${r.bookings} 筆（截止 ${r.cutoff} UTC）`);
    } catch (e) { console.error('資料保存清理失敗：', e && e.message ? e.message : 'unknown'); }
  };
  const first = setTimeout(tick, 5 * 60 * 1000); first.unref();
  const iv = setInterval(tick, DAY_MS); iv.unref();
  return { first, iv };
}

module.exports = { cleanup, schedule, DEFAULT_KEEP_ACTIONS };
