'use strict';
// 極簡 Markdown → HTML：只做標題、引用、清單、表格、粗體、連結與分隔線，不改寫原文用詞。

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inline(s) {
  let t = escapeHtml(s);
  t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return t;
}

function isTableRow(line) {
  return /^\s*\|.+\|\s*$/.test(line);
}
function isTableSep(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}
function splitRow(line) {
  const t = line.trim();
  const inner = t.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map(c => c.trim());
}

function convert(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  function flushPara(buf) {
    const t = buf.join('\n').trim();
    if (t) out.push('<p>' + t.split('\n').map(inline).join('<br>') + '</p>');
    buf.length = 0;
  }

  while (i < lines.length) {
    const line = lines[i];
    const trim = line.trim();

    if (!trim) { i++; continue; }

    if (/^---+$/.test(trim)) { out.push('<hr>'); i++; continue; }

    const hm = /^(#{1,3})\s+(.+)$/.exec(trim);
    if (hm) {
      const n = hm[1].length;
      out.push('<h' + n + '>' + inline(hm[2]) + '</h' + n + '>');
      i++; continue;
    }

    if (trim.startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push('<blockquote>' + buf.map(inline).join('<br>') + '</blockquote>');
      continue;
    }

    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      let html = '<table><thead><tr>' + head.map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>';
      for (const r of rows) html += '<tr>' + r.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>';
      html += '</tbody></table>';
      out.push(html);
      continue;
    }

    const ul = /^(\s*)[-*]\s+(.+)$/.exec(line);
    const ol = /^(\s*)(\d+)\.\s+(.+)$/.exec(line);
    if (ul || ol) {
      const items = [];
      while (i < lines.length) {
        const u = /^(\s*)[-*]\s+(.+)$/.exec(lines[i]);
        const o = /^(\s*)(\d+)\.\s+(.+)$/.exec(lines[i]);
        if (!(o || u)) break;
        const typ2 = o ? 'ol' : 'ul';
        const indent = (o || u)[1].length;
        let text = o ? o[3] : u[2];
        const cont = [];
        i++;
        while (i < lines.length) {
          const nxt = lines[i];
          if (!nxt.trim()) {
            // blank line inside a list: peek if still a (possibly nested) item
            let j = i + 1;
            while (j < lines.length && !lines[j].trim()) j++;
            if (j < lines.length && (/^\s*[-*]\s+/.test(lines[j]) || /^\s*\d+\.\s+/.test(lines[j]))) break;
            break;
          }
          const u2 = /^(\s*)[-*]\s+/.exec(nxt);
          const o2 = /^(\s*)(\d+)\.\s+/.exec(nxt);
          if (u2 || o2) break; // leave nested or sibling items for the outer loop
          if (/^\s+/.test(nxt) && !/^\s*#{1,3}\s/.test(nxt) && !nxt.trim().startsWith('>')) {
            cont.push(nxt.trim());
            i++;
            continue;
          }
          break;
        }
        items.push({ typ: typ2, indent, text, cont });
      }
      out.push(renderList(items));
      continue;
    }

    const para = [line];
    i++;
    while (i < lines.length) {
      const n = lines[i];
      if (!n.trim()) break;
      if (/^#{1,3}\s/.test(n.trim()) || n.trim().startsWith('>') || /^---+$/.test(n.trim())) break;
      if (/^\s*[-*]\s+/.test(n) || /^\s*\d+\.\s+/.test(n) || isTableRow(n)) break;
      para.push(n);
      i++;
    }
    flushPara(para);
  }
  return out.join('\n');
}

function renderList(items) {
  if (!items.length) return '';
  function nest(from, parentIndent) {
    if (from >= items.length) return { html: '', next: from };
    const typ = items[from].typ;
    let html = typ === 'ol' ? '<ol>' : '<ul>';
    let i = from;
    while (i < items.length && items[i].indent === parentIndent && items[i].typ === typ) {
      const it = items[i];
      let body = inline(it.text);
      if (it.cont && it.cont.length) body += it.cont.map(t => '<br>' + inline(t)).join('');
      i++;
      if (i < items.length && items[i].indent > parentIndent) {
        const sub = nest(i, items[i].indent);
        body += sub.html;
        i = sub.next;
      }
      html += '<li>' + body + '</li>';
    }
    html += typ === 'ol' ? '</ol>' : '</ul>';
    return { html, next: i };
  }
  const min = Math.min(...items.map(x => x.indent));
  return nest(0, min).html;
}

module.exports = { convert, escapeHtml, inline };
