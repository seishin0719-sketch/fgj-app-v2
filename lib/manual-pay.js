'use strict';
/*
 * 人工收款（manual）設定。
 * 匯款資訊（銀行、戶名、帳號等）只從環境變數 MANUAL_PAY_INFO 讀取，
 * 不寫進程式碼、設定檔或 git（repo 內不得出現任何帳號）。未設定時為空字串。
 * 環境變數內若要換行，可寫字面的 \n（兩個字元），這裡會轉成換行。
 */
const MAX_LEN = 600;
function payInfoFromEnv(env) {
  let t = String((env && env.MANUAL_PAY_INFO) || '');
  t = t.replace(/\\n/g, '\n').replace(/\r/g, '');
  t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return t.slice(0, MAX_LEN);
}
module.exports = { payInfoFromEnv, MAX_LEN };
