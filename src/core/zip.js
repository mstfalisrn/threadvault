/* ThreadVault — minimal, dependency-free ZIP writer (store method, UTF-8 names) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.zip = (function () {
  'use strict';

  var TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new TextEncoder().encode(String(data == null ? '' : data));
  }

  function dosDateTime(d) {
    var dt = d instanceof Date && !isNaN(d.getTime()) ? d : new Date();
    var year = dt.getFullYear();
    if (year < 1980) year = 1980;
    if (year > 2107) year = 2107;
    var time = ((dt.getHours() & 0x1f) << 11) | ((dt.getMinutes() & 0x3f) << 5) | ((dt.getSeconds() >> 1) & 0x1f);
    var date = (((year - 1980) & 0x7f) << 9) | (((dt.getMonth() + 1) & 0x0f) << 5) | (dt.getDate() & 0x1f);
    return { time: time, date: date };
  }

  function normalizePath(p) {
    var s = String(p == null ? '' : p).replace(/\\/g, '/').replace(/^\/+/, '');
    s = s.replace(/\/{2,}/g, '/');
    var parts = [];
    s.split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') { parts.pop(); return; }
      parts.push(seg);
    });
    return parts.join('/');
  }

  function build(files, opts) {
    opts = opts || {};
    var now = opts.now instanceof Date ? opts.now : new Date();
    var encoder = new TextEncoder();

    var entries = [];
    var dirSet = Object.create(null);
    var used = Object.create(null);

    (files || []).forEach(function (f) {
      if (!f) return;
      var path = normalizePath(f.path);
      if (!path) return;
      if (used[path]) {
        var slash = path.lastIndexOf('/');
        var dir = slash >= 0 ? path.slice(0, slash + 1) : '';
        var base = slash >= 0 ? path.slice(slash + 1) : path;
        var dot = base.lastIndexOf('.');
        var stem = dot > 0 ? base.slice(0, dot) : base;
        var ext = dot > 0 ? base.slice(dot) : '';
        var n = 2;
        while (used[dir + stem + '-' + n + ext]) n++;
        path = dir + stem + '-' + n + ext;
      }
      used[path] = 1;

      var bytes = toBytes(f.data);
      entries.push({
        name: path,
        data: bytes,
        crc: crc32(bytes),
        size: bytes.length,
        mtime: f.mtime instanceof Date ? f.mtime : now,
        isDir: false
      });

      // register parent directories
      var segs = path.split('/');
      segs.pop();
      var acc = '';
      for (var i = 0; i < segs.length; i++) {
        acc += segs[i] + '/';
        if (!dirSet[acc]) dirSet[acc] = true;
      }
    });

    Object.keys(dirSet).sort().forEach(function (dir) {
      entries.push({
        name: dir,
        data: new Uint8Array(0),
        crc: 0,
        size: 0,
        mtime: now,
        isDir: true
      });
    });

    // directories first, then files, both alphabetically — stable and diff-friendly
    entries.sort(function (a, b) {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });

    var chunks = [];
    var offset = 0;
    var central = [];

    entries.forEach(function (e) {
      var nameBytes = encoder.encode(e.name);
      var dt = dosDateTime(e.mtime);
      var flags = 0x0800; // UTF-8 file names
      var method = 0;     // store

      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);          // version needed
      lv.setUint16(6, flags, true);
      lv.setUint16(8, method, true);
      lv.setUint16(10, dt.time, true);
      lv.setUint16(12, dt.date, true);
      lv.setUint32(14, e.crc, true);
      lv.setUint32(18, e.size, true);
      lv.setUint32(22, e.size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      chunks.push(local);
      if (e.size) chunks.push(e.data);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);          // version made by
      cv.setUint16(6, 20, true);          // version needed
      cv.setUint16(8, flags, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dt.time, true);
      cv.setUint16(14, dt.date, true);
      cv.setUint32(16, e.crc, true);
      cv.setUint32(20, e.size, true);
      cv.setUint32(24, e.size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);          // extra len
      cv.setUint16(32, 0, true);          // comment len
      cv.setUint16(34, 0, true);          // disk number
      cv.setUint16(36, 0, true);          // internal attrs
      cv.setUint32(38, e.isDir ? 0x10 : 0, true); // external attrs: directory bit
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + e.size;
    });

    var centralSize = central.reduce(function (n, c) { return n + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    if (entries.length > 0xffff) throw new Error('ZIP: too many entries (' + entries.length + ')');
    if (offset + centralSize + 22 > 0xffffffff) throw new Error('ZIP: archive exceeds 4 GB');

    var total = offset + centralSize + eocd.length;
    var out = new Uint8Array(total);
    var pos = 0;
    for (var i = 0; i < chunks.length; i++) {
      out.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    // local headers bytes are already counted in offset; the loop above wrote
    // local+data pairs but not the central directory (which lives in `central`).
    for (var j = 0; j < central.length; j++) {
      out.set(central[j], pos);
      pos += central[j].length;
    }
    out.set(eocd, pos);
    return out;
  }

  return { build: build, crc32: crc32, normalizePath: normalizePath };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.zip;
