'use strict';
/* 進階管理工具的示範資料與稅務概估（僅供鑽石會員 API 回傳；標示為示範資料）。
 * 稅率與計算方式沿用原前台實作，不自行改動稅法內容。 */

// 與原 public/js/app.js 的 PROPS、統計（6 戶、$182K）及頁面提醒內容相同，僅改為結構化欄位。
const DEMO_PROPERTIES = {
  demo: true,
  demoNote: '本頁為示範資料，僅供功能預覽，非您的實際物件或租金收入。',
  stats: {
    propertyCount: 6,
    monthlyRent: 182000,
    monthlyRentLabel: '$182K'
  },
  properties: [
    { icon: '🏠', title: '忠孝東路三段 · 3F', detail: '台北市大安區 │ 2房1廳 │ 28坪', tags: [{ text: '出租中', cls: 'tag-violet' }, { text: '28天後到期', cls: 'tag-gold' }] },
    { icon: '🏢', title: '南京東路五段 · 5F', detail: '台北市松山區 │ 1房1廳 │ 18坪', tags: [{ text: '欠租12天', cls: 'tag-lock' }, { text: '催收中', cls: 'tag-violet' }] },
    { icon: '🏡', title: '信義路二段 · 2F', detail: '台北市中正區 │ 3房2廳 │ 36坪', tags: [{ text: '出租中', cls: 'tag-violet' }, { text: '報修中', cls: 'tag-gold' }] },
    { icon: '🏘️', title: '羅斯福路 · 7F', detail: '台北市文山區 │ 套房 │ 12坪', tags: [{ text: '出租中', cls: 'tag-violet' }] },
    { icon: '🏠', title: '板橋文化路 · 4F', detail: '新北市板橋區 │ 2房1廳 │ 25坪', tags: [{ text: '出租中', cls: 'tag-violet' }] },
    { icon: '🏢', title: '桃園中正路 · 6F', detail: '桃園市桃園區 │ 套房 │ 15坪', tags: [{ text: '待招租', cls: '', style: 'background:#F3F4F6;color:#6B7280' }] }
  ],
  reminders: [
    { icon: '📅', title: '忠孝東路 3F 租約到期', detail: '剩 28 天 │ 房客：陳OO │ 建議寄發續約通知', tag: '待處理', tagCls: 'tag-gold' },
    { icon: '💰', title: '南京東路 5F 租金未繳', detail: '逾期 12 天 │ 金額 $28,000 │ 建議寄發催繳函', tag: '逾期', tagCls: 'tag-lock' },
    { icon: '🔧', title: '信義路 2F 熱水器報修', detail: '房客申請 │ 待派工 │ 已受理 2 天', tag: '處理中', tagCls: 'tag-violet' }
  ]
};

/** 沿用原前台 calcTax()：包租差額課 5% 營業稅、所得概估 10%；代管服務費約租金 10% 後再課 5% 營業稅與 10% 所得概估。 */
function estimateTax(mode, income, cost) {
  const inc = Math.max(0, Number(income) || 0);
  const cst = Math.max(0, Number(cost) || 0);
  const profit = Math.max(0, inc - cst);
  if (mode === 'bag') {
    const businessTaxMonth = Math.round(profit * 0.05);
    const incomeTaxYear = Math.round(profit * 12 * 0.10);
    const yearlyTotal = businessTaxMonth * 12 + incomeTaxYear;
    return {
      mode: 'bag',
      modeLabel: '包租（轉租）',
      income: inc,
      cost: cst,
      profit,
      businessTaxMonth,
      incomeTaxYear,
      yearlyTotal,
      rows: [
        { label: '月租金收入', value: inc },
        { label: '月成本支出', value: cst },
        { label: '月差額（課稅基礎）', value: profit },
        { label: '營業稅 5%（月）', value: businessTaxMonth },
        { label: '營利事業所得稅（年·估）', value: incomeTaxYear },
        { label: '適用模式', text: '包租（轉租）' }
      ]
    };
  }
  if (mode === 'agent') {
    const fee = Math.round(inc * 0.10);
    const businessTaxMonth = Math.round(fee * 0.05);
    const incomeTaxYear = Math.round(fee * 12 * 0.10);
    const yearlyTotal = businessTaxMonth * 12 + incomeTaxYear;
    return {
      mode: 'agent',
      modeLabel: '代管（受託管理）',
      income: inc,
      cost: cst,
      fee,
      businessTaxMonth,
      incomeTaxYear,
      yearlyTotal,
      rows: [
        { label: '代管租金總額（月）', value: inc },
        { label: '代管服務費收入（約10%）', value: fee },
        { label: '營運成本（月）', value: cst },
        { label: '營業稅 5%（月）', value: businessTaxMonth },
        { label: '營利事業所得稅（年·估）', value: incomeTaxYear },
        { label: '適用模式', text: '代管（受託管理）' }
      ]
    };
  }
  const err = new Error('經營模式不正確');
  err.status = 400;
  err.expose = true;
  throw err;
}

function parseAmount(v, name) {
  if (v === undefined || v === null || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 1e12) {
    const err = new Error(name + '格式錯誤');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  return n;
}

module.exports = { DEMO_PROPERTIES, estimateTax, parseAmount };
