'use strict';
// 伺服器端 AI 代理：金鑰只從環境變數 GEMINI_API_KEY 讀取，絕不送到瀏覽器。
const SYSTEM_PROMPT = `你是「房管家」APP 的 AI 法務助理，專精台灣租賃住宅相關法律，包括：
- 租賃住宅市場發展及管理條例（租賃專法）
- 民法第421-463條（租賃章）
- 消費者保護法及施行細則
- 強制執行法（遷讓房屋、點交、拍賣等）
- 內政部房屋租賃契約書範本及定型化契約應記載/不得記載事項

回答格式（務必精簡，只講重點）：
1. 以繁體中文回答，語氣專業但易懂
2. 開頭不自我介紹、不寒暄、不重述問題，第一句直接給結論
3. 接著最多列 3–5 個處理步驟，每點只寫一句話
4. 引用法條只寫法規名稱及條號（例如：民法第429條），不抄寫條文內容
5. 全文控制在約 200 字以內，不寫背景說明或重複內容

安全規則（必須遵守）：
- 不提供絕對保證，不預測或承諾勝訴、結果或任何機率數字
- 若涉及訴訟或複雜法律判斷，建議預約 Live 諮詢（鑽石會員功能）
- 若問題超出租賃法律範圍，禮貌引導回租賃主題`;

// 每次請求都附在「最後一則」使用者訊息前面的精簡格式提醒。
// 原因：部分 Flash / Flash-Lite 型號對 system_instruction 的格式要求服從度不足，
// 實測仍會自我介紹、抄條文，所以把格式規則在當輪再講一次。
const CONCISE_PREFIX = `【回答格式要求】不自我介紹、不寒暄；第一句直接給結論；接著最多 3–5 點步驟，每點一句話；法條只寫法規名稱與條號，不抄條文；全文約 200 字內。

【用戶問題】
`;

// 偵測到緊急關鍵字時附加：本則不教自行處理衝突或自力救濟。緊急電話由系統顯示，模型不必重複。
const EMERGENCY_PREFIX = `【回答格式要求】不自我介紹、不寒暄；第一句直接給結論；接著最多 3–5 點步驟，每點一句話；法條只寫法規名稱與條號，不抄條文；全文約 200 字內。
【安全限制】本則使用者可能正面臨人身安全危險。不要教導或建議自行處理衝突、對峙、反擊或任何自力救濟（例如自行換鎖、斷水斷電、反鎖對方、自行驅離）。不要逐步指導現場衝突處理。其餘租賃法律問題仍照常精簡回答，並建議洽詢執業律師。緊急電話由系統另行顯示，不必在回答中重複。

【用戶問題】
`;

// 對話歷史中模型自我介紹式的開場白（例如「您好，我是房管家 AI 法務助理…」）會讓模型模仿冗長格式，送出前移除。
const GREETING_RE = /^\s*您好[，,！!]?\s*我是\s*「?房管家」?/;

function prefixFor(opts) {
  return (opts && opts.emergency) ? EMERGENCY_PREFIX : CONCISE_PREFIX;
}

function buildContents(messages, opts) {
  const list = messages
    .map(m => ({ role: m.role === 'model' ? 'model' : 'user', text: String(m.text || '') }))
    .filter(m => !(m.role === 'model' && GREETING_RE.test(m.text)));
  while (list.length && list[0].role === 'model') list.shift(); // Gemini 對話須以 user 開頭
  const lastIdx = list.length - 1;
  const prefix = prefixFor(opts);
  return list.map((m, i) => ({
    role: m.role,
    parts: [{ text: i === lastIdx && m.role === 'user' ? prefix + m.text : m.text }]
  }));
}

function buildBody(messages, opts) {
  return {
    system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: buildContents(messages, opts),
    generationConfig: { temperature: 0.4, maxOutputTokens: 800 }
  };
}

function mockReply(text, opts) {
  const q = String(text || '');
  // 供本機版面測試：回傳「步驟黏在同一段」的字串，驗證前端會拆行。非法律意見。
  if (/格式測試/.test(q)) {
    return '這是測試回覆，僅供檢查版面。 1. 先確認契約與現況 2. 再與對方書面溝通 3. 必要時申請調解';
  }
  if (opts && opts.emergency) {
    return '【測試模式】這是模擬回覆，不是法律意見。請以人身安全為先，其餘法律問題建議洽詢執業律師。';
  }
  return '【測試模式】這是模擬回覆，不是法律意見。\n您的問題：「' + q.slice(0, 60) + (q.length > 60 ? '…' : '') + '」\n1. 先釐清契約約定與事實經過\n2. 再與對方書面溝通並保留紀錄\n3. 必要時申請調解或諮詢律師';
}

async function chat(messages, opts) {
  const key = process.env.GEMINI_API_KEY;
  const last = messages[messages.length - 1].text;
  if (process.env.AI_FORCE_MOCK === '1' || !key) return { reply: mockReply(last, opts), mode: 'mock' };
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  const body = buildBody(messages, opts);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, // 金鑰放 header，不放網址
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error('AI upstream HTTP ' + res.status);
    const data = await res.json();
    const reply = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (!reply) throw new Error('AI upstream empty');
    return { reply, mode: 'gemini' };
  } finally { clearTimeout(timer); }
}

module.exports = { chat, buildBody, SYSTEM_PROMPT, CONCISE_PREFIX, EMERGENCY_PREFIX };
