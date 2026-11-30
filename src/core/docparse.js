/* ThreadVault — text extraction from office documents (docx / xlsx / pptx / plain text) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.docparse = (function () {
  'use strict';

  var U = TV.util;
  var MAX_CHARS = 200000;
  var decoder = new TextDecoder('utf-8', { fatal: false });

  function decode(bytes) {
    return decoder.decode(bytes || new Uint8Array(0));
  }

  function entities(str) {
    return String(str || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(Number(d)); })
      .replace(/&amp;/g, '&');
  }

  function clip(text) {
    var s = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (s.length > MAX_CHARS) s = s.slice(0, MAX_CHARS) + '\n\n[… truncated]';
    return s;
  }

  function cellEscape(s) {
    return String(s || '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  }

  function mdTable(rows) {
    var width = rows.reduce(function (n, r) { return Math.max(n, r.length); }, 0);
    if (!width) return '';
    var lines = [];
    rows.forEach(function (row, i) {
      var cells = [];
      for (var c = 0; c < width; c++) cells.push(cellEscape(row[c]));
      lines.push('| ' + cells.join(' | ') + ' |');
      if (i === 0) {
        var sep = [];
        for (var k = 0; k < width; k++) sep.push('---');
        lines.push('| ' + sep.join(' | ') + ' |');
      }
    });
    return lines.join('\n');
  }

  /* ------------------------------- DOCX ------------------------------- */

  function runText(run) {
    var out = '';
    var re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    var m;
    while ((m = re.exec(run))) out += entities(m[1]);
    return out;
  }

  function docxParagraph(p) {
    var style = (/<w:pStyle[^>]*w:val="([^"]+)"/.exec(p) || [])[1] || '';
    var isList = /<w:numPr\b/.test(p);
    var text = '';
    var runRe = /<w:r\b[\s\S]*?<\/w:r>/g;
    var m;
    while ((m = runRe.exec(p))) {
      var run = m[0];
      var t = runText(run);
      var brk = /<w:br\b/.test(run) ? '\n' : '';
      if (!t) { text += brk; continue; }
      if (/<w:b\s*(\/>|w:val="(1|true)")/.test(run)) t = '**' + t + '**';
      if (/<w:i\s*(\/>|w:val="(1|true)")/.test(run) && !/\*\*/.test(t)) t = '*' + t + '*';
      text += t + brk;
    }
    text = text.replace(/\s+$/g, '').trim();
    if (!text) return '';

    var heading = /^Heading\s*(\d)$/i.exec(style);
    if (heading) return new Array(Number(heading[1]) + 1).join('#') + ' ' + text;
    if (/^Title$/i.test(style)) return '# ' + text;
    if (/^Subtitle$/i.test(style)) return '## ' + text;
    if (isList) return '- ' + text;
    return text;
  }

  function docxTable(tbl) {
    var rows = [];
    var rowRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
    var rm;
    while ((rm = rowRe.exec(tbl))) {
      var cells = [];
      var cellRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
      var cm;
      while ((cm = cellRe.exec(rm[0]))) {
        var parts = [];
        var pRe = /<w:p\b[\s\S]*?<\/w:p>/g;
        var pm;
        while ((pm = pRe.exec(cm[0]))) {
          var txt = runText(pm[0]).trim();
          if (txt) parts.push(txt);
        }
        cells.push(parts.join(' '));
      }
      if (cells.length) rows.push(cells);
    }
    return rows.length ? mdTable(rows) : '';
  }

  async function docx(bytes) {
    var files = await TV.unzip.read(bytes, ['word/document.xml']);
    var xml = decode(files['word/document.xml']);
    if (!xml) return '';
    var body = (/<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(xml) || [])[1] || xml;
    var out = [];
    var re = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
    var m;
    while ((m = re.exec(body))) {
      var chunk = m[0];
      var part = chunk.indexOf('<w:tbl') === 0 ? docxTable(chunk) : docxParagraph(chunk);
      if (!part) continue;
      var prev = out[out.length - 1];
      // keep consecutive bullets in one list block
      if (prev && prev.charAt(0) === '-' && part.charAt(0) === '-') {
        out[out.length - 1] = prev + '\n' + part;
      } else {
        out.push(part);
      }
    }
    return out.join('\n\n');
  }

  /* ------------------------------- XLSX ------------------------------- */

  function colIndex(ref) {
    var m = /^([A-Z]+)/i.exec(String(ref || ''));
    if (!m) return -1;
    var s = m[1].toUpperCase();
    var n = 0;
    for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
    return n - 1;
  }

  async function xlsx(bytes) {
    var all = await TV.unzip.read(bytes);
    var shared = [];
    var ss = decode(all['xl/sharedStrings.xml']);
    if (ss) {
      var siRe = /<si\b[\s\S]*?<\/si>/g;
      var sm;
      while ((sm = siRe.exec(ss))) {
        var texts = [];
        var tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        var tm;
        while ((tm = tRe.exec(sm[0]))) texts.push(entities(tm[1]));
        shared.push(texts.join(''));
      }
    }

    var sheets = Object.keys(all)
      .filter(function (n) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(n); })
      .sort(function (a, b) { return Number((a.match(/(\d+)/) || [0, 0])[1]) - Number((b.match(/(\d+)/) || [0, 0])[1]); });

    var out = [];
    for (var s = 0; s < sheets.length; s++) {
      var xml = decode(all[sheets[s]]);
      var rows = [];
      var rowRe = /<row\b[\s\S]*?<\/row>/g;
      var rm;
      while ((rm = rowRe.exec(xml))) {
        var cells = [];
        var cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
        var cm;
        while ((cm = cellRe.exec(rm[0]))) {
          var attrs = cm[1] || '';
          var inner = cm[2] || '';
          var ref = (/r="([A-Z]+\d+)"/i.exec(attrs) || [])[1] || '';
          var type = (/t="([^"]+)"/.exec(attrs) || [])[1] || '';
          var v = (/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
          var inline = (/<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner) || [])[1];
          var value = '';
          if (type === 's' && v != null) value = shared[Number(v)] || '';
          else if (type === 'inlineStr' && inline != null) value = entities(inline);
          else if (v != null) value = entities(v);
          var idx = colIndex(ref);
          if (idx < 0) idx = cells.length;
          cells[idx] = value;
        }
        if (cells.length && cells.some(function (c) { return String(c || '').trim(); })) rows.push(cells);
      }
      if (rows.length) {
        out.push('### Sheet ' + (s + 1) + '\n\n' + mdTable(rows));
      }
    }
    return out.join('\n\n');
  }

  /* ------------------------------- PPTX ------------------------------- */

  async function pptx(bytes) {
    var all = await TV.unzip.read(bytes);
    var slides = Object.keys(all)
      .filter(function (n) { return /^ppt\/slides\/slide\d+\.xml$/.test(n); })
      .sort(function (a, b) {
        return Number((a.match(/slide(\d+)/) || [0, 0])[1]) - Number((b.match(/slide(\d+)/) || [0, 0])[1]);
      });
    var out = [];
    slides.forEach(function (name, i) {
      var xml = decode(all[name]);
      var paras = [];
      var pRe = /<a:p\b[\s\S]*?<\/a:p>/g;
      var pm;
      while ((pm = pRe.exec(xml))) {
        var texts = [];
        var tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
        var tm;
        while ((tm = tRe.exec(pm[0]))) texts.push(entities(tm[1]));
        var line = texts.join('').trim();
        if (line) paras.push(line);
      }
      if (paras.length) {
        out.push('## Slide ' + (i + 1) + '\n\n' + paras.map(function (p) { return '- ' + p; }).join('\n'));
      }
    });
    return out.join('\n\n');
  }

  /* ------------------------------- entry ------------------------------- */

  var TEXT_EXT = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'html', 'htm', 'xml',
    'yml', 'yaml', 'log', 'ini', 'toml', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go',
    'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'sh', 'bash', 'sql', 'css', 'scss'];

  /**
   * Returns { format, text } for documents we can read, or null when there is
   * nothing useful to extract (images, pdf, unknown binaries).
   */
  async function extract(name, bytes) {
    var ext = U.extOf(name);
    try {
      if (ext === 'docx') {
        var d = await docx(bytes);
        return d ? { format: 'docx', text: clip(d) } : null;
      }
      if (ext === 'xlsx' || ext === 'xlsm') {
        var x = await xlsx(bytes);
        return x ? { format: 'xlsx', text: clip(x) } : null;
      }
      if (ext === 'pptx') {
        var p = await pptx(bytes);
        return p ? { format: 'pptx', text: clip(p) } : null;
      }
      if (TEXT_EXT.indexOf(ext) >= 0) {
        var t = decode(bytes);
        return t.trim() ? { format: ext, text: clip(t) } : null;
      }
    } catch (err) {
      return { format: ext, text: '', error: (err && err.message) || String(err) };
    }
    return null;
  }

  return { extract: extract, docx: docx, xlsx: xlsx, pptx: pptx, decode: decode };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.docparse;
