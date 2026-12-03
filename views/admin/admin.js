/* 房管家後台 v2：所有資料透過 /api/admin 讀寫；不使用 inline 事件，輸出一律跳脫 */
(function () {
  'use strict';
  let CSRF = null;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TIER = { free: '免費', gold: '金牌', diamond: '鑽石' };
  const OST = { pending: '待付款', paid: '已付款', failed: '付款失敗', cancelled: '已取消', refunded: '已退款' };
  const BST = { pending: '待確認', confirmed: '已確認', done: '已完成', cancelled: '已取消' };
  const tierTag = t => `<span class="tg ${t === 'gold' ? 'tg-gold' : t === 'diamond' ? 'tg-dia' : ''}">${esc(TIER[t] || t)}</span>`;
  const tw = s => s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '—';
  const twDate = s => s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }) : '';

  async function api(method, url, body) {
    const opt = { method, headers: {}, credentials: 'same-origin' };
    if (method !== 'GET') { opt.headers['Content-Type'] = 'application/json'; opt.headers['X-CSRF-Token'] = CSRF; opt.body = JSON.stringify(body || {}); }
    const r = await fetch('/api/admin' + url, opt);
    if (r.status === 401) { location.href = '/admin/login'; throw new Error('請重新登入'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
    return d;
  }
  function modal(html) { $('md').innerHTML = html; $('mo').classList.add('show'); }
  function closeModal() { $('mo').classList.remove('show'); $('md').innerHTML = ''; }
  $('mo').addEventListener('click', e => { if (e.target.id === 'mo' || e.target.dataset.act === 'close') closeModal(); });
  function flash(msg) { alert(msg); }

  const SECTIONS = {
    async dashboard() {
      const s = await api('GET', '/stats');
      return `<div class="sg">
        ${[['會員總數', s.members], ['有效付費會員', s.paid], ['金牌', s.gold], ['鑽石', s.diamond], ['本月營收（NT$）', s.revenueThisMonth.toLocaleString()], ['待付款訂單', s.pendingOrders], ['待確認預約', s.pendingBookings], ['今日 AI 諮詢次數', s.aiToday]]
          .map(([l, n]) => `<div class="st"><div class="nm">${esc(n)}</div><div class="lb">${esc(l)}</div></div>`).join('')}</div>
        <div class="cd"><b>系統狀態</b><br>AI：${s.aiMode === 'gemini' ? '已連線 Gemini（伺服器端）' : '測試模式（未設定 GEMINI_API_KEY）'}<br>金流：${s.paymentProvider === 'manual' ? '人工收款（匯款資訊' + (s.manualPayConfigured ? '已設定' : '尚未設定，會員會看到「請聯絡客服」') + '）' : esc(s.paymentProvider) + (s.paymentProvider === 'mock' ? '（⚠️ 模擬付款已啟用，任何會員可免費升級；正式環境必須關閉）' : '')}</div>`;
    },
    async members() {
      return `<div class="cd"><div class="bar"><input id="mq" placeholder="搜尋姓名／Email／手機"><select id="mt"><option value="">全部等級</option><option value="free">免費</option><option value="gold">金牌</option><option value="diamond">鑽石</option></select>
        <select id="ms"><option value="">全部狀態</option><option value="active">啟用</option><option value="disabled">停用</option></select><button class="btn btn-p" data-act="msearch">搜尋</button></div>
        <div class="note">Email 與手機為完整資料，僅管理員可見；進入或搜尋本頁會留下操作紀錄。<br>「備註」僅管理員看得到，可用來記錄付款方式、到帳日期、開通內容，或標記特殊方案／促銷進來的會員（例如「包租公硬功夫學員」）。此欄為自由文字。</div><div id="mlist">載入中…</div></div>`;
    },
    async orders() {
      const d = await api('GET', '/orders');
      return `<div class="cd"><div class="note">人工收款模式：訂單只能由管理員確認款項後按「人工對帳」並填寫備註（轉帳末五碼、日期；會留紀錄）改為已付款。</div>
        <table><thead><tr><th>訂單號</th><th>會員</th><th>方案</th><th>金額</th><th>金流</th><th>建立</th><th>付款</th><th>狀態</th><th>操作</th></tr></thead><tbody>
        ${d.orders.map(o => `<tr><td>${esc(o.order_no)}</td><td>${esc(o.member_name)}</td><td>${tierTag(o.plan)} ${o.cycle === 'monthly' ? '月繳' : '年繳'}</td><td>${esc(o.amount.toLocaleString())}</td><td>${esc(o.provider)}</td><td>${tw(o.created_at)}</td><td>${tw(o.paid_at)}</td>
          <td><span class="tg ${o.status === 'paid' ? 'tg-ok' : o.status === 'pending' ? '' : 'tg-bad'}">${esc(OST[o.status] || o.status)}</span></td>
          <td>${['pending', 'failed'].includes(o.status) ? `<button class="btn btn-o btn-s" data-act="opaid" data-id="${o.id}">人工對帳</button> <button class="btn btn-d btn-s" data-act="ocancel" data-id="${o.id}">取消</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9">尚無訂單</td></tr>'}
        </tbody></table></div>`;
    },
    async revenue() {
      const d = await api('GET', '/revenue');
      return `<div class="sg"><div class="st"><div class="nm">${esc(d.total.toLocaleString())}</div><div class="lb">累計已付款金額（${esc(d.currency)}）</div></div><div class="st"><div class="nm">${esc(d.count)}</div><div class="lb">已付款訂單數</div></div></div>
        <div class="cd"><div class="note">${esc(d.note)}</div><table><thead><tr><th>月份（台北）</th><th>方案</th><th>週期</th><th>筆數</th><th>金額</th></tr></thead><tbody>
        ${d.byMonth.map(r => `<tr><td>${esc(r.month)}</td><td>${tierTag(r.plan)}</td><td>${r.cycle === 'monthly' ? '月繳' : '年繳'}</td><td>${esc(r.n)}</td><td>${esc(r.total.toLocaleString())}</td></tr>`).join('') || '<tr><td colspan="5">尚無已付款訂單</td></tr>'}
        </tbody></table><div class="row"><button class="btn btn-o" data-act="revcsv">匯出 CSV</button></div></div>`;
    },
    async bookings() {
      const d = await api('GET', '/bookings');
      window.__bk = d.bookings;
      return `<div class="cd"><table><thead><tr><th>編號</th><th>會員</th><th>方式</th><th>類別</th><th>日期時段</th><th>問題簡述</th><th>狀態</th><th>備註</th><th></th></tr></thead><tbody>
        ${d.bookings.map((b, i) => `<tr><td>${esc(b.booking_no)}</td><td>${esc(b.member_name)}</td><td>${esc(b.type)}</td><td>${esc(b.category)}</td><td>${esc(b.date)}<br>${esc(b.slot)}</td><td style="max-width:280px;white-space:pre-wrap">${esc(b.summary)}</td><td>${esc(BST[b.status])}</td><td>${esc(b.admin_note)}</td>
          <td><button class="btn btn-o btn-s" data-act="bedit" data-i="${i}">處理</button></td></tr>`).join('') || '<tr><td colspan="9">尚無預約</td></tr>'}
        </tbody></table></div>`;
    },
    async reports() {
      const d = await api('GET', '/daily-reports'); window.__rp = d.reports;
      const ST = { draft: '草稿', published: '已發布' };
      const CAT = { '新聞': '新聞', '政策變動': '政策變動', '熱門討論': '熱門討論' };
      return `<div class="cd"><div class="row" style="margin:0 0 12px"><button class="btn btn-p" data-act="rpnew">＋ 新增日報</button></div>
        <div class="note">前台只顯示「已發布」的日報。請先確認來源網址為完整 http(s) 原文連結，並自行把握內容正確性與引用規範後再按發布。刪除後無法復原。</div>
        <table><thead><tr><th>類別</th><th>標題</th><th>來源</th><th>發布時間（台北）</th><th>狀態</th><th>熱門</th><th></th></tr></thead><tbody>
        ${d.reports.map((a, i) => `<tr><td>${esc(CAT[a.category] || a.category)}</td><td>${esc(a.title)}</td><td>${esc(a.source_name)}</td><td>${a.published_at ? esc(tw(a.published_at)) : '—'}</td>
          <td><span class="tg ${a.status === 'published' ? 'tg-ok' : ''}">${esc(ST[a.status] || a.status)}</span></td><td>${a.featured ? '是' : '—'}</td>
          <td><button class="btn btn-o btn-s" data-act="rpedit" data-i="${i}">編輯</button>
            ${a.status === 'published' ? `<button class="btn btn-o btn-s" data-act="rpunpub" data-id="${a.id}">下架</button>` : `<button class="btn btn-p btn-s" data-act="rppub" data-id="${a.id}">發布</button>`}
            <button class="btn btn-d btn-s" data-act="rpdel" data-id="${a.id}">刪除</button></td></tr>`).join('') || '<tr><td colspan="7">尚無日報，請按「新增日報」開始寫第一則。</td></tr>'}
        </tbody></table></div>`;
    },
    async courses() {
      const d = await api('GET', '/courses'); window.__co = d.courses; window.__coCats = d.categories; window.__coDef = d.defaults;
      return `<div class="cd"><div class="row" style="margin:0 0 12px"><button class="btn btn-p" data-act="conew">＋ 新增課程</button></div>
        <div class="note">這裡管理 App「包租公致富學院」的課程。課程一律由您填寫真實內容；系統不預載任何示範課程或示範講師。<b>只有「已上架」的課程會顯示在前台</b>；草稿不會外流。講師欄留空，前台就不顯示講師。<br>
        刪除：只有草稿可以刪除；已上架的課程請先「下架」（改回草稿，可再上架），要刪再刪。</div>
        <table><thead><tr><th>排序</th><th>分類</th><th>課程名稱</th><th>講師</th><th>時數</th><th>定價</th><th>折數（金／鑽）</th><th>報名</th><th>狀態</th><th></th></tr></thead><tbody>
        ${d.courses.map((c, i) => `<tr><td style="white-space:nowrap"><button class="btn btn-o btn-s" data-act="comove" data-dir="up" data-id="${c.id}" ${i === 0 ? 'disabled' : ''}>↑</button> <button class="btn btn-o btn-s" data-act="comove" data-dir="down" data-id="${c.id}" ${i === d.courses.length - 1 ? 'disabled' : ''}>↓</button></td>
          <td>${esc(c.category)}</td><td>${esc(c.title)}</td><td>${c.instructor ? esc(c.instructor) : '<span class="muted">（不顯示）</span>'}</td><td>${c.hours == null ? '—' : esc(c.hours)}</td><td>${c.price == null ? '洽詢' : 'NT$' + esc(c.price.toLocaleString())}</td>
          <td>${esc(c.discount_gold)}%／${esc(c.discount_diamond)}%</td><td>${c.enroll_mode === 'manual' ? '人工匯款' : 'LINE'}</td>
          <td>${c.status === 'published' ? '<span class="tg tg-ok">已上架</span>' : '<span class="tg">草稿</span>'}</td>
          <td style="white-space:nowrap"><button class="btn btn-o btn-s" data-act="coedit" data-i="${i}">編輯</button> ${c.status === 'published'
            ? `<button class="btn btn-o btn-s" data-act="counpub" data-id="${c.id}">下架</button>`
            : `<button class="btn btn-p btn-s" data-act="copub" data-id="${c.id}">上架</button> <button class="btn btn-d btn-s" data-act="codel" data-id="${c.id}">刪除</button>`}</td></tr>`).join('') || '<tr><td colspan="10">尚無課程。請按「新增課程」填入真實課程資料。</td></tr>'}
        </tbody></table></div>`;
    },
    async kb() {
      const d = await api('GET', '/kb'); window.__kb = d.articles;
      return `<div class="cd"><div class="row" style="margin:0 0 12px"><button class="btn btn-p" data-act="kbnew">＋ 新增條目</button></div>
        <div class="note">法律內容上架前請先經法務（阿法／合作律師）校正。</div>
        <table><thead><tr><th>分類</th><th>標題</th><th>等級</th><th>上架</th><th>更新</th><th></th></tr></thead><tbody>
        ${d.articles.map((a, i) => `<tr><td>${esc(a.category)}</td><td>${esc(a.title)}</td><td>${tierTag(a.min_tier)}</td><td>${a.published ? '✅' : '—'}</td><td>${tw(a.updated_at)}</td>
          <td><button class="btn btn-o btn-s" data-act="kbedit" data-i="${i}">編輯</button> <button class="btn btn-d btn-s" data-act="kbdel" data-id="${a.id}">刪除</button></td></tr>`).join('')}
        </tbody></table></div>`;
    },
    async templates() {
      const d = await api('GET', '/templates'); window.__tp = d.templates;
      return `<div class="cd"><div class="row" style="margin:0 0 12px"><button class="btn btn-p" data-act="tpnew">＋ 新增範本</button></div>
        <div class="note">此處管理「後台新增範本」。原版 APP 內建的 16 種範本仍寫在前端程式中（app.js），日後可逐步搬進此處統一管理。範本內容用 {{欄位代號}} 代入。</div>
        <table><thead><tr><th>分類</th><th>名稱</th><th>欄位數</th><th>等級</th><th>上架</th><th></th></tr></thead><tbody>
        ${d.templates.map((t, i) => `<tr><td>${esc(t.category)}</td><td>${esc(t.name)}</td><td>${JSON.parse(t.fields).length}</td><td>${tierTag(t.min_tier)}</td><td>${t.published ? '✅' : '—'}</td>
          <td><button class="btn btn-o btn-s" data-act="tpedit" data-i="${i}">編輯</button> <button class="btn btn-d btn-s" data-act="tpdel" data-id="${t.id}">刪除</button></td></tr>`).join('')}
        </tbody></table></div>`;
    },
    async audit() {
      const d = await api('GET', '/audit');
      return `<div class="cd"><table><thead><tr><th>時間（台北）</th><th>操作者</th><th>動作</th><th>對象</th><th>說明</th></tr></thead><tbody>
        ${d.logs.map(l => `<tr><td>${tw(l.created_at)}</td><td>${esc(l.actor || '系統')}</td><td>${esc(l.action)}</td><td>${esc(l.target)}</td><td>${esc(l.detail)}</td></tr>`).join('')}</tbody></table></div>`;
    },
    async settings() {
      const c = await api('GET', '/config');
      const p = c.prices.plans;
      const m = v => v == null ? '<span class="tg tg-bad">未定</span>' : 'NT$' + esc(v);
      return `<div class="cd"><h3>方案價格（唯讀）</h3><div class="note">價格只在伺服器的 config/prices.json 設定一處，修改後重啟生效。未定價的方案前台無法下單。</div>
        <table><thead><tr><th>方案</th><th>月繳</th><th>年繳</th></tr></thead><tbody>${Object.entries(p).map(([k, v]) => `<tr><td>${esc(v.name)}</td><td>${m(v.monthly)}</td><td>${m(v.yearly)}</td></tr>`).join('')}</tbody></table>
        <h3 style="margin-top:16px">AI 使用額度</h3><table><thead><tr><th>等級</th><th>每日</th><th>每分鐘</th><th>可預約</th></tr></thead><tbody>${Object.entries(c.plans.tiers).map(([k, t]) => `<tr><td>${esc(t.label)}</td><td>${esc(t.aiPerDay)}</td><td>${esc(t.aiPerMinute)}</td><td>${t.booking ? '是' : '否'}</td></tr>`).join('')}</tbody></table></div>
        <div class="cd"><h3>修改管理員密碼</h3><label>目前密碼</label><input type="password" id="pw0" autocomplete="current-password"><label>新密碼（至少 12 碼，含英文與數字）</label><input type="password" id="pw1" autocomplete="new-password">
        <div class="row"><button class="btn btn-p" data-act="pwchg">更新密碼</button></div></div>`;
    }
  };
  const TITLES = { dashboard: '儀表板', members: '會員管理', orders: '訂單與付款', revenue: '營收報表', bookings: '鑽石預約管理', reports: '每日報管理', courses: '課程管理', kb: '法律知識庫', templates: '範本管理', audit: '操作紀錄', settings: '設定與密碼' };
  let cur = 'dashboard';
  async function show(sec) {
    cur = sec; $('title').textContent = TITLES[sec];
    document.querySelectorAll('.ni[data-sec]').forEach(n => n.classList.toggle('act', n.dataset.sec === sec));
    try { $('view').innerHTML = await SECTIONS[sec](); if (sec === 'members') loadMembers(); }
    catch (e) { $('view').innerHTML = `<div class="cd err">${esc(e.message)}</div>`; }
  }
  async function loadMembers() {
    const q = new URLSearchParams({ q: $('mq').value, tier: $('mt').value, status: $('ms').value });
    const d = await api('GET', '/members?' + q); window.__mem = d.members;
    $('mlist').innerHTML = `<table><thead><tr><th>姓名</th><th>Email／手機</th><th>身份</th><th>等級</th><th>到期</th><th>狀態</th><th>備註</th><th>註冊</th><th></th></tr></thead><tbody>
      ${d.members.map((m, i) => `<tr><td>${esc(m.name)}</td><td id="pii-${m.id}">${esc(m.email)}<br>${esc(m.phone)}</td><td>${esc(m.identity)}</td><td>${tierTag(m.effectiveTier)}${m.tier !== m.effectiveTier ? '<br><small>（' + esc(TIER[m.tier]) + '已過期）</small>' : ''}</td>
        <td>${m.tier_expires_at ? esc(twDate(m.tier_expires_at)) : '—'}</td><td>${m.status === 'active' ? '<span class="tg tg-ok">啟用</span>' : '<span class="tg tg-bad">停用</span>'}${m.must_change_password ? '<br><span class="tg tg-gold">待改密碼</span>' : ''}</td>
        ${noteCell(m, i)}
        <td>${esc(twDate(m.created_at))}</td>
        <td><button class="btn btn-o btn-s" data-act="medit" data-i="${i}">調整</button> <button class="btn btn-o btn-s" data-act="mreset" data-i="${i}">重設密碼</button></td></tr>`).join('') || '<tr><td colspan="9">尚無會員</td></tr>'}</tbody></table>`;
  }
  function noteCell(m, i) {
    const t = String(m.admin_note || '');
    if (!t) return `<td class="note-cell note-empty"><button class="btn btn-o btn-s" data-act="mnote" data-i="${i}">＋備註</button></td>`;
    const one = t.replace(/\s+/g, ' ');
    const short = one.length > 40 ? one.slice(0, 40) + '…' : one;
    return `<td class="note-cell"><button type="button" class="note-text" data-act="mnote" data-i="${i}" title="${esc(t)}">${esc(short)}</button></td>`;
  }
  const tierSel = (id, v) => `<select id="${id}">${['free', 'gold', 'diamond'].map(t => `<option value="${t}" ${t === v ? 'selected' : ''}>${TIER[t]}</option>`).join('')}</select>`;
  function coForm(a) {
    const def = window.__coDef || { gold: 80, diamond: 60 };
    a = a || { category: '法規', title: '', instructor: '', hours: '', price: '', summary: '', outline: [], discount_gold: def.gold, discount_diamond: def.diamond, enroll_mode: 'line', status: 'draft' };
    const cats = (window.__coCats || ['法規']).map(c => `<option value="${esc(c)}" ${c === a.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
    modal(`<h3>${a.id ? '編輯' : '新增'}課程</h3>
      <label>分類</label><select id="f-cat">${cats}</select>
      <label>課程名稱（必填）</label><input id="f-title" maxlength="100" value="${esc(a.title)}">
      <label>講師（選填；留空則前台不顯示講師。請填真實資料）</label><input id="f-inst" maxlength="40" value="${esc(a.instructor || '')}">
      <div style="display:flex;gap:10px"><div style="flex:1"><label>時數（小時，選填）</label><input id="f-hours" inputmode="decimal" maxlength="6" value="${esc(a.hours == null ? '' : a.hours)}"></div>
      <div style="flex:1"><label>定價（NT$，整數；留空＝價格請洽客服）</label><input id="f-price" inputmode="numeric" maxlength="8" value="${esc(a.price == null ? '' : a.price)}"></div></div>
      <div style="display:flex;gap:10px"><div style="flex:1"><label>金牌付費比例 %（80＝8 折，10–100）</label><input id="f-dg" inputmode="numeric" maxlength="3" value="${esc(a.discount_gold)}"></div>
      <div style="flex:1"><label>鑽石付費比例 %（60＝6 折，10–100）</label><input id="f-dd" inputmode="numeric" maxlength="3" value="${esc(a.discount_diamond)}"></div></div>
      <label>簡介（選填，最多 1000 字）</label><textarea id="f-sum" maxlength="1000" style="min-height:90px">${esc(a.summary || '')}</textarea>
      <label>課程大綱（一行一項，最多 20 項、每項 120 字）</label><textarea id="f-outline" style="min-height:110px">${esc((a.outline || []).join('\n'))}</textarea>
      <label>報名方式</label><select id="f-enroll"><option value="line" ${a.enroll_mode === 'line' ? 'selected' : ''}>導向 LINE 官方帳號（@720makfu）</option><option value="manual" ${a.enroll_mode === 'manual' ? 'selected' : ''}>人工匯款說明（需會員登入；匯款資訊來自伺服器環境變數）</option></select>
      <div class="row">
        <button class="btn btn-o" data-act="cosave" data-id="${a.id || ''}" data-status="draft">儲存草稿</button>
        <button class="btn btn-p" data-act="cosave" data-id="${a.id || ''}" data-status="published">儲存並上架</button>
        <button class="btn btn-o" data-act="close">取消</button>
      </div><div class="err" id="f-err"></div>`);
  }
  function kbForm(a) {
    a = a || { category: '法規', title: '', body: '', source_url: '', min_tier: 'free', published: 1 };
    modal(`<h3>${a.id ? '編輯' : '新增'}知識庫條目</h3><label>分類</label><input id="f-cat" maxlength="30" value="${esc(a.category)}"><label>標題</label><input id="f-title" maxlength="120" value="${esc(a.title)}">
      <label>內容</label><textarea id="f-body" maxlength="20000">${esc(a.body)}</textarea><label>官方來源連結</label><input id="f-url" maxlength="500" value="${esc(a.source_url || '')}">
      <label>可閱讀等級</label>${tierSel('f-tier', a.min_tier)}<label><input type="checkbox" id="f-pub" style="width:auto" ${a.published ? 'checked' : ''}> 上架</label>
      <div class="row"><button class="btn btn-p" data-act="kbsave" data-id="${a.id || ''}">儲存</button><button class="btn btn-o" data-act="close">取消</button></div><div class="err" id="f-err"></div>`);
  }
  function tpForm(t) {
    t = t || { category: '通知書', name: '', description: '', fields: '[{"k":"tenant","l":"承租人姓名"}]', body: '', min_tier: 'gold', published: 0 };
    modal(`<h3>${t.id ? '編輯' : '新增'}範本</h3><label>分類</label><input id="f-cat" maxlength="30" value="${esc(t.category)}"><label>名稱</label><input id="f-name" maxlength="80" value="${esc(t.name)}">
      <label>說明</label><input id="f-desc" maxlength="300" value="${esc(t.description)}"><label>欄位（JSON 陣列：k=代號、l=顯示名稱）</label><textarea id="f-fields" style="min-height:70px">${esc(t.fields)}</textarea>
      <label>範本內容（用 {{代號}} 代入欄位）</label><textarea id="f-body" maxlength="20000">${esc(t.body)}</textarea>
      <label>可使用等級</label>${tierSel('f-tier', t.min_tier)}<label><input type="checkbox" id="f-pub" style="width:auto" ${t.published ? 'checked' : ''}> 上架</label>
      <div class="row"><button class="btn btn-p" data-act="tpsave" data-id="${t.id || ''}">儲存</button><button class="btn btn-o" data-act="close">取消</button></div><div class="err" id="f-err"></div>`);
  }
  function rpLocal(s) {
    if (!s) return '';
    const d = new Date(String(s).replace(' ', 'T') + 'Z');
    if (isNaN(d.getTime())) return '';
    const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    return fmt.replace(' ', 'T');
  }
  function rpForm(a) {
    a = a || { title: '', summary: '', body: '', source_name: '', source_url: '', category: '新聞', published_at: '', featured: 0, status: 'draft' };
    const cats = ['新聞', '政策變動', '熱門討論'].map(c => `<option value="${c}" ${c === a.category ? 'selected' : ''}>${c}</option>`).join('');
    modal(`<h3>${a.id ? '編輯' : '新增'}每日報</h3>
      <label>標題</label><input id="f-title" maxlength="160" value="${esc(a.title)}">
      <label>類別</label><select id="f-cat">${cats}</select>
      <label>來源名稱</label><input id="f-src" maxlength="80" value="${esc(a.source_name || '')}">
      <label>原文完整網址（必填，須 http 或 https）</label><input id="f-url" maxlength="500" value="${esc(a.source_url || '')}" placeholder="https://">
      <label>摘要（選填）</label><textarea id="f-sum" maxlength="500" style="min-height:70px">${esc(a.summary || '')}</textarea>
      <label>內文</label><textarea id="f-body" maxlength="20000">${esc(a.body || '')}</textarea>
      <label>發布時間（台北，可留空；按發布時若未填會用當下時間）</label><input type="datetime-local" id="f-pubat" value="${esc(rpLocal(a.published_at))}">
      <label><input type="checkbox" id="f-feat" style="width:auto" ${a.featured ? 'checked' : ''}> 標為熱門</label>
      <div class="row">
        <button class="btn btn-o" data-act="rpsave" data-id="${a.id || ''}" data-status="draft">儲存草稿</button>
        <button class="btn btn-p" data-act="rpsave" data-id="${a.id || ''}" data-status="published">儲存並發布</button>
        <button class="btn btn-o" data-act="close">取消</button>
      </div><div class="err" id="f-err"></div>`);
  }
  async function guarded(fn) { try { await fn(); } catch (e) { const el = $('f-err'); if (el && $('mo').classList.contains('show')) el.textContent = e.message; else flash(e.message); } }

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act],[data-sec],#logout'); if (!b) return;
    if (b.id === 'logout') return guarded(async () => { await fetch('/api/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': CSRF, 'Content-Type': 'application/json' }, body: '{}' }); location.href = '/admin/login'; });
    if (b.dataset.sec) return show(b.dataset.sec);
    const a = b.dataset.act, id = b.dataset.id, i = b.dataset.i;
    const A = {
      msearch: () => loadMembers(),
      medit: () => { const m = window.__mem[i]; modal(`<h3>調整會員：${esc(m.name)}</h3><label>等級</label>${tierSel('f-tier', m.tier)}<label>到期日（台北）</label><input type="date" id="f-exp" value="${esc(twDate(m.tier_expires_at))}">
          <label>狀態</label><select id="f-st"><option value="active" ${m.status === 'active' ? 'selected' : ''}>啟用</option><option value="disabled" ${m.status === 'disabled' ? 'selected' : ''}>停用</option></select>
          <label>備註（僅管理員可見，最多 500 字）</label><textarea id="f-mnote" maxlength="500" placeholder="例如：包租公硬功夫學員；匯款末五碼、到帳日期、開通內容">${esc(m.admin_note || '')}</textarea>
          <label>調整原因（會記錄）</label><input id="f-reason" maxlength="200"><div class="row"><button class="btn btn-p" data-act="msave" data-id="${m.id}">儲存</button><button class="btn btn-o" data-act="close">取消</button></div><div class="err" id="f-err"></div>`); },
      mnote: () => { const m = window.__mem[i]; modal(`<h3>會員備註：${esc(m.name)}</h3>
          <div class="note">僅管理員看得到。可寫付款方式、到帳日期、開通內容，或標記特殊方案（例如「包租公硬功夫學員」）。自由文字，最多 500 字。</div>
          <label>備註 <span id="f-nlen">${esc(String((m.admin_note || '').length))}/500</span></label>
          <textarea id="f-mnote" maxlength="500" placeholder="例如：包租公硬功夫學員；匯款末五碼、到帳日期、開通內容">${esc(m.admin_note || '')}</textarea>
          <div class="row"><button class="btn btn-p" data-act="mnotesave" data-id="${m.id}">儲存</button><button class="btn btn-o" data-act="close">取消</button></div><div class="err" id="f-err"></div>`);
        const ta = $('f-mnote'), len = $('f-nlen');
        if (ta && len) ta.addEventListener('input', () => { len.textContent = ta.value.length + '/500'; }); },
      mnotesave: async () => { await api('PATCH', `/members/${id}`, { admin_note: $('f-mnote').value }); closeModal(); loadMembers(); },
      mreset: () => { const m = window.__mem[i]; modal(`<h3>重設會員密碼</h3>
          <div class="note">您即將重設下列會員的登入密碼：<br><b>${esc(m.name)}</b><br>Email：${esc(m.email)}<br>手機：${esc(m.phone)}<br><br>重設後：該會員目前所有登入會立即登出；他下次登入必須先設定新密碼。此操作會留下操作紀錄（誰、何時、哪位會員，不含密碼）。請先確認對方身分。</div>
          <label>重設方式</label>
          <select id="f-rmode"><option value="temp">產生隨機臨時密碼（建議）</option><option value="custom">我自己設定一組密碼</option></select>
          <div id="f-rcustom" style="display:none"><label>新密碼（8 碼以上，含英文與數字）</label><input type="password" id="f-rpw" autocomplete="new-password" maxlength="128"></div>
          <div class="row"><button class="btn btn-p" id="f-rgo" data-act="mresetgo" data-id="${m.id}">確認重設</button><button class="btn btn-o" data-act="close">取消</button></div><div class="err" id="f-err"></div>`);
        $('f-rmode').addEventListener('change', () => { $('f-rcustom').style.display = $('f-rmode').value === 'custom' ? 'block' : 'none'; }); },
      mresetgo: async () => {
        const mode = $('f-rmode').value; const body = { mode }; if (mode === 'custom') body.newPassword = $('f-rpw').value;
        $('f-rgo').disabled = true;
        let r; try { r = await api('POST', `/members/${id}/reset-password`, body); } catch (e) { $('f-rgo').disabled = false; throw e; }
        // 一次性顯示：密碼只放在這個視窗的畫面上，關閉時整個視窗內容清空；不存入變數、不寫入網址或儲存空間。
        modal(`<h3>密碼已重設</h3>` + (r.tempPassword
          ? `<div class="note" style="background:#FFFBEB;color:#92400E">臨時密碼<b>只顯示這一次</b>，請透過客服管道轉告會員，勿截圖外流。會員登入後系統會要求他立刻改成自己的密碼。</div>
             <div style="font-size:22px;letter-spacing:1px;font-family:ui-monospace,Menlo,Consolas,monospace;background:var(--vp);padding:14px;border-radius:8px;text-align:center;user-select:all" id="f-tmp">${esc(r.tempPassword)}</div>
             <div class="row"><button class="btn btn-o" data-act="mcopy">複製</button><button class="btn btn-p" data-act="close">我已記下，關閉</button></div>`
          : `<div class="note">已設定為您輸入的密碼（不會再次顯示）。該會員下次登入須先設定新密碼，請透過客服管道告知他。</div><div class="row"><button class="btn btn-p" data-act="close">關閉</button></div>`));
        loadMembers(); },
      mcopy: async () => { const el = $('f-tmp'); if (!el) return; try { await navigator.clipboard.writeText(el.textContent); flash('已複製'); } catch (_) { flash('無法自動複製，請手動選取'); } },
      msave: async () => { await api('PATCH', `/members/${id}`, { tier: $('f-tier').value, tier_expires_at: $('f-exp').value || null, status: $('f-st').value, reason: $('f-reason').value, admin_note: $('f-mnote').value }); closeModal(); loadMembers(); },
      opaid: async () => { const note = prompt('人工對帳備註（例如：轉帳末五碼、日期）：'); if (!note) return; await api('POST', `/orders/${id}/mark-paid`, { note }); show('orders'); },
      ocancel: async () => { if (!confirm('確定取消此訂單？')) return; await api('POST', `/orders/${id}/cancel`); show('orders'); },
      revcsv: async () => { const d = await api('GET', '/revenue'); const csv = '\ufeff月份,方案,週期,筆數,金額\n' + d.byMonth.map(r => [r.month, TIER[r.plan], r.cycle === 'monthly' ? '月繳' : '年繳', r.n, r.total].join(',')).join('\n');
        const u = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const l = document.createElement('a'); l.href = u; l.download = 'revenue.csv'; l.click(); URL.revokeObjectURL(u); },
      bedit: () => { const k = window.__bk[i]; modal(`<h3>處理預約 ${esc(k.booking_no)}</h3><div class="note">${esc(k.date)} ${esc(k.slot)}｜${esc(k.type)}｜${esc(k.category)}<br>${esc(k.summary)}</div>
          <label>狀態</label><select id="f-st">${Object.entries(BST).map(([v, l]) => `<option value="${v}" ${v === k.status ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <label>內部備註（律師、會議方式等）</label><textarea id="f-note" maxlength="1000">${esc(k.admin_note)}</textarea><div class="row"><button class="btn btn-p" data-act="bsave" data-id="${k.id}">儲存</button><button class="btn btn-o" data-act="close">取消</button></div><div class="err" id="f-err"></div>`); },
      bsave: async () => { await api('PATCH', `/bookings/${id}`, { status: $('f-st').value, admin_note: $('f-note').value }); closeModal(); show('bookings'); },
      kbnew: () => kbForm(), kbedit: () => kbForm(window.__kb[i]),
      kbsave: async () => { const body = { category: $('f-cat').value, title: $('f-title').value, body: $('f-body').value, source_url: $('f-url').value, min_tier: $('f-tier').value, published: $('f-pub').checked };
        await api(id ? 'PUT' : 'POST', id ? `/kb/${id}` : '/kb', body); closeModal(); show('kb'); },
      kbdel: async () => { if (!confirm('確定刪除？')) return; await api('DELETE', `/kb/${id}`); show('kb'); },
      tpnew: () => tpForm(), tpedit: () => tpForm(window.__tp[i]),
      tpsave: async () => { const body = { category: $('f-cat').value, name: $('f-name').value, description: $('f-desc').value, fields: $('f-fields').value, body: $('f-body').value, min_tier: $('f-tier').value, published: $('f-pub').checked };
        await api(id ? 'PUT' : 'POST', id ? `/templates/${id}` : '/templates', body); closeModal(); show('templates'); },
      tpdel: async () => { if (!confirm('確定刪除？')) return; await api('DELETE', `/templates/${id}`); show('templates'); },
      conew: () => coForm(), coedit: () => coForm(window.__co[i]),
      cosave: async () => {
        const body = { category: $('f-cat').value, title: $('f-title').value, instructor: $('f-inst').value, hours: $('f-hours').value.trim(), price: $('f-price').value.trim(),
          discount_gold: $('f-dg').value.trim(), discount_diamond: $('f-dd').value.trim(), summary: $('f-sum').value,
          outline: $('f-outline').value.split('\n').map(x => x.trim()).filter(Boolean), enroll_mode: $('f-enroll').value, status: b.dataset.status || 'draft' };
        await api(id ? 'PUT' : 'POST', id ? `/courses/${id}` : '/courses', body); closeModal(); show('courses');
      },
      copub: async () => { await api('POST', `/courses/${id}/publish`); show('courses'); },
      counpub: async () => { if (!confirm('確定下架這門課程？前台將不再顯示（資料保留，可再上架）。')) return; await api('POST', `/courses/${id}/unpublish`); show('courses'); },
      comove: async () => { await api('POST', `/courses/${id}/move`, { direction: b.dataset.dir }); show('courses'); },
      codel: async () => { if (!confirm('確定刪除這門草稿課程？刪除後無法復原。（想保留資料請不要刪除）')) return; await api('DELETE', `/courses/${id}`); show('courses'); },
      rpnew: () => rpForm(), rpedit: () => rpForm(window.__rp[i]),
      rpsave: async () => {
        const body = { title: $('f-title').value, category: $('f-cat').value, source_name: $('f-src').value, source_url: $('f-url').value, summary: $('f-sum').value, body: $('f-body').value, published_at: $('f-pubat').value || null, featured: $('f-feat').checked, status: b.dataset.status || 'draft' };
        await api(id ? 'PUT' : 'POST', id ? `/daily-reports/${id}` : '/daily-reports', body); closeModal(); show('reports');
      },
      rppub: async () => { if (!confirm('確定發布這則日報？發布後前台會立即顯示。')) return; await api('POST', `/daily-reports/${id}/publish`); show('reports'); },
      rpunpub: async () => { if (!confirm('確定下架這則日報？前台將不再顯示。')) return; await api('POST', `/daily-reports/${id}/unpublish`); show('reports'); },
      rpdel: async () => { if (!confirm('確定刪除這則日報？刪除後無法復原。')) return; await api('DELETE', `/daily-reports/${id}`); show('reports'); },
      pwchg: async () => { await api('POST', '/password', { current: $('pw0').value, next: $('pw1').value }); $('pw0').value = $('pw1').value = ''; flash('密碼已更新'); }
    };
    if (A[a]) guarded(A[a]);
  });

  (async function init() {
    const s = await (await fetch('/api/session')).json();
    CSRF = s.csrfToken;
    const me = await api('GET', '/me'); $('who').textContent = me.name + '（' + me.email + '）';
    show('dashboard');
  })();
})();
