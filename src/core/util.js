/* ThreadVault — shared utilities (classic script, attaches to globalThis.TV) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.util = (function () {
  'use strict';

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  /**
   * Retry an async function with exponential backoff + jitter.
   * opts: {attempts, baseMs, factor, maxMs, onRetry(err, attempt)}
   */
  async function retry(fn, opts) {
    opts = opts || {};
    var attempts = opts.attempts || 3;
    var baseMs = opts.baseMs || 400;
    var factor = opts.factor || 2;
    var maxMs = opts.maxMs || 8000;
    var lastErr;
    for (var i = 0; i < attempts; i++) {
      try {
        return await fn(i);
      } catch (err) {
        lastErr = err;
        if (i === attempts - 1) break;
        if (opts.onRetry) { try { opts.onRetry(err, i + 1); } catch (e) { /* ignore */ } }
        var wait = Math.min(maxMs, baseMs * Math.pow(factor, i));
        wait = Math.round(wait * (0.75 + Math.random() * 0.5));
        await sleep(wait);
      }
    }
    throw lastErr;
  }

  function withTimeout(promise, ms, label) {
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(new Error((label || 'operation') + ' timed out after ' + ms + 'ms'));
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(function () { clearTimeout(timer); });
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeMdInline(str) {
    // Only the characters that would be misread as block/structure markers.
    return String(str == null ? '' : str).replace(/([\\`*_{}\[\]()#+!|])/g, '\\$1');
  }

  var pad2 = function (n) { return n < 10 ? '0' + n : String(n); };

  function fmtDateTime(value) {
    if (!value) return '';
    var d = value instanceof Date ? value : new Date(value);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtDate(value) {
    var s = fmtDateTime(value);
    return s ? s.slice(0, 10) : '';
  }

  function fmtStamp(value) {
    var d = value instanceof Date ? value : new Date(value || Date.now());
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
      pad2(d.getHours()) + pad2(d.getMinutes());
  }

  function toDate(value) {
    if (!value) return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') {
      // Claude/Gemini sometimes use ms, ChatGPT uses seconds.
      var n = value < 1e12 ? value * 1000 : value;
      var d1 = new Date(n);
      return isNaN(d1.getTime()) ? null : d1;
    }
    var d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  function bytesHuman(bytes) {
    if (!bytes && bytes !== 0) return '';
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = 0;
    var n = Number(bytes);
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + units[i];
  }

  /** Filesystem-safe file name. Keeps the extension, strips path separators. */
  function sanitizeFilename(name, fallback) {
    var raw = String(name == null ? '' : name).trim();
    raw = raw.replace(/[\u0000-\u001f\u007f]/g, '');
    raw = raw.replace(/[\/\\:*?"<>|]+/g, '-');
    raw = raw.replace(/\s+/g, ' ');
    raw = raw.replace(/^[.\s]+|[.\s]+$/g, '');
    if (!raw) raw = fallback || 'file';
    // Strip leading dots/dashes so nothing becomes a hidden or relative path.
    raw = raw.replace(/^[-.\s]+/, '');
    if (raw.length > 120) {
      var dot = raw.lastIndexOf('.');
      var ext = dot > 0 && raw.length - dot <= 12 ? raw.slice(dot) : '';
      raw = raw.slice(0, 120 - ext.length) + ext;
    }
    return raw || (fallback || 'file');
  }

  function slugify(str, maxLen) {
    var s = String(str == null ? '' : str)
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's')
      .replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!s) s = 'untitled';
    if (maxLen && s.length > maxLen) s = s.slice(0, maxLen).replace(/-+$/g, '');
    return s;
  }

  /** Deterministic short hash (FNV-1a 32 bit) — used for de-duplicating paths. */
  function shortHash(str) {
    var h = 0x811c9dc5;
    var s = String(str == null ? '' : str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function uniquePath(used, path) {
    var p = String(path || 'file');
    if (!used[p]) { used[p] = 1; return p; }
    var slash = p.lastIndexOf('/');
    var dir = slash >= 0 ? p.slice(0, slash + 1) : '';
    var base = slash >= 0 ? p.slice(slash + 1) : p;
    var dot = base.lastIndexOf('.');
    var stem = dot > 0 ? base.slice(0, dot) : base;
    var ext = dot > 0 ? base.slice(dot) : '';
    var i = 2;
    while (used[dir + stem + ' (' + i + ')' + ext]) i++;
    var out = dir + stem + ' (' + i + ')' + ext;
    used[out] = 1;
    return out;
  }

  function truncate(str, max) {
    var s = String(str == null ? '' : str);
    if (!max || s.length <= max) return s;
    return s.slice(0, max - 1).trimEnd() + '…';
  }

  /* ---------- base64 <-> bytes (chunked, no call-stack limits) ---------- */

  function bytesToBase64(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var chunk = 0x8000;
    var parts = [];
    for (var i = 0; i < u8.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + chunk)));
    }
    return btoa(parts.join(''));
  }

  function base64ToBytes(b64) {
    var clean = String(b64 || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    var bin = atob(clean);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function textToBytes(str) {
    return new TextEncoder().encode(String(str == null ? '' : str));
  }

  var MIME_BY_EXT = {
    pdf: 'application/pdf',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
    html: 'text/html', xml: 'application/xml', yml: 'text/yaml', yaml: 'text/yaml',
    js: 'text/javascript', ts: 'text/typescript', py: 'text/x-python', sh: 'text/x-sh',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', heic: 'image/heic',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime'
  };

  function extOf(name) {
    var m = /\.([a-z0-9]{1,8})$/i.exec(String(name || '').trim());
    return m ? m[1].toLowerCase() : '';
  }

  function mimeFromName(name) {
    return MIME_BY_EXT[extOf(name)] || 'application/octet-stream';
  }

  function isImageName(name, mime) {
    var m = String(mime || mimeFromName(name));
    return /^image\//.test(m) || /^(png|jpe?g|gif|webp|bmp|heic|svg)$/i.test(extOf(name));
  }

  var TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'html', 'htm', 'xml',
    'yml', 'yaml', 'log', 'ini', 'toml', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb',
    'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'sql',
    'css', 'scss', 'vue', 'svelte', 'tex'];

  function isTextName(name, mime) {
    var m = String(mime || '');
    if (/^text\//.test(m)) return true;
    if (/^application\/(json|xml|x-yaml|javascript|sql)/.test(m)) return true;
    return TEXT_EXTS.indexOf(extOf(name)) >= 0;
  }

  /* ---------------- Markdown -> HTML (compact, XSS-safe by construction) ---------------- */

  var PH = '\u0000';

  function safeUrl(url) {
    var u = String(url || '').trim();
    if (!u) return '';
    if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
    if (/^(#|\/|\.\/|\.\.\/|[a-z0-9._-]+\/)/i.test(u)) return u;
    return '';
  }

  /** Resolves a possibly-relative href against the page it came from. */
  function absoluteUrl(url, base) {
    var raw = String(url || '').trim();
    if (!raw || /^(data|blob|javascript|mailto|tel):/i.test(raw)) return '';
    try {
      var origin = base || (typeof location !== 'undefined' ? location.href : undefined);
      return new URL(raw, origin).href;
    } catch (e) {
      return /^https?:\/\//i.test(raw) ? raw : '';
    }
  }

  function inlineToHtml(text) {
    var codes = [];
    var s = escapeHtml(text);
    // Protect inline code first so its contents are never reformatted.
    s = s.replace(/`([^`\n]+)`/g, function (_, code) {
      codes.push(code);
      return PH + (codes.length - 1) + PH;
    });
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, function (_, alt, src) {
      var safe = safeUrl(src);
      if (!safe) return alt;
      return '<img src="' + safe + '" alt="' + alt + '" loading="lazy">';
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, function (_, label, href) {
      var safe = safeUrl(href);
      if (!safe) return label;
      return '<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_\w])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(new RegExp(PH + '(\\d+)' + PH, 'g'), function (_, i) {
      return '<code>' + codes[Number(i)] + '</code>';
    });
    return s;
  }

  function isTableSeparator(line) {
    return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.indexOf('|') >= 0;
  }

  function splitRow(line) {
    var t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return t.split('|').map(function (c) { return c.trim(); });
  }

  function markdownToHtml(md) {
    var lines = String(md == null ? '' : md).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var para = [];
    var i = 0;

    function flush() {
      if (!para.length) return;
      out.push('<p>' + inlineToHtml(para.join(' ')) + '</p>');
      para = [];
    }

    while (i < lines.length) {
      var line = lines[i];

      // fenced code
      var fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/.exec(line);
      if (fence) {
        flush();
        var marker = fence[1].slice(0, 3);
        var lang = fence[2] || '';
        var buf = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(marker) !== 0) {
          buf.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        out.push('<pre><code' + (lang ? ' class="language-' + escapeHtml(lang) + '"' : '') +
          '>' + escapeHtml(buf.join('\n')) + '</code></pre>');
        continue;
      }

      if (/^\s*$/.test(line)) { flush(); i++; continue; }

      var h = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flush();
        var lvl = h[1].length;
        out.push('<h' + lvl + '>' + inlineToHtml(h[2].replace(/\s+#+\s*$/, '')) + '</h' + lvl + '>');
        i++; continue;
      }

      if (/^\s{0,3}([-*_])\s*(\1\s*){2,}$/.test(line)) { flush(); out.push('<hr>'); i++; continue; }

      if (/^\s{0,3}>/.test(line)) {
        flush();
        var quote = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + markdownToHtml(quote.join('\n')) + '</blockquote>');
        continue;
      }

      // table
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        flush();
        var head = splitRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].indexOf('|') >= 0 && !/^\s*$/.test(lines[i])) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        var html = '<table><thead><tr>' + head.map(function (c) {
          return '<th>' + inlineToHtml(c) + '</th>';
        }).join('') + '</tr></thead><tbody>' + rows.map(function (r) {
          return '<tr>' + head.map(function (_, ci) {
            return '<td>' + inlineToHtml(r[ci] || '') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table>';
        out.push(html);
        continue;
      }

      // lists (single level + one nested level)
      var li = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
      if (li) {
        flush();
        var ordered = /\d/.test(li[2]);
        var tag = ordered ? 'ol' : 'ul';
        var items = [];
        var depth = Math.floor(li[1].replace(/\t/g, '  ').length / 2);
        while (i < lines.length) {
          var l2 = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(lines[i]);
          if (!l2) break;
          var d2 = Math.floor(l2[1].replace(/\t/g, '  ').length / 2);
          if (d2 > depth) {
            // swallow nested lines into the previous item as a sub-list
            var sub = [];
            while (i < lines.length) {
              var l3 = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(lines[i]);
              if (!l3 || Math.floor(l3[1].replace(/\t/g, '  ').length / 2) <= depth) break;
              sub.push(lines[i].replace(/^\s{2}/, ''));
              i++;
            }
            if (items.length) items[items.length - 1] += '\n' + sub.join('\n');
            continue;
          }
          items.push(l2[3]);
          i++;
          // continuation lines
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) &&
                 !/^\s*([-*+]|\d{1,9}[.)])\s+/.test(lines[i])) {
            items[items.length - 1] += ' ' + lines[i].trim();
            i++;
          }
        }
        out.push('<' + tag + '>' + items.map(function (it) {
          return '<li>' + inlineToHtml(it).replace(/\n/g, '<br>') + '</li>';
        }).join('') + '</' + tag + '>');
        continue;
      }

      para.push(line.trim());
      i++;
    }
    flush();
    return out.join('\n');
  }

  /* ---------------- DOM -> Markdown (for DOM-based adapters) ---------------- */

  function normalizeSpace(s) {
    return String(s || '').replace(/[ \t\u00a0]+/g, ' ');
  }

  function tableToMarkdown(table) {
    var rows = [];
    var trs = table.querySelectorAll('tr');
    for (var i = 0; i < trs.length; i++) {
      var cells = trs[i].querySelectorAll('th,td');
      if (!cells.length) continue;
      var row = [];
      for (var c = 0; c < cells.length; c++) {
        row.push(normalizeSpace(cells[c].innerText || cells[c].textContent).trim().replace(/\|/g, '\\|'));
      }
      rows.push(row);
    }
    if (!rows.length) return '';
    var width = rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    function pad(r) {
      var out = r.slice();
      while (out.length < width) out.push('');
      return '| ' + out.join(' | ') + ' |';
    }
    var md = [pad(rows[0])];
    md.push('| ' + new Array(width + 1).join('--- |'));
    for (var k = 1; k < rows.length; k++) md.push(pad(rows[k]));
    return md.join('\n') + '\n\n';
  }

  var BLOCK_TAGS = {
    p: 1, div: 1, section: 1, article: 1, header: 1, footer: 1, li: 1, tr: 1,
    h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, pre: 1, blockquote: 1, table: 1,
    ul: 1, ol: 1, hr: 1, figure: 1, figcaption: 1, main: 1, aside: 1
  };

  function domToMarkdown(root, opts) {
    opts = opts || {};
    if (!root) return '';
    var seq = 0;

    function textOf(el) {
      return (el.textContent || '');
    }

    function walk(node, depth) {
      if (node.nodeType === 3) {
        var t = node.nodeValue || '';
        if (!t.trim()) return /\s/.test(t) ? ' ' : '';
        return normalizeSpace(t);
      }
      if (node.nodeType !== 1) return '';

      var tag = (node.tagName || '').toLowerCase();

      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return '';
      if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript' ||
          tag === 'button' || tag === 'form' || tag === 'input' || tag === 'textarea' ||
          tag === 'select' || tag === 'template') return '';
      if (node.getAttribute && /^(sr-only|visually-hidden)$/.test(node.getAttribute('class') || '')) return '';

      if (tag === 'br') return '\n';

      if (tag === 'hr') return '\n\n---\n\n';

      if (tag === 'pre') {
        var codeEl = node.querySelector('code') || node;
        var cls = (codeEl.getAttribute && codeEl.getAttribute('class')) || '';
        var lang = (/language-([\w+#.-]+)/.exec(cls) || /lang-([\w+#.-]+)/.exec(cls) || [])[1] || '';
        var code = textOf(codeEl).replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
        return '\n\n```' + lang + '\n' + code + '\n```\n\n';
      }

      if (/^h[1-6]$/.test(tag)) {
        var level = Number(tag[1]);
        return '\n\n' + new Array(level + 1).join('#') + ' ' + normalizeSpace(textOf(node)).trim() + '\n\n';
      }

      if (tag === 'code' && node.parentNode && (node.parentNode.tagName || '').toLowerCase() !== 'pre') {
        var inline = textOf(node).trim();
        if (!inline) return '';
        var ticks = inline.indexOf('`') >= 0 ? '``' : '`';
        return ticks + inline + ticks;
      }

      if (tag === 'table') return '\n\n' + tableToMarkdown(node);

      if (tag === 'blockquote') {
        var inner = walkChildren(node, depth).trim();
        return '\n\n' + inner.split('\n').map(function (l) { return '> ' + l; }).join('\n') + '\n\n';
      }

      if (tag === 'ul' || tag === 'ol') {
        var out = [];
        var idx = 1;
        for (var i = 0; i < node.children.length; i++) {
          var child = node.children[i];
          if ((child.tagName || '').toLowerCase() !== 'li') continue;
          var bullet = tag === 'ol' ? (idx++) + '.' : '-';
          var content = walkChildren(child, depth + 1).trim().replace(/\n{2,}/g, '\n');
          var pad = new Array(depth + 1).join('  ');
          out.push(pad + bullet + ' ' + content.split('\n').map(function (l, li) {
            return li === 0 ? l : pad + '  ' + l;
          }).join('\n'));
        }
        return '\n\n' + out.join('\n') + '\n\n';
      }

      if (tag === 'a') {
        var href = node.getAttribute('href') || '';
        var label = normalizeSpace(textOf(node)).trim();
        if (!label) return '';
        if (!href || href.indexOf('javascript:') === 0) return label;
        return '[' + label + '](' + href + ')';
      }

      if (tag === 'img') {
        var src = node.getAttribute('src') || node.getAttribute('data-src') || '';
        if (!src) return '';
        var alt = node.getAttribute('alt') || 'image';
        return '\n\n![' + alt.replace(/[\[\]]/g, '') + '](' + src + ')\n\n';
      }

      if (tag === 'strong' || tag === 'b') return '**' + walkChildren(node, depth).trim() + '**';
      if (tag === 'em' || tag === 'i') return '*' + walkChildren(node, depth).trim() + '*';
      if (tag === 'del' || tag === 's') return '~~' + walkChildren(node, depth).trim() + '~~';

      var body = walkChildren(node, depth);
      if (BLOCK_TAGS[tag]) return '\n\n' + body.trim() + '\n\n';
      return body;
    }

    function walkChildren(node, depth) {
      var parts = [];
      for (var i = 0; i < node.childNodes.length; i++) {
        parts.push(walk(node.childNodes[i], depth));
        seq++;
      }
      return parts.join('');
    }

    var md = walkChildren(root, opts.depth || 0);
    md = md.replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    return md;
  }

  return {
    sleep: sleep,
    retry: retry,
    withTimeout: withTimeout,
    escapeHtml: escapeHtml,
    escapeMdInline: escapeMdInline,
    safeUrl: safeUrl,
    absoluteUrl: absoluteUrl,
    fmtDateTime: fmtDateTime,
    fmtDate: fmtDate,
    fmtStamp: fmtStamp,
    toDate: toDate,
    bytesHuman: bytesHuman,
    sanitizeFilename: sanitizeFilename,
    slugify: slugify,
    shortHash: shortHash,
    uniquePath: uniquePath,
    truncate: truncate,
    bytesToBase64: bytesToBase64,
    base64ToBytes: base64ToBytes,
    textToBytes: textToBytes,
    extOf: extOf,
    mimeFromName: mimeFromName,
    isImageName: isImageName,
    isTextName: isTextName,
    markdownToHtml: markdownToHtml,
    inlineToHtml: inlineToHtml,
    tableToMarkdown: tableToMarkdown,
    domToMarkdown: domToMarkdown
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.util;
