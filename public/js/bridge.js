/* 房管家 v2 前台 ↔ 伺服器 API 串接層
 * 覆寫原版的展示用函式（登入、註冊、升級、AI 諮詢、預約），改為呼叫 /api。
 * 權限一律由伺服器判斷；前端的 LEVEL 只用於畫面顯示。 */
(function () {
  'use strict';
  let CSRF = null, ME = null, CFG = null;
  let aiHistory = [];
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => (n === null || n === undefined) ? '價格未定' : '$' + Number(n).toLocaleString();

  async function api(method, url, body) {
    const opt = { method, headers: {}, credentials: 'same-origin' };
    if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.headers['X-CSRF-Token'] = CSRF || ''; opt.body = JSON.stringify(body || {}); }
    const r = await fetch(url, opt);
    let data = {}; try { data = await r.json(); } catch (_) {}
    if (!r.ok) { const e = new Error(data.error || ('HTTP ' + r.status)); e.status = r.status; throw e; }
    return data;
  }
  async function refreshSession() {
    const s = await api('GET', '/api/session');
    CSRF = s.csrfToken; ME = s.user; applyUser();
    return s;
  }

  // 依伺服器回傳的等級更新畫面（沿用原版 setLevel 的畫面邏輯，但不顯示「展示用」提示）
  const origSetLevel = window.setLevel;
  function applyLevel(l) {
    const t = window.toast; window.toast = function () {};
    try { origSetLevel(l); } finally { window.toast = t; }
    const cur = document.querySelector('.screen.active');
    if (cur && (cur.id === 'sc-prop' || cur.id === 'sc-tax') && (!ME || ME.tier !== 'diamond')) {
      go('sc-home');
    }
  }
  window.setLevel = function () { /* v2：等級只能由伺服器（付款完成）變更 */ openMember(); };

  function applyUser() {
    applyLevel(ME ? ME.tier : 'free');
    if ($('meAcc')) $('meAcc').textContent = ME ? (ME.name + ' │ ' + ME.phone) : '尚未登入';
    if ($('mePlanSub')) {
      if (!ME || ME.tier === 'free') {
        $('mePlanSub').textContent = (typeof planSubText === 'function') ? planSubText('free') : '目前：免費方案';
      } else {
        const label = (CFG && CFG.tiers[ME.tier] && CFG.tiers[ME.tier].label) || ME.tier;
        const pl = CFG && CFG.plans && CFG.plans[ME.tier];
        const bits = [];
        if (pl && pl.monthly != null) bits.push('月繳 ' + money(pl.monthly));
        if (ME.tierExpiresAt) bits.push('到期：' + toTaipeiDate(ME.tierExpiresAt));
        $('mePlanSub').textContent = '目前：' + label + (bits.length ? '（' + bits.join('，') + '）' : '');
      }
    }
    loadKb(); loadServerTemplates(); loadMyBookings(); loadDailyReports(); loadCourses();
    syncChatAck();
  }
  function legalCopy() { return (CFG && CFG.legal) || {}; }
  function applyLegalCopy() {
    const L = legalCopy();
    if (!L.standingDisclaimer) return;
    if ($('consultDisclaimer')) $('consultDisclaimer').textContent = L.standingDisclaimer;
    if ($('consultEmergency')) $('consultEmergency').textContent = L.emergencyStanding;
    if ($('chatAckPrompt')) $('chatAckPrompt').textContent = L.ackPrompt;
    if ($('chatAckBtn')) $('chatAckBtn').textContent = L.ackButton;
    const label = $('chatAckLabel');
    if (label && L.ackCheckbox) {
      const terms = '<a class="legal-link" href="' + esc(L.termsUrl) + '" target="_blank" rel="noopener" onclick="event.stopPropagation()">' + esc(L.termsLabel) + '</a>';
      const privacy = '<a class="legal-link" href="' + esc(L.privacyUrl) + '" target="_blank" rel="noopener" onclick="event.stopPropagation()">' + esc(L.privacyLabel) + '</a>';
      label.innerHTML = esc(L.ackCheckbox)
        .replace('《' + esc(L.termsLabel) + '》', '《' + terms + '》')
        .replace('《' + esc(L.privacyLabel) + '》', '《' + privacy + '》');
    }
  }
  function syncChatAck() {
    const acked = !!(ME && ME.disclaimerAcked);
    const goldUp = !!(ME && (ME.tier === 'gold' || ME.tier === 'diamond'));
    const ack = $('chatAck');
    const composer = $('chatComposer');
    if (ack) ack.style.display = (goldUp && !acked) ? 'block' : 'none';
    if (composer) composer.style.display = goldUp ? 'flex' : 'none';
    const inEl = $('chatIn'), btn = $('chatSend');
    if (inEl) inEl.disabled = !acked;
    if (btn) btn.disabled = !acked;
    if (!acked && inEl) inEl.placeholder = '請先勾選確認後再提問';
    else if (inEl) inEl.placeholder = '輸入您的問題…';
  }
  window.ackDisclaimer = async function () {
    const box = $('chatAckCheck');
    if (!box || !box.checked) { toast(legalCopy().ackRequired || '請先勾選確認'); return; }
    try {
      const r = await api('POST', '/api/ai/disclaimer-ack');
      if (r.user) ME = r.user;
      syncChatAck();
      toast('已確認，可以開始提問');
    } catch (e) { toast(e.message); }
  };
  function toTaipeiDate(s) {
    const d = new Date(String(s).replace(' ', 'T') + 'Z');
    return d.toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
  }

  // ---------- 登入 / 註冊 / 登出 ----------
  window.doLogin = async function () {
    try {
      const r = await api('POST', '/api/auth/login', { account: $('lg-acc').value, password: $('lg-pwd').value });
      $('lg-pwd').value = '';
      await refreshSession(); aiHistory = [];
      if (ME && ME.mustChangePassword) { toast('請先設定新密碼'); go('sc-force-pw'); return; }
      toast('登入成功，歡迎回來，' + r.user.name + '！'); go('sc-home');
    } catch (e) { toast(e.message); }
  };
  window.doRegister = async function () {
    try {
      await api('POST', '/api/auth/register', {
        name: $('rg-name').value, phone: $('rg-phone').value, email: $('rg-email').value,
        identity: $('rg-identity').value, password: $('rg-pwd').value, password2: $('rg-pwd2').value,
        agree: $('rg-agree').checked
      });
      $('rg-pwd').value = ''; $('rg-pwd2').value = '';
      await refreshSession(); aiHistory = [];
      toast('註冊成功，歡迎加入房管家！'); go('sc-home');
    } catch (e) { toast(e.message); }
  };
  // ---------- 被客服重設密碼：強制先改密碼 ----------
  // 伺服器在改密碼前，除改密碼／登出外的 API 一律回 403（code=MUST_CHANGE_PASSWORD）；前端同步把畫面鎖在改密碼頁。
  const origGo = window.go;
  window.go = function (id) {
    if (ME && ME.mustChangePassword && id !== 'sc-force-pw' && id !== 'sc-login') return origGo('sc-force-pw');
    return origGo(id);
  };
  window.doForceChangePassword = async function () {
    try {
      const r = await api('POST', '/api/auth/change-password', { current: $('fp-cur').value, next: $('fp-new').value, next2: $('fp-new2').value });
      ['fp-cur', 'fp-new', 'fp-new2'].forEach(i => { $(i).value = ''; });
      ME = r.user; await refreshSession(); aiHistory = [];
      toast('密碼已更新，歡迎回來！'); go('sc-home');
    } catch (e) { toast(e.message); }
  };
  window.doLogout = async function () {
    try { await api('POST', '/api/auth/logout'); } catch (_) {}
    aiHistory = []; await refreshSession();
    toast('已登出'); go('sc-login');
  };

  // ---------- 升級方案（價格來自 config/prices.json） ----------
  let selPlan = 'gold', selCycle = 'yearly';
  window.openMember = function () {
    const p = CFG ? CFG.plans : {};
    const cur = ME ? ME.tier : 'free';
    const row = (k, icon) => {
      const pl = p[k] || {};
      return `<div class="plan vip ${selPlan === k ? 'sel' : ''}" onclick="fgjSelPlan('${k}')">
        <div class="pname">${icon} ${esc(pl.name || k)}${cur === k ? '（目前方案）' : ''}</div>
        <div class="pprice"><span class="cur">${esc(money(pl.monthly))}</span><span class="per">／月繳</span></div>
        <div class="pprice"><span class="cur">${esc(money(pl.yearly))}</span><span class="per">／年繳</span></div>
        <div class="pfeat">${k === 'gold'
          ? '<span>✓</span>每日報完整內容<br><span>✓</span>線上 AI 法務諮詢（文字）<br><span>✓</span>全部範本產生器'
          : '<span>✓</span>金牌會員全部功能<br><span>✓</span>預約 Live 諮詢（線上視訊／面對面／電話）'}</div></div>`;
    };
    openModal('升級會員方案', `
      <div style="text-align:center;margin-bottom:14px"><div style="font-size:14px;font-weight:800;color:var(--violet-deep)">選擇方案與繳費週期</div></div>
      <div class="plan ${cur === 'free' ? 'sel' : ''}"><div class="pname">🥉 免費會員</div><div class="pprice"><span class="cur">$0</span></div>
        <div class="pfeat"><span>✓</span>基礎法律資料查詢<br><span>✓</span>租管問題情境瀏覽<br><span>✓</span>部分範本預覽</div></div>
      ${row('gold', '🥇')}${row('diamond', '💎')}
      <label class="fl">繳費週期</label>
      <select class="input" id="fgjCycle" onchange="fgjSelCycle(this.value)">
        <option value="monthly" ${selCycle === 'monthly' ? 'selected' : ''}>月繳</option>
        <option value="yearly" ${selCycle === 'yearly' ? 'selected' : ''}>年繳</option>
      </select>
      ${manualMode()
        ? `<button class="btn btn-gold" id="fgjCheckoutBtn" onclick="fgjCheckout()">建立訂單並查看匯款說明</button>
      <div class="hint">※ 目前採人工收款：建立訂單後，請依匯款說明付款並聯絡客服，經確認款項後才會開通。價格以本頁顯示為準。</div>`
        : `<button class="btn btn-gold" id="fgjCheckoutBtn" onclick="fgjCheckout()">確認升級並付款</button>
      <div class="hint">※ 付款完成並經金流通知確認後才會開通。價格以本頁顯示為準。</div>`}
      <div class="hint" id="refundNote">退款規則見<a href="/terms.html#art-7" target="_blank" rel="noopener" style="color:var(--violet);font-weight:700">服務條款第 7 條</a>。</div>`);
  };
  // 人工收款：CFG 尚未載入時也視為人工收款（預設模式即 manual）
  function manualMode() { return !CFG || !CFG.paymentProvider || CFG.paymentProvider === 'manual'; }
  function planLabel(k) { const pl = (CFG && CFG.plans && CFG.plans[k]) || {}; return pl.name || k; }
  // 人工請款說明頁：訂單編號、金額、匯款資訊（由伺服器設定提供；空值時提示聯絡客服）
  function showManualPay(r) {
    const o = r.order || {}, c = r.checkout || {};
    const cycleTxt = o.cycle === 'yearly' ? '年繳' : '月繳';
    const info = c.configured && c.payInfo
      ? `<div class="hint" style="white-space:pre-wrap;font-size:14px;color:var(--violet-deep);background:#f6f2ff;border-radius:10px;padding:10px 12px">${esc(c.payInfo)}</div>`
      : `<div class="hint" id="manualPayEmpty" style="font-size:14px;color:#b45309;background:#fff7e6;border-radius:10px;padding:10px 12px"><b>匯款資訊尚未設定</b>，請先透過 LINE OA 聯絡客服取得匯款方式，並提供下方訂單編號。</div>`;
    openModal('人工請款說明', `
      <div style="text-align:center;margin-bottom:10px"><div style="font-size:14px;font-weight:800;color:var(--violet-deep)">訂單已建立，尚未付款</div></div>
      <div class="hint" id="manualPayOrder" style="font-size:14px;line-height:1.9">
        訂單編號：<b style="user-select:all;font-family:monospace">${esc(o.order_no)}</b><br>
        方案：${esc(planLabel(o.plan))}（${esc(cycleTxt)}）<br>
        應付金額：<b>${esc(money(o.amount))}</b>（${esc((CFG && CFG.currency) || 'TWD')}）
      </div>
      <label class="fl">匯款資訊</label>
      ${info}
      <div class="hint">匯款後請透過 LINE OA 聯絡客服，提供訂單編號與匯款資料（例如帳號末五碼、匯款日期）。經確認款項後，才會開通付費功能；訂單建立本身不代表已開通。</div>
      <div class="hint" id="refundNote">退款規則見<a href="/terms.html#art-7" target="_blank" rel="noopener" style="color:var(--violet);font-weight:700">服務條款第 7 條</a>。</div>
      <button class="btn btn-gold" onclick="closeModal()">我知道了</button>`);
  }
  window.fgjSelPlan = function (k) { selPlan = k; openMember(); };
  window.fgjSelCycle = function (c) { selCycle = c; };
  window.fgjCheckout = async function () {
    if (!ME) { closeModal(); toast('請先登入或註冊'); go('sc-login'); return; }
    try {
      const r = await api('POST', '/api/orders', { plan: selPlan, cycle: selCycle });
      const c = r.checkout;
      if (c.type === 'manual') { showManualPay(r); return; }
      if (c.type === 'redirect') { location.href = c.url; return; }
      if (c.type === 'form') {
        const f = document.createElement('form'); f.method = 'POST'; f.action = c.action;
        Object.entries(c.fields).forEach(([k, v]) => { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; f.appendChild(i); });
        document.body.appendChild(f); f.submit();
      }
    } catch (e) { toast(e.message); }
  };

  // ---------- AI 諮詢（經伺服器代理） ----------
  let sending = false;
  window.sendMsg = async function () {
    const el = $('chatIn'); const btn = $('chatSend');
    const txt = el && el.value.trim();
    if (!txt || sending) return;
    if (!ME) { toast('請先登入會員後再使用線上諮詢。'); return; }
    if (!ME.disclaimerAcked) { toast(legalCopy().ackRequired || '請先閱讀並勾選確認後再送出問題'); return; }
    sending = true;
    if (btn) btn.disabled = true;
    const box = $('chatBox');
    box.insertAdjacentHTML('beforeend', '<div class="msg me"><div class="av">我</div><div class="body"><div class="bub">' + escapeHtml(txt) + '</div><div class="tm">' + nowTime() + '</div></div></div>');
    el.value = '';
    const users = box.querySelectorAll('.msg.me');
    scrollChatTo(users[users.length - 1]);
    aiHistory.push({ role: 'user', text: txt.slice(0, 2000) });
    addTyping();
    try {
      const r = await api('POST', '/api/ai/chat', { messages: aiHistory.slice(-12) });
      removeTyping(); addAIReply(r.reply, { emergency: !!r.emergencyAlert, emergencyText: r.emergencyText || legalCopy().emergencyAlert });
      aiHistory.push({ role: 'model', text: String(r.reply).slice(0, 2000) });
    } catch (e) {
      removeTyping(); aiHistory.pop();
      const suffix = legalCopy().aiErrorSuffix || '如有人身安全危險，請撥打 110 或 119。';
      addAIReply('⚠️ ' + e.message + (e.status >= 500 ? '\n' + suffix : ''));
    } finally {
      sending = false;
      if (btn) btn.disabled = false;
      if (el) el.focus();
    }
  };
  const chatIn = $('chatIn');
  if (chatIn) {
    chatIn.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.repeat) return;
      e.preventDefault();
      window.sendMsg();
    });
  }

  // ---------- 鑽石預約 ----------
  // 以臺北時間判斷「今天」；已存在的當天預約仍會列在「我的預約」，不刪、不隱藏。
  function fgjNow() { return (typeof window.__fgjNow === 'number') ? window.__fgjNow : Date.now(); }
  function bookingCal() { return window.fgjTaipeiCalendar; }
  function setBookingDateError(on) {
    const err = $('bkDateError');
    if (!err) return;
    if (on) { err.textContent = bookingCal().MSG_TODAY; err.style.display = ''; }
    else { err.textContent = ''; err.style.display = 'none'; }
  }
  function syncBookingDate(opts) {
    const cal = bookingCal();
    const el = $('bkDate');
    if (!el || !cal) return false;
    const min = cal.minBookableDate(fgjNow());
    el.min = min;
    const blocked = !!(el.value && el.value < min);
    if (blocked) {
      el.value = '';
      if (opts && opts.warn) {
        toast(cal.MSG_TODAY);
        setBookingDateError(true);
      }
    }
    return blocked;
  }
  window.syncBookingDate = syncBookingDate;
  window.submitBooking = async function () {
    if (!ME) { toast('請先登入'); go('sc-login'); return; }
    const cal = bookingCal();
    const date = $('bkDate') && $('bkDate').value;
    if (!date) { toast('請選擇希望日期'); return; }
    if (syncBookingDate({ warn: true })) return;
    if (cal && !cal.isBookableDate(date, fgjNow())) {
      toast(cal.MSG_TODAY);
      setBookingDateError(true);
      return;
    }
    try {
      const r = await api('POST', '/api/bookings', { type: $('bkType').value, category: $('bkCat').value, date: $('bkDate').value, slot: $('bkSlot').value, summary: $('bkSummary').value });
      $('bkSummary').value = '';
      setBookingDateError(false);
      toast('預約申請已送出（編號 ' + r.booking_no + '），將由專人聯繫確認 ✓');
      loadMyBookings();
    } catch (e) { toast(e.message); }
  };
  const BK_ST = { pending: '待確認', confirmed: '已確認', done: '已完成', cancelled: '已取消' };
  async function loadMyBookings() {
    const box = $('myBookings'); if (!box) return;
    if (!ME || ME.tier !== 'diamond') { box.innerHTML = ''; return; }
    try {
      const r = await api('GET', '/api/bookings');
      box.innerHTML = r.bookings.length ? '<div class="fl">我的預約</div>' + r.bookings.map(b =>
        `<div class="hint" style="margin:4px 0">${esc(b.date)} ${esc(b.slot)}｜${esc(b.type)}｜${esc(BK_ST[b.status] || b.status)}</div>`).join('') : '';
    } catch (_) {}
  }
  function fillSelect(id, list) { const s = $(id); if (s && list) s.innerHTML = list.map(v => `<option>${esc(v)}</option>`).join(''); }
  (function bindBookingDate() {
    const el = $('bkDate');
    if (!el || el.dataset.nextdayBound) return;
    el.dataset.nextdayBound = '1';
    el.addEventListener('input', function () { syncBookingDate({ warn: true }); });
    el.addEventListener('change', function () { syncBookingDate({ warn: true }); });
  })();


  // ---------- 每日報（前台只讀已發布） ----------
  let dailyLimit = 20;
  async function loadDailyReports(limit) {
    if (limit) dailyLimit = limit;
    try {
      const r = await api('GET', '/api/daily-reports?limit=' + dailyLimit);
      window.DAILY_REPORTS_ERROR = false;
      window.DAILY_REPORTS_HAS_MORE = !!r.hasMore;
      if (typeof window.renderDailyReports === 'function') window.renderDailyReports(r.reports || []);
    } catch (_) {
      window.DAILY_REPORTS_ERROR = true;
      window.DAILY_REPORTS_HAS_MORE = false;
      if (typeof window.renderDailyReports === 'function') window.renderDailyReports([]);
    }
  }
  const dailyMore = $('dailyReportMore');
  if (dailyMore) dailyMore.addEventListener('click', () => loadDailyReports(50));

  // ---------- 包租公致富學院課程（只讀已上架，內容由後台課程管理維護） ----------
  async function loadCourses() {
    if (typeof window.fgjSetCourses !== 'function') return;
    try {
      const r = await api('GET', '/api/courses');
      window.fgjSetCourses(r.courses || [], 'ready');
    } catch (_) { window.fgjSetCourses([], 'error'); }
  }
  // 報名導向：LINE 官方帳號，或人工匯款說明（匯款資訊只由伺服器環境變數提供，需登入）。不建立訂單、不代表已報名。
  window.fgjEnrollCourse = async function (id) {
    try {
      const r = await api('GET', '/api/courses/' + encodeURIComponent(id) + '/enroll');
      if (r.mode === 'line') {
        openModal('報名方式', `
          <div style="font-size:13px;font-weight:800;color:var(--violet-deep);margin-bottom:8px">${esc(r.title)}</div>
          <div class="hint" style="font-size:14px;line-height:1.9">請透過 LINE 官方帳號『包租公致富學院』（ID：${esc(r.lineId)}）聯繫客服報名，並告知課程名稱。<br>
            <a href="${esc(r.lineUrl)}" target="_blank" rel="noopener" style="color:var(--violet);font-weight:700">${esc(r.lineUrl)}</a></div>
          <div class="hint">此處不會線上扣款；客服確認報名與付款方式後才算報名完成。</div>
          <button class="btn btn-gold" onclick="closeModal()">我知道了</button>`);
        return;
      }
      const info = r.configured && r.payInfo
        ? `<div class="hint" style="white-space:pre-wrap;font-size:14px;color:var(--violet-deep);background:#f6f2ff;border-radius:10px;padding:10px 12px">${esc(r.payInfo)}</div>`
        : `<div class="hint" id="manualPayEmpty" style="font-size:14px;color:#b45309;background:#fff7e6;border-radius:10px;padding:10px 12px"><b>匯款資訊尚未設定</b>，請先透過 LINE OA（${esc(r.lineId)}）聯絡客服取得匯款方式，並告知課程名稱。</div>`;
      openModal('人工匯款報名說明', `
        <div class="hint" style="font-size:14px;line-height:1.9">課程：<b>${esc(r.title)}</b><br>應付金額：<b>${r.amount == null ? '請洽客服' : esc(money(r.amount))}</b>（${esc((CFG && CFG.currency) || 'TWD')}）</div>
        <label class="fl">匯款資訊</label>
        ${info}
        <div class="hint">匯款後請透過 LINE OA（${esc(r.lineId)}）聯絡客服，提供課程名稱與匯款資料（例如帳號末五碼、匯款日期）。經確認款項後才算報名完成；此畫面不是訂單，也不代表已報名。</div>
        <button class="btn btn-gold" onclick="closeModal()">我知道了</button>`);
    } catch (e) {
      if (e.status === 401) { closeModal(); toast('請先登入會員，再查看匯款說明'); go('sc-login'); return; }
      toast(e.message);
    }
  };

  // ---------- 後台維護的知識庫與範本 ----------
  async function loadKb() {
    const box = $('kbServer'); if (!box) return;
    try {
      const r = await api('GET', '/api/kb');
      if (!r.articles.length) { box.innerHTML = ''; return; }
      box.innerHTML = '<div class="sec-title" style="margin:14px 0 8px"><span class="bar"></span>📌 後台維護的法律知識</div>' + r.articles.map(a => `
        <div class="card" style="margin-bottom:9px">
          <div style="font-weight:700;color:var(--violet-deep);font-size:13px">${esc(a.title)} <span class="tag tag-violet">${esc(a.category)}</span></div>
          ${a.locked ? '<div class="hint">🔒 此內容為付費會員專屬</div>' : `<div style="font-size:12px;line-height:1.8;white-space:pre-wrap;margin-top:6px">${esc(a.body)}</div>`}
          ${a.source_url ? `<a href="${esc(a.source_url)}" target="_blank" rel="noopener noreferrer" style="font-size:11.5px;color:var(--violet)">前往官方來源查閱 ›</a>` : ''}
        </div>`).join('');
    } catch (_) {}
  }
  let SERVER_TPL = [];
  async function loadServerTemplates() {
    const box = $('tplServer'); if (!box) return;
    try {
      const r = await api('GET', '/api/templates'); SERVER_TPL = r.templates;
      box.innerHTML = SERVER_TPL.length ? '<div class="sec-title" style="margin:14px 0 8px"><span class="bar"></span>🆕 後台新增範本</div>' + SERVER_TPL.map((t, i) => `
        <div class="list-item" onclick="fgjOpenTpl(${i})"><div class="li-ico">📄</div>
          <div class="li-c"><div class="lt">${esc(t.name)}${t.locked ? ' 🔒' : ''}</div><div class="ld">${esc(t.description)}</div></div><div class="li-ar">›</div></div>`).join('') : '';
    } catch (_) {}
  }
  window.fgjOpenTpl = function (i) {
    const t = SERVER_TPL[i]; if (!t) return;
    openModal(t.name, (t.locked ? '<div class="hint">🔒 此範本為付費會員功能，升級後即可產生文件。</div>' : '') +
      '<div id="fgjTplForm">' + t.fields.map(f => `<label class="fl">${esc(f.l)}</label><input class="input" data-k="${esc(f.k)}" maxlength="200">`).join('') +
      (t.locked ? '<button class="btn btn-gold" onclick="closeModal();openMember()">查看升級方案</button>' : `<button class="btn" onclick="fgjGenTpl(${i})">✨ 產生文件</button>`) + '</div>' +
      '<div id="fgjTplOut" style="display:none"><div class="doc-preview" id="fgjDoc"></div><div class="act-row"><button class="btn btn-outline" onclick="copyDoc()">📋 複製</button><button class="btn btn-gold" onclick="printDoc()">🖨️ 列印／存PDF</button></div></div>');
  };
  window.fgjGenTpl = function (i) {
    const t = SERVER_TPL[i]; const vals = {};
    document.querySelectorAll('#fgjTplForm [data-k]').forEach(el => vals[el.dataset.k] = el.value);
    const txt = t.body.replace(/\{\{(\w+)\}\}/g, (m, k) => vals[k] || '＿＿＿＿');
    $('fgjDoc').textContent = txt; window._cur = txt;
    $('fgjTplForm').style.display = 'none'; $('fgjTplOut').style.display = 'block';
  };

  // ---------- 鑽石工具（物件管理／稅務試算）：畫面閘道＋向受保護 API 取資料 ----------
  // 權限以伺服器 session／資料庫等級為準；前台 LEVEL 或偽造的 body.tier 無法取得資料。
  const TOOL_IDS = { 'sc-prop': '物件與房客管理', 'sc-tax': '包租／代管稅務試算' };
  function showToolsLoginPrompt() {
    openModal('請先登入', `
      <div style="text-align:center;padding:14px 6px">
        <div style="font-size:34px">🔒</div>
        <div style="font-size:13px;font-weight:700;color:var(--danger);margin:8px 0 6px">請先登入</div>
        <div style="font-size:11.5px;color:var(--text-sub);line-height:1.7;margin-bottom:13px">此功能需登入後，由鑽石會員使用。</div>
        <button class="btn btn-gold" onclick="closeModal();go('sc-login')">前往登入</button>
      </div>`);
  }
  function showToolsDiamondPrompt() {
    openModal('鑽石會員專屬', `
      <div style="text-align:center;padding:14px 6px">
        <div style="font-size:34px">🔒</div>
        <div style="font-size:13px;font-weight:700;color:var(--danger);margin:8px 0 6px">此功能為鑽石會員專屬</div>
        <div style="font-size:11.5px;color:var(--text-sub);line-height:1.7;margin-bottom:13px">升級鑽石會員即可使用物件與房客管理、包租／代管稅務試算。</div>
        <button class="btn btn-gold" onclick="closeModal();openMember()">查看升級方案</button>
      </div>`);
  }
  window.fgjRequireDiamondTool = function (id) {
    if (!ME) { showToolsLoginPrompt(); return false; }
    if (ME.tier !== 'diamond') { showToolsDiamondPrompt(); return false; }
    return true;
  };
  function moneyVal(n) { return '$' + Number(n).toLocaleString(); }
  function tagHtml(t) {
    const style = t.style ? ' style="' + esc(t.style) + '"' : '';
    const cls = 'tag' + (t.cls ? ' ' + esc(t.cls) : '');
    return '<span class="' + cls + '"' + style + '>' + esc(t.text) + '</span>';
  }
  window.fgjLoadProps = async function () {
    const list = $('propList'), hint = $('propDemoHint'), count = $('propCount'), rent = $('propRent'), rem = $('propReminders');
    try {
      const r = await api('GET', '/api/tools/properties');
      if (count) count.textContent = r.stats ? String(r.stats.propertyCount) : '—';
      if (rent) rent.textContent = (r.stats && r.stats.monthlyRentLabel) || '—';
      if (hint) {
        hint.textContent = '※ ' + (r.demoNote || '本頁為示範資料。');
        hint.style.display = r.demo ? 'block' : 'none';
      }
      if (list) list.innerHTML = (r.properties || []).map(p =>
        '<div class="prop"><div class="pi">' + esc(p.icon) + '</div>' +
        '<div class="pc"><div class="pt">' + esc(p.title) + '</div><div class="pd">' + esc(p.detail) + '</div>' +
        '<div class="pmeta">' + (p.tags || []).map(tagHtml).join('') + '</div></div></div>'
      ).join('');
      if (rem) rem.innerHTML = (r.reminders || []).map(x =>
        '<div class="list-item"><div class="li-ico">' + esc(x.icon) + '</div>' +
        '<div class="li-c"><div class="lt">' + esc(x.title) + '</div><div class="ld">' + esc(x.detail) + '</div></div>' +
        '<span class="tag ' + esc(x.tagCls || '') + '">' + esc(x.tag || '') + '</span></div>'
      ).join('');
    } catch (e) {
      if (e.status === 401) { showToolsLoginPrompt(); go('sc-login'); }
      else if (e.status === 403) { showToolsDiamondPrompt(); go('sc-home'); }
      else toast(e.message || '無法載入物件資料');
    }
  };
  let taxTimer = 0;
  window.fgjCalcTax = function () {
    clearTimeout(taxTimer);
    taxTimer = setTimeout(runTaxEstimate, 200);
  };
  async function runTaxEstimate() {
    const modeEl = $('taxMode'), incEl = $('taxIncome'), costEl = $('taxCost');
    if (!modeEl || !incEl || !costEl) return;
    try {
      const r = await api('POST', '/api/tools/tax-estimate', {
        mode: modeEl.value,
        income: +incEl.value || 0,
        cost: +costEl.value || 0
      });
      $('taxResult').innerHTML = (r.rows || []).map(row =>
        '<div class="calc-row"><span class="cl">' + esc(row.label) + '</span>' +
        '<span class="cv">' + (row.text != null ? esc(row.text) : moneyVal(row.value)) + '</span></div>'
      ).join('');
      $('taxTotal').textContent = moneyVal(r.yearlyTotal);
    } catch (e) {
      if ($('taxResult')) $('taxResult').innerHTML = '';
      if ($('taxTotal')) $('taxTotal').textContent = '$0';
      if (e.status === 401) { showToolsLoginPrompt(); go('sc-login'); }
      else if (e.status === 403) { showToolsDiamondPrompt(); go('sc-home'); }
      else toast(e.message || '無法試算');
    }
  };
  window.addEventListener('hashchange', function () {
    if (typeof applyToolsDeepLink === 'function') applyToolsDeepLink();
  });

  // ---------- 初始化 ----------
  (async function init() {
    try {
      CFG = await api('GET', '/api/config');
      window.FGJ_PRICES = { currency: CFG.currency, plans: CFG.plans };
      applyLegalCopy();
      fillSelect('bkType', CFG.booking.types); fillSelect('bkCat', CFG.booking.categories); fillSelect('bkSlot', CFG.booking.slots);
      syncBookingDate({ warn: false });
      await refreshSession();
      const q = new URLSearchParams(location.search);
      const deep = q.get('screen') || q.get('s') || (location.hash || '').replace(/^#\/?/, '');
      if (q.get('paid')) { toast(ME && ME.tier !== 'free' ? '付款完成，已開通 ' + CFG.tiers[ME.tier].label : '付款結果確認中，請稍後重新整理'); history.replaceState(null, '', '/app.html'); go('sc-me'); }
      else if (deep && typeof NAVS !== 'undefined' && NAVS.includes(deep)) applyToolsDeepLink();
      else if (ME) go('sc-home');
    } catch (e) { console.error(e); toast('無法連線伺服器，請稍後再試'); }
  })();
})();
