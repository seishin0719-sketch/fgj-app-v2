'use strict';
/*
 * 人工收款（第一階段）：沒有金流商、沒有 webhook。
 * createCheckout 只回傳「人工請款說明」所需資料；訂單由後台管理員在「訂單與付款 → 人工對帳」確認款項後才改為已付款。
 * 匯款資訊由 ctx.payInfo（來自環境變數 MANUAL_PAY_INFO）提供，空值時 configured=false。
 */
function createCheckout(order, ctx) {
  const payInfo = (ctx && ctx.payInfo) || '';
  return {
    type: 'manual',
    orderNo: order.order_no,
    plan: order.plan,
    cycle: order.cycle,
    amount: order.amount,
    currency: order.currency,
    configured: !!payInfo,
    payInfo: payInfo || null
  };
}
function parseWebhook() {
  const e = new Error('人工收款模式沒有金流通知'); e.status = 404; e.expose = true; throw e;
}
module.exports = { name: 'manual', createCheckout, parseWebhook };
