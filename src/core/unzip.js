/* ThreadVault — minimal ZIP reader (store + deflate), used to look inside OOXML files */
var TV = globalThis.TV || (globalThis.TV = {});

TV.unzip = (function () {
  'use strict';

  function u16(dv, p) { return dv.getUint16(p, true); }
  function u32(dv, p) { return dv.getUint32(p, true); }

  function parse(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0 && i > bytes.length - 66000; i--) {
      if (u32(dv, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');

    var count = u16(dv, eocd + 10);
    var cdOff = u32(dv, eocd + 16);
    var entries = [];
    var p = cdOff;

    for (var n = 0; n < count; n++) {
      if (u32(dv, p) !== 0x02014b50) break;
      var method = u16(dv, p + 10);
      var compSize = u32(dv, p + 20);
      var size = u32(dv, p + 24);
      var nameLen = u16(dv, p + 28);
      var extraLen = u16(dv, p + 30);
      var commentLen = u16(dv, p + 32);
      var localOff = u32(dv, p + 42);
      var name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
      entries.push({ name: name, method: method, compSize: compSize, size: size, offset: localOff });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('this browser cannot inflate zip entries');
    }
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    var buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function readEntry(bytes, entry, dv) {
    if (dv.getUint32(entry.offset, true) !== 0x04034b50) throw new Error('bad local header: ' + entry.name);
    var nameLen = dv.getUint16(entry.offset + 26, true);
    var extraLen = dv.getUint16(entry.offset + 28, true);
    var start = entry.offset + 30 + nameLen + extraLen;
    var raw = bytes.subarray(start, start + entry.compSize);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return inflateRaw(raw);
    throw new Error('unsupported compression method ' + entry.method);
  }

  function makeView(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Names only — enough to identify docx / xlsx / pptx without inflating anything. */
  async function names(bytes) {
    return parse(bytes).map(function (e) { return e.name; });
  }

  /**
   * Returns a map of requested entry names to Uint8Array. Without `wanted`
   * every entry is read (capped, to stay polite on huge archives).
   */
  async function read(bytes, wanted) {
    var entries = parse(bytes);
    var dv = makeView(bytes);
    var filter = null;
    if (wanted) {
      filter = Object.create(null);
      (Array.isArray(wanted) ? wanted : [wanted]).forEach(function (w) { filter[w] = true; });
    }
    var out = Object.create(null);
    var budget = 24 * 1024 * 1024;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.name.endsWith('/')) continue;
      if (filter && !filter[e.name]) continue;
      if (!filter && e.size > budget) continue;
      var data = await readEntry(bytes, e, dv);
      out[e.name] = data;
      budget -= data.length;
      if (budget <= 0) break;
    }
    return out;
  }

  return { names: names, read: read, parse: parse, inflateRaw: inflateRaw };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.unzip;
