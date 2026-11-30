/* ThreadVault — byte-level file type detection (never trust the label) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.filetype = (function () {
  'use strict';

  var MIME = {
    png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    pdf: 'application/pdf', zip: 'application/zip',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
    html: 'text/html', xml: 'application/xml', bin: 'application/octet-stream'
  };

  var KIND = {
    png: 'image', jpg: 'image', gif: 'image', webp: 'image',
    pdf: 'document', docx: 'document', xlsx: 'spreadsheet', pptx: 'presentation',
    doc: 'document', xls: 'spreadsheet', ppt: 'presentation', zip: 'archive'
  };

  function sig(bytes, pattern, offset) {
    var off = offset || 0;
    if (bytes.length < off + pattern.length) return false;
    for (var i = 0; i < pattern.length; i++) {
      if (bytes[off + i] !== pattern[i]) return false;
    }
    return true;
  }

  function looksBinary(bytes) {
    var head = bytes.subarray(0, Math.min(8192, bytes.length));
    var nul = 0;
    for (var i = 0; i < head.length; i++) {
      if (head[i] === 0) nul++;
    }
    return nul > 1;
  }

  function sniff(bytes) {
    if (!bytes || !bytes.length) return { ext: '', mime: MIME.bin, kind: 'empty', confident: false };
    if (sig(bytes, [0x89, 0x50, 0x4e, 0x47])) return { ext: 'png', mime: MIME.png, kind: 'image', confident: true };
    if (sig(bytes, [0xff, 0xd8, 0xff])) return { ext: 'jpg', mime: MIME.jpg, kind: 'image', confident: true };
    if (sig(bytes, [0x47, 0x49, 0x46, 0x38])) return { ext: 'gif', mime: MIME.gif, kind: 'image', confident: true };
    if (sig(bytes, [0x52, 0x49, 0x46, 0x46]) && sig(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
      return { ext: 'webp', mime: MIME.webp, kind: 'image', confident: true };
    }
    if (sig(bytes, [0x25, 0x50, 0x44, 0x46])) return { ext: 'pdf', mime: MIME.pdf, kind: 'document', confident: true };
    if (sig(bytes, [0xD0, 0xCF, 0x11, 0xE0])) {
      // legacy OLE2 container: .doc/.xls/.ppt — cannot tell them apart from bytes alone
      return { ext: 'doc', mime: MIME.doc, kind: 'document', confident: false };
    }
    if (sig(bytes, [0x50, 0x4b, 0x03, 0x04]) || sig(bytes, [0x50, 0x4b, 0x05, 0x06])) {
      return { ext: 'zip', mime: MIME.zip, kind: 'archive', confident: true };
    }
    if (looksBinary(bytes)) return { ext: 'bin', mime: MIME.bin, kind: 'binary', confident: false };

    var head = new TextDecoder().decode(bytes.subarray(0, Math.min(4096, bytes.length))).trim();
    if (!head) return { ext: 'txt', mime: MIME.txt, kind: 'text', confident: false };
    if (head[0] === '{' || head[0] === '[') {
      try { JSON.parse(new TextDecoder().decode(bytes)); return { ext: 'json', mime: MIME.json, kind: 'text', confident: true }; }
      catch (e) { /* not json */ }
    }
    if (/^<(!doctype html|html|\?xml)/i.test(head)) {
      return /^<\?xml/i.test(head)
        ? { ext: 'xml', mime: MIME.xml, kind: 'text', confident: false }
        : { ext: 'html', mime: MIME.html, kind: 'text', confident: false };
    }
    if (/^#{1,6}\s|^[-*]\s/m.test(head) && /\n/.test(head)) {
      return { ext: 'md', mime: MIME.md, kind: 'text', confident: false };
    }
    if (/^[^\n]*[,;\t][^\n]*(\n|$)/.test(head.split('\n')[0] + '\n') && /\n/.test(head)) {
      return { ext: 'csv', mime: MIME.csv, kind: 'text', confident: false };
    }
    return { ext: 'txt', mime: MIME.txt, kind: 'text', confident: false };
  }

  /** Refines a ZIP container into docx / xlsx / pptx by looking at its entries. */
  async function identifyZip(bytes) {
    try {
      var names = await TV.unzip.names(bytes);
      var has = function (prefix) {
        return names.some(function (n) { return n.indexOf(prefix) === 0; });
      };
      if (has('word/document.xml')) return { ext: 'docx', mime: MIME.docx, kind: 'document', confident: true };
      if (has('xl/workbook.xml') || has('xl/worksheets/')) return { ext: 'xlsx', mime: MIME.xlsx, kind: 'spreadsheet', confident: true };
      if (has('ppt/presentation.xml') || has('ppt/slides/')) return { ext: 'pptx', mime: MIME.pptx, kind: 'presentation', confident: true };
      if (names.indexOf('mimetype') >= 0) return { ext: 'zip', mime: MIME.zip, kind: 'archive', confident: false };
    } catch (e) {
      // not a readable zip after all
    }
    return { ext: 'zip', mime: MIME.zip, kind: 'archive', confident: true };
  }

  async function identify(bytes, name) {
    var d = sniff(bytes);
    if (d.ext === 'zip') d = await identifyZip(bytes);
    d.name = name || '';
    return d;
  }

  /** Swaps the extension when the bytes say something different from the name. */
  function reconcileName(name, detected) {
    var current = String(name || 'file');
    if (!detected || !detected.ext || detected.ext === 'bin') return current;
    var dot = current.lastIndexOf('.');
    var ext = dot > 0 ? current.slice(dot + 1).toLowerCase() : '';
    if (ext === detected.ext) return current;
    if (ext === 'jpeg' && detected.ext === 'jpg') return current;
    var base = dot > 0 ? current.slice(0, dot) : current;
    // A confident mismatch (png label, docx bytes) always wins.
    if (detected.confident || !ext) return base + '.' + detected.ext;
    return current;
  }

  return { sniff: sniff, identify: identify, identifyZip: identifyZip, reconcileName: reconcileName, MIME: MIME, KIND: KIND };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.filetype;
