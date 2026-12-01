/* 聊天文字顯示格式：保留換行，並把黏在同一段的步驟編號拆行。不改動法律用詞。 */
(function (root) {
  'use strict';
  function formatChatText(s) {
    let t = String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    // 同一行裡、前面已有空白的步驟編號或結尾免責才拆行。
    // 不拆已換行的清單，也不拆 2.5、第429條這類數字。
    const marker = '(?:[1-9]\\d?[、]|[1-9]\\d?\\.[ \\t]|步驟\\s*[0-9一二三四五六七八九]|（[1-9]）|\\([1-9]\\)|以上僅供參考)';
    t = t.replace(new RegExp('([^\\n])[ \\t]+(?=' + marker + ')', 'g'), '$1\n');
    return t;
  }
  function escapeHtml(s) {
    return formatChatText(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
      .replace(/\n/g, '<br>');
  }
  root.formatChatText = formatChatText;
  root.escapeHtml = escapeHtml;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { formatChatText, escapeHtml };
  }
})(typeof window !== 'undefined' ? window : typeof global !== 'undefined' ? global : this);
