/* 本機瀏覽器測試：node scripts/chat-ui.test.js
   使用系統 Chrome + puppeteer-core（可經 PUPPETEER_CORE 或 NODE_PATH 找到）。
   全程 mock，不呼叫真實 Gemini。 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('node:assert');

function loadPuppeteer() {
  const candidates = [
    process.env.PUPPETEER_CORE,
    path.join('/tmp/fgj-chat-test/node_modules/puppeteer-core'),
    'puppeteer-core'
  ].filter(Boolean);
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  throw new Error('找不到 puppeteer-core，請先安裝或設定 PUPPETEER_CORE');
}

const puppeteer = loadPuppeteer();
const ROOT = path.join(__dirname, '..');
const PORT = 3131 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fgj-chat-ui-'));
const DB = path.join(tmp, 'test.sqlite');
const OUT = path.join(tmp, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const ADMIN_EMAIL = 'admin@test.local';
const ADMIN_PW = 'TestAdmin12345';
const USER = { name: '測試會員', phone: '0900000222', email: 'chatui@example.com', password: 'ChatTest12345' };

const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: String(PORT),
  DB_FILE: DB,
  PRICES_FILE: './config/prices.test.json',
  ADMIN_EMAIL,
  ADMIN_PASSWORD: ADMIN_PW,
  PAYMENT_PROVIDER: 'mock',
  AI_FORCE_MOCK: '1'
};
delete env.GEMINI_API_KEY;
delete env.LINE_CHANNEL_ACCESS_TOKEN;
delete env.LINE_CHANNEL_SECRET;

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name); }
}
async function scrollTo(page, id) {
  await page.evaluate((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    const sc = document.getElementById('sc-consult');
    if (sc) {
      const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
      sc.scrollTop = Math.max(0, top - 70);
    }
  }, id);
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', d => { log += d; });
  srv.stderr.on('data', d => { log += d; });
  const kill = () => { try { srv.kill('SIGTERM'); } catch {} };
  try {
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {}
      await new Promise(r => setTimeout(r, 100));
      if (i === 79) throw new Error('server not up\n' + log);
    }

    const s0 = await fetch(BASE + '/api/session');
    const csrf = (await s0.json()).csrfToken;
    const cookie = (s0.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
    const reg = await fetch(BASE + '/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: cookie },
      body: JSON.stringify({ name: USER.name, phone: USER.phone, email: USER.email, identity: '房東', password: USER.password, password2: USER.password, agree: true })
    });
    assert.equal(reg.status, 200, 'register should succeed');
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const db = new Database(DB);
    db.prepare("UPDATE users SET tier='gold', tier_expires_at=datetime('now','+30 days') WHERE email=?").run(USER.email);
    db.close();

    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome-stable',
      headless: 'new',
      args: ['--no-sandbox', '--disable-gpu', '--window-size=430,900']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 430, height: 900, deviceScaleFactor: 2 });

    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle0' });
    const html = await page.content();
    const js = await page.evaluate(async () => {
      const files = ['/js/app.js', '/js/bridge.js', '/js/chat-format.js'];
      let all = '';
      for (const f of files) all += await (await fetch(f)).text();
      return all;
    });
    ok(!/AIza[0-9A-Za-z_-]{20,}|AQ\.[A-Za-z0-9_-]{20,}|generativelanguage/.test(html + js), '前端 JS/HTML 不含金鑰或直連 Gemini');

    await page.type('#lg-acc', USER.email);
    await page.type('#lg-pwd', USER.password);
    await page.click('button[onclick="doLogin()"]');
    await page.waitForFunction(() => document.getElementById('sc-home')?.classList.contains('active'), { timeout: 8000 });
    await page.click('.nav-item[data-s="sc-consult"]');
    await page.waitForFunction(() => document.getElementById('chatWrap')?.style.display === 'block', { timeout: 8000 });
    await page.waitForFunction(() => document.getElementById('chatAck')?.style.display === 'block', { timeout: 8000 });

    const notice = await page.evaluate(() => ({
      disc: (document.getElementById('consultDisclaimer') || {}).textContent || '',
      em: (document.getElementById('consultEmergency') || {}).textContent || '',
      ack: document.getElementById('chatAck')?.style.display,
      inputDisabled: document.getElementById('chatIn')?.disabled
    }));
    ok(/一般法律資訊/.test(notice.disc) && /不是律師意見/.test(notice.disc), '諮詢頁常駐免責小字');
    ok(/人身安全危險/.test(notice.em) && /110/.test(notice.em) && /119/.test(notice.em), '諮詢頁常駐緊急小字');
    ok(notice.ack === 'block' && notice.inputDisabled, '首次進入須勾選，輸入框不可用');

    // 未勾選不能送出
    await page.evaluate(() => { const el = document.getElementById('chatIn'); el.disabled = false; el.value = '未勾選就送出'; });
    await page.evaluate(() => { const el = document.getElementById('chatSend'); el.disabled = false; window.sendMsg(); });
    await new Promise(r => setTimeout(r, 400));
    const blocked = await page.evaluate(() => document.querySelectorAll('#chatBox .msg.me').length);
    ok(blocked === 0, '未勾選時不能送出問題');
    await page.evaluate(() => { if (typeof syncChatAck === 'function') return; const el = document.getElementById('chatIn'); if (el) el.disabled = true; const b = document.getElementById('chatSend'); if (b) b.disabled = true; });

    // 只按確認、未勾選仍不行
    await page.evaluate(() => {
      const btn = document.getElementById('chatAckBtn');
      btn.scrollIntoView({ block: 'center' });
      btn.click();
    });
    await new Promise(r => setTimeout(r, 300));
    const still = await page.evaluate(() => document.getElementById('chatAck')?.style.display === 'block' && !document.getElementById('chatAckCheck')?.checked);
    ok(still, '未勾選就按確認仍不能開始');

    await page.evaluate(() => {
      const box = document.getElementById('chatAckCheck');
      const btn = document.getElementById('chatAckBtn');
      box.scrollIntoView({ block: 'center' });
      box.checked = true;
      btn.scrollIntoView({ block: 'center' });
      btn.click();
    });
    await page.waitForFunction(() => document.getElementById('chatAck')?.style.display === 'none' && document.getElementById('chatIn') && !document.getElementById('chatIn').disabled, { timeout: 8000 });

    const before = await page.evaluate(() => {
      const box = document.getElementById('chatBox');
      return {
        welcome: box.querySelectorAll('[data-welcome]').length,
        me: box.querySelectorAll('.msg.me').length,
        times: [...box.querySelectorAll('.tm')].map(t => t.textContent),
        has0931: /09:31|09:30/.test(box.innerText)
      };
    });
    ok(before.welcome === 1 && before.me === 0, '初始只有一則歡迎訊息、沒有使用者訊息');
    ok(!before.has0931 && before.times.length === 0, '歡迎訊息不再出現寫死的 09:30／09:31 時間戳');

    await page.evaluate(() => { if (typeof go === 'function') go('sc-consult'); });
    await page.waitForFunction(() => document.getElementById('sc-consult')?.classList.contains('active') && document.getElementById('chatIn') && !document.getElementById('chatIn').disabled, { timeout: 8000 });

    const q = '租約到期前房客想提前退租，要怎麼處理？';
    await page.evaluate((q) => { const el = document.getElementById('chatIn'); el.value = q; window.sendMsg(); window.sendMsg(); }, q);
    await page.waitForFunction(() => !document.getElementById('typingMsg') && document.querySelectorAll('#chatBox .msg.me').length >= 1, { timeout: 10000 });
    await new Promise(r => setTimeout(r, 400));

    await page.evaluate(() => { if (typeof go === 'function') go('sc-consult'); });
    let state = await page.evaluate(() => {
      const box = document.getElementById('chatBox');
      const mes = [...box.querySelectorAll('.msg.me')];
      const ais = [...box.querySelectorAll('.msg:not(.me):not(#typingMsg)')];
      const lastAi = ais[ais.length - 1];
      const bub = lastAi.querySelector('.bub');
      const brs = bub.querySelectorAll('br').length;
      return {
        me: mes.length,
        ai: ais.length,
        meText: mes.map(m => m.querySelector('.bub')?.innerText),
        aiText: lastAi.innerText,
        brs,
        times: [...box.querySelectorAll('.tm')].map(t => t.textContent),
        has0931: /09:31|09:30/.test(box.innerText),
        box: { client: box.clientHeight, scroll: box.scrollHeight, overflow: getComputedStyle(box).overflowY },
        bub: { client: bub.clientHeight, scroll: bub.scrollHeight, overflow: getComputedStyle(bub).overflow, whiteSpace: getComputedStyle(bub).whiteSpace },
        peekingWelcomeTs: (() => {
          const ts = [...box.querySelectorAll('.tm')];
          const br = box.getBoundingClientRect();
          return ts.some(t => {
            const r = t.getBoundingClientRect();
            return r.bottom > br.top && r.top < br.top + 20 && /09:3[01]/.test(t.textContent);
          });
        })()
      };
    });
    ok(state.me === 1 && state.meText[0] === q, '使用者訊息只出現一次（含連點送出）');
    ok(state.ai === 2, 'AI 回覆一則（加上一則歡迎），沒有重複');
    ok(state.brs >= 3 && /1\.\s*先釐清/.test(state.aiText) && state.aiText.includes('\n'), '模擬回覆保留步驟換行');
    ok(!state.has0931 && !state.peekingWelcomeTs, '對話中看不到孤立的 09:31');
    ok(state.bub.overflow === 'visible' && state.bub.client === state.bub.scroll && state.bub.whiteSpace.includes('pre'), '回答氣泡可完整顯示（不截斷內容）');
    ok(state.box.overflow === 'auto' && state.box.client >= 180, '聊天框可捲動或自動長高');
    await page.screenshot({ path: path.join(OUT, 'after-first.png') });

    // Enter 送出第二則，並用格式測試題驗證拆行
    await page.evaluate(() => { if (typeof go === 'function') go('sc-consult'); });
    await page.evaluate(() => { const el = document.getElementById('chatIn'); el.value = '格式測試：檢查分行'; window.sendMsg(); });
    await page.waitForFunction(() => !document.getElementById('typingMsg') && document.querySelectorAll('#chatBox .msg.me').length >= 2, { timeout: 10000 });
    await new Promise(r => setTimeout(r, 400));
    const second = await page.evaluate(() => {
      const box = document.getElementById('chatBox');
      const mes = [...box.querySelectorAll('.msg.me')];
      const lastAi = [...box.querySelectorAll('.msg:not(.me)')].pop();
      const html = lastAi.querySelector('.bub').innerHTML;
      const text = lastAi.querySelector('.bub').innerText;
      return {
        me: mes.length,
        lines: text.split('\n').map(s => s.trim()).filter(Boolean),
        html,
        input: document.getElementById('chatIn').value
      };
    });
    ok(second.me === 2, 'Enter 送出後使用者訊息仍各只一則（共兩則不同問題）');
    ok(second.input === '', '送出後輸入框已清空');
    ok(second.lines.some(l => l.startsWith('1.')) && second.lines.some(l => l.startsWith('2.')) && second.lines.some(l => l.startsWith('3.')), '黏在同一段的步驟 1、2、3 已分行顯示');
    ok(!second.lines.some(l => l.includes('以上僅供參考')), '模擬回覆不再附結尾免責');
    ok(second.lines.every(l => !/LINE OA|請加入 LINE|情況緊急/.test(l)), '模擬回覆不含緊急協助句');

    // 關鍵字觸發緊急提示；單純問法條不觸發
    await page.evaluate(() => { if (typeof go === 'function') go('sc-consult'); const el = document.getElementById('chatIn'); el.value = '現在房東要打我'; window.sendMsg(); });
    await page.waitForFunction(() => !document.getElementById('typingMsg') && document.querySelectorAll('#chatBox .emerg-banner').length >= 1, { timeout: 10000 });
    const em = await page.evaluate(() => {
      const banners = [...document.querySelectorAll('#chatBox .emerg-banner')].map(b => b.textContent.trim());
      const lastAi = [...document.querySelectorAll('#chatBox .msg:not(.me)')].pop();
      return { banners, last: lastAi?.innerText || '' };
    });
    ok(em.banners.length === 1 && em.banners[0] === '請撥打 110 或 119。', '關鍵字觸發時回覆最上方只顯示指定緊急句');

    await page.evaluate(() => { if (typeof go === 'function') go('sc-consult'); const el = document.getElementById('chatIn'); el.value = '威脅在刑法上怎麼規定？'; window.sendMsg(); });
    await page.waitForFunction(() => !document.getElementById('typingMsg') && document.querySelectorAll('#chatBox .msg.me').length >= 4, { timeout: 10000 });
    const noEm = await page.evaluate(() => document.querySelectorAll('#chatBox .emerg-banner').length);
    ok(noEm === 1, '單純問法條不新增緊急提示');
    await page.screenshot({ path: path.join(OUT, 'after-format.png') });

    // 重新整理後歷史不重複、沒有 09:31、沒有上一輪使用者訊息（前端不持久化）
    await page.reload({ waitUntil: 'networkidle0' });
    await page.evaluate(() => { if (typeof go === 'function') go('sc-consult'); });
    await page.waitForFunction(() => document.getElementById('chatWrap')?.style.display === 'block', { timeout: 8000 });
    const afterReload = await page.evaluate(() => {
      const box = document.getElementById('chatBox');
      return {
        welcome: box.querySelectorAll('[data-welcome]').length,
        me: box.querySelectorAll('.msg.me').length,
        total: box.querySelectorAll('.msg').length,
        has0931: /09:31|09:30/.test(box.innerText)
      };
    });
    const ackAfter = await page.evaluate(() => document.getElementById('chatAck')?.style.display);
    ok(ackAfter === 'none', '已確認後重新整理不必再勾選');
    ok(afterReload.welcome === 1 && afterReload.total === 1 && afterReload.me === 0, '重新整理後只剩一則歡迎，沒有重複歷史');
    ok(!afterReload.has0931, '重新整理後沒有孤立 09:31');
    await page.screenshot({ path: path.join(OUT, 'after-reload.png') });

    await browser.close();
    console.log('\n截圖目錄：' + OUT);
  } catch (e) {
    fail++;
    console.error('  ❌ 測試過程發生錯誤：', e);
    console.error(log.split('\n').slice(-30).join('\n'));
  } finally {
    kill();
  }
  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})();
