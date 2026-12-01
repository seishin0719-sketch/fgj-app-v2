/* 單元測試：node --test scripts/retention.test.js
   資料保存期間清理（audit_log 與預約 1 年）。全程使用暫存資料庫，不碰任何真實資料。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('../node_modules/better-sqlite3');
const { open } = require('../lib/db');
const retention = require('../lib/retention');

const NOW = Date.parse('2026-12-02T00:00:00Z');
const ts = d => new Date(NOW - d * 86400000).toISOString().slice(0, 19).replace('T', ' ');

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-ret-'));
  const db = open(path.join(dir, 't.sqlite'));
  db.prepare("INSERT INTO users (role,name,email,phone,password_hash) VALUES ('member','保留測試','ret@example.com','0900999888','x')").run();
  return { dir, db, uid: db.prepare('SELECT id FROM users').get().id };
}
function addAudit(db, action, daysAgo, hold) {
  db.prepare('INSERT INTO audit_log (actor_id,action,target,detail,ip,created_at,retention_hold) VALUES (NULL,?,?,?,?,?,?)').run(action, 't', '{}', '1.2.3.4', ts(daysAgo), hold || 0);
}
let n = 0;
function addBooking(db, uid, status, updatedDaysAgo, hold) {
  n++;
  db.prepare('INSERT INTO bookings (booking_no,user_id,type,category,date,slot,summary,status,created_at,updated_at,retention_hold) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('R' + n, uid, '線上視訊諮詢', '其他', '2025-01-01', '10:00-10:30', '測試', status, ts(updatedDaysAgo + 1), ts(updatedDaysAgo), hold || 0);
}
const count = (db, t, w) => db.prepare('SELECT COUNT(*) c FROM ' + t + (w ? ' WHERE ' + w : '')).get().c;

test('只刪超過 365 天者：364、365 天內保留，366 天刪除', () => {
  const { dir, db } = fresh();
  try {
    addAudit(db, 'member.update', 364); addAudit(db, 'member.update', 365); addAudit(db, 'member.update', 366); addAudit(db, 'member.update', 900);
    const r = retention.cleanup(db, { now: NOW });
    assert.equal(r.auditLog, 2);
    assert.equal(count(db, 'audit_log', "action='member.update'"), 2);
    assert.equal(db.prepare("SELECT MIN(created_at) m FROM audit_log WHERE action='member.update'").get().m, ts(365));
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('預約：只刪「已完成／已取消」且超過 1 年者；未完成與 1 年內都不動', () => {
  const { dir, db, uid } = fresh();
  try {
    addBooking(db, uid, 'done', 400);
    addBooking(db, uid, 'cancelled', 400);
    addBooking(db, uid, 'done', 100);
    addBooking(db, uid, 'cancelled', 364);
    addBooking(db, uid, 'pending', 800);
    addBooking(db, uid, 'confirmed', 800);
    const r = retention.cleanup(db, { now: NOW });
    assert.equal(r.bookings, 2);
    assert.equal(count(db, 'bookings'), 4);
    assert.equal(count(db, 'bookings', "status IN ('pending','confirmed')"), 2);
    assert.equal(count(db, 'users'), 1, '不刪會員');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('有糾紛（retention_hold=1）者不清；勾選同意操作列預設不清', () => {
  const { dir, db, uid } = fresh();
  try {
    addAudit(db, 'member.update', 500, 1);
    addAudit(db, 'disclaimer_ack', 500);
    addAudit(db, 'member.update', 500);
    addBooking(db, uid, 'done', 500, 1);
    addBooking(db, uid, 'done', 500, 0);
    const r = retention.cleanup(db, { now: NOW });
    assert.equal(r.auditLog, 1);
    assert.equal(r.bookings, 1);
    assert.equal(count(db, 'audit_log', "action='disclaimer_ack'"), 1);
    assert.equal(count(db, 'audit_log', "action='member.update' AND retention_hold=1"), 1);
    assert.equal(count(db, 'bookings', 'retention_hold=1'), 1);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('試跑（dryRun）只回報筆數、不刪、不寫紀錄；正式跑寫一筆不含個資的 retention.cleanup', () => {
  const { dir, db, uid } = fresh();
  try {
    addAudit(db, 'member.update', 500); addBooking(db, uid, 'done', 500);
    const before = count(db, 'audit_log');
    const d = retention.cleanup(db, { now: NOW, dryRun: true });
    assert.deepEqual([d.auditLog, d.bookings, d.dryRun], [1, 1, true]);
    assert.equal(count(db, 'audit_log'), before);
    assert.equal(count(db, 'bookings'), 1);
    retention.cleanup(db, { now: NOW });
    const log = db.prepare("SELECT * FROM audit_log WHERE action='retention.cleanup'").all();
    assert.equal(log.length, 1);
    assert.equal(log[0].ip, null);
    assert.doesNotMatch(log[0].detail, /example\.com|0900|保留測試/);
    // 第二次：冪等，只多一筆清理紀錄，且清理紀錄本身不會被當成待刪
    const again = retention.cleanup(db, { now: NOW });
    assert.deepEqual([again.auditLog, again.bookings], [0, 0]);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('不接受少於 365 天的設定；舊資料庫啟動時補 retention_hold 欄位且不丟資料', () => {
  const { dir, db } = fresh();
  try { assert.throws(() => retention.cleanup(db, { days: 30 }), /365/); }
  finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }

  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-ret-old-'));
  const file = path.join(d2, 'old.sqlite');
  const old = new Database(file);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL DEFAULT 'member', name TEXT NOT NULL, email TEXT UNIQUE, phone TEXT UNIQUE, identity TEXT, password_hash TEXT NOT NULL, tier TEXT NOT NULL DEFAULT 'free', tier_expires_at TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER, action TEXT NOT NULL, target TEXT, detail TEXT, ip TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO audit_log (action) VALUES ('legacy');`);
  old.close();
  const db2 = open(file);
  try {
    assert.ok(db2.pragma('table_info(audit_log)').some(c => c.name === 'retention_hold'));
    assert.ok(db2.pragma('table_info(bookings)').some(c => c.name === 'retention_hold'));
    assert.equal(db2.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='legacy'").get().c, 1);
  } finally { db2.close(); fs.rmSync(d2, { recursive: true, force: true }); }
});

test('排程：RETENTION_CLEANUP=off 時不排程；預設排程的計時器不阻止程序結束', () => {
  const { dir, db } = fresh();
  const prev = process.env.RETENTION_CLEANUP;
  try {
    process.env.RETENTION_CLEANUP = 'off';
    assert.equal(retention.schedule(db), null);
    delete process.env.RETENTION_CLEANUP;
    const h = retention.schedule(db);
    assert.ok(h && h.first.hasRef && !h.first.hasRef() && !h.iv.hasRef());
    clearTimeout(h.first); clearInterval(h.iv);
  } finally {
    if (prev === undefined) delete process.env.RETENTION_CLEANUP; else process.env.RETENTION_CLEANUP = prev;
    db.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
