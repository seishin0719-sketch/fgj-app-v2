/* 單元測試：node --test scripts/ai-payload.test.js
   用假的 fetch 攔截請求，驗證送給 Gemini 的 payload 含精簡規則；不會連網、不使用真實金鑰。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ai = require('../lib/ai');

function withFakeFetch(fn) {
  return async () => {
    const realFetch = global.fetch, realKey = process.env.GEMINI_API_KEY, realMock = process.env.AI_FORCE_MOCK;
    const calls = [];
    global.fetch = async (url, opts) => {
      calls.push({ url: String(url), body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '結論：可依法催告後終止租約。' }] } }] }) };
    };
    process.env.GEMINI_API_KEY = 'unit-test-dummy'; // 假值，fetch 已被攔截，不會送出
    delete process.env.AI_FORCE_MOCK;
    try { await fn(calls); }
    finally {
      global.fetch = realFetch;
      if (realKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = realKey;
      if (realMock === undefined) delete process.env.AI_FORCE_MOCK; else process.env.AI_FORCE_MOCK = realMock;
    }
  };
}

test('system_instruction 使用正確欄位並含精簡規則', withFakeFetch(async (calls) => {
  const r = await ai.chat([{ role: 'user', text: '房客欠租兩個月，房東可以怎麼處理？' }]);
  assert.strictEqual(r.mode, 'gemini');
  assert.strictEqual(calls.length, 1);
  const b = calls[0].body;
  assert.match(calls[0].url, /:generateContent$/);
  const sys = b.system_instruction.parts[0].text;
  assert.match(sys, /不自我介紹、不寒暄/);
  assert.match(sys, /第一句直接給結論/);
  assert.match(sys, /約 200 字以內/);
  assert.doesNotMatch(sys, /結尾只留一句短免責/);
  assert.doesNotMatch(sys, /以上僅供參考，不保證結果/);
  assert.doesNotMatch(sys, /請用戶加入 LINE OA/);
  assert.match(sys, /不提供絕對保證/);
  assert.strictEqual(b.generationConfig.maxOutputTokens, 800);
}));

test('最後一則 user 訊息帶精簡前綴，且只加在最後一則', withFakeFetch(async (calls) => {
  await ai.chat([
    { role: 'user', text: '第一題' },
    { role: 'model', text: '第一題的回答' },
    { role: 'user', text: '房客欠租兩個月，房東可以怎麼處理？' }
  ]);
  const c = calls[0].body.contents;
  assert.strictEqual(c.length, 3);
  assert.strictEqual(c[0].parts[0].text, '第一題');
  assert.strictEqual(c[1].role, 'model');
  assert.ok(c[2].parts[0].text.startsWith(ai.CONCISE_PREFIX));
  assert.ok(c[2].parts[0].text.endsWith('房客欠租兩個月，房東可以怎麼處理？'));
  assert.match(c[2].parts[0].text, /不自我介紹、不寒暄；第一句直接給結論/);
  assert.doesNotMatch(ai.CONCISE_PREFIX, /以上僅供參考，不保證結果/);
  assert.doesNotMatch(ai.CONCISE_PREFIX, /LINE OA/);
}));

test('歷史中的自我介紹開場白被移除，對話以 user 開頭', withFakeFetch(async (calls) => {
  await ai.chat([
    { role: 'model', text: '您好，我是房管家 AI 法務助理，精通台灣租賃相關法律。' },
    { role: 'user', text: '押金最多幾個月？' },
    { role: 'model', text: '您好，我是「房管家」AI 法務助理，以下為您說明……' },
    { role: 'user', text: '那可以扣清潔費嗎？' }
  ]);
  const c = calls[0].body.contents;
  assert.strictEqual(c[0].role, 'user');
  assert.ok(c.every(m => !/^您好，?我是/.test(m.parts[0].text)));
  assert.strictEqual(c.length, 2);
}));

test('沒有金鑰時走模擬回覆，不呼叫 fetch', async () => {
  const realFetch = global.fetch, realKey = process.env.GEMINI_API_KEY;
  let called = false; global.fetch = async () => { called = true; throw new Error('should not fetch'); };
  delete process.env.GEMINI_API_KEY;
  try {
    const r = await ai.chat([{ role: 'user', text: '測試' }]);
    assert.strictEqual(r.mode, 'mock'); assert.strictEqual(called, false);
  } finally { global.fetch = realFetch; if (realKey !== undefined) process.env.GEMINI_API_KEY = realKey; }
});

test('AI_FORCE_MOCK=1 時不呼叫上游並回 mock', async () => {
  const realFetch = global.fetch, realKey = process.env.GEMINI_API_KEY, realMock = process.env.AI_FORCE_MOCK;
  let called = false;
  global.fetch = async () => { called = true; throw new Error('should not fetch'); };
  process.env.GEMINI_API_KEY = 'unit-test-dummy';
  process.env.AI_FORCE_MOCK = '1';
  try {
    const r = await ai.chat([{ role: 'user', text: '格式測試：檢查分行' }]);
    assert.strictEqual(r.mode, 'mock');
    assert.equal(called, false);
    assert.match(r.reply, /僅供檢查版面/);
    assert.match(r.reply, /1\. 先確認/);
  } finally {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = realKey;
    if (realMock === undefined) delete process.env.AI_FORCE_MOCK; else process.env.AI_FORCE_MOCK = realMock;
  }
});

test('緊急時使用安全限制前綴，且不含免責或 LINE 引導', withFakeFetch(async (calls) => {
  await ai.chat([{ role: 'user', text: '現在房東要打我' }], { emergency: true });
  const text = calls[0].body.contents[0].parts[0].text;
  assert.ok(text.startsWith(ai.EMERGENCY_PREFIX));
  assert.match(text, /不要教導或建議自行處理衝突/);
  assert.doesNotMatch(text, /以上僅供參考，不保證結果/);
  assert.doesNotMatch(text, /LINE OA/);
}));
