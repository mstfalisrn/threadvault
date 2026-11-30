/* ThreadVault — side panel controller */
(function () {
  'use strict';

  var U = TV.util;
  var M = TV.model;
  var X = TV.exporters;

  var INJECT_FILES = [
    'src/core/util.js',
    'src/core/model.js',
    'src/core/unzip.js',
    'src/core/filetype.js',
    'src/core/docparse.js',
    'src/adapters/chatgpt.js',
    'src/adapters/claude.js',
    'src/adapters/gemini.js',
    'src/adapters/index.js',
    'src/core/transfer.js',
    'src/content/collector.js'
  ];

  var SUPPORTED = /^https:\/\/(chatgpt\.com|chat\.openai\.com|claude\.ai|gemini\.google\.com)\//i;
  var MAX_BYTES = 20 * 1024 * 1024;

  var state = {
    tab: null,
    site: null,
    label: null,
    method: null,
    conversations: [],
    selected: Object.create(null),
    busy: false,
    cancel: false,
    jobSeq: 0,
    jobId: null
  };

  var el = {};
  ['siteLine', 'refreshBtn', 'unsupported', 'errorBox', 'errTitle', 'errBody', 'retryBtn',
    'main', 'search', 'countBadge', 'since', 'limit', 'clearFilters', 'selectAll', 'listNote',
    'list', 'fmtMd', 'fmtHtml', 'fmtJson', 'withAttachments', 'withIndex', 'askSaveAs',
    'exportBtn', 'cancelBtn', 'progressWrap', 'bar', 'progressText', 'log', 'optStitch',
    'captureBtn', 'captureState'
  ].forEach(function (id) { el[id] = document.getElementById(id); });

  /* ------------------------------- helpers ------------------------------- */

  function log(message, kind) {
    var li = document.createElement('li');
    if (kind) li.className = kind;
    var tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    var body = document.createElement('span');
    body.textContent = message;
    li.appendChild(tag);
    li.appendChild(body);
    el.log.appendChild(li);
    el.log.scrollTop = el.log.scrollHeight;
  }

  function clearLog() { el.log.textContent = ''; }

  function showError(title, body) {
    el.errTitle.textContent = title;
    el.errBody.textContent = body || '';
    el.errorBox.classList.remove('hidden');
    el.main.classList.add('hidden');
    el.unsupported.classList.add('hidden');
  }

  function setBusy(busy) {
    state.busy = busy;
    el.exportBtn.disabled = busy || !selectedCount();
    el.refreshBtn.disabled = busy;
    el.cancelBtn.classList.toggle('hidden', !busy);
    el.progressWrap.classList.toggle('hidden', !busy);
  }

  function setProgress(ratio, text) {
    el.bar.style.width = Math.max(0, Math.min(100, ratio * 100)).toFixed(1) + '%';
    if (text) el.progressText.textContent = text;
  }

  async function activeTab() {
    var win = await chrome.windows.getLastFocused({ populate: false });
    var tabs = await chrome.tabs.query({ windowId: win.id });
    var active = tabs.filter(function (t) { return t.active; })[0] || null;

    if (active && SUPPORTED.test(active.url || '')) return active;

    // The panel can be opened as a tab (or focus can sit on an extension page);
    // fall back to the most recently used supported tab in this window.
    var candidates = tabs.filter(function (t) { return SUPPORTED.test(t.url || ''); });
    candidates.sort(function (a, b) { return (b.lastAccessed || 0) - (a.lastAccessed || 0); });
    return candidates[0] || active || null;
  }

  async function inject(tabId) {
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: INJECT_FILES });
  }

  function send(tabId, msg) {
    return chrome.tabs.sendMessage(tabId, msg);
  }

  function selectedIds() {
    return state.conversations.filter(function (c) { return state.selected[c.id]; });
  }

  function selectedCount() {
    return Object.keys(state.selected).filter(function (k) { return state.selected[k]; }).length;
  }

  function updateCount() {
    var n = selectedCount();
    el.countBadge.textContent = n + '/' + state.conversations.length;
    el.exportBtn.disabled = state.busy || n === 0;
    el.exportBtn.textContent = n ? 'Export ' + n + ' selected' : 'Export selected';
  }

  /* -------------------------------- list -------------------------------- */

  function renderList() {
    var q = (el.search.value || '').toLowerCase().trim();
    var items = state.conversations.filter(function (c) {
      return !q || (c.title || '').toLowerCase().indexOf(q) >= 0;
    });

    el.list.textContent = '';
    if (!items.length) {
      var empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = state.conversations.length
        ? 'No conversation matches that filter.'
        : 'No conversations found. Open the history sidebar and refresh.';
      el.list.appendChild(empty);
      return;
    }

    items.forEach(function (c) {
      var li = document.createElement('li');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!state.selected[c.id];
      cb.addEventListener('change', function () {
        state.selected[c.id] = cb.checked;
        updateCount();
      });

      var meta = document.createElement('div');
      meta.className = 'meta';
      var title = document.createElement('span');
      title.className = 'title';
      title.textContent = c.title || c.id;
      var sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = [c.dateLabel || (c.updatedAt ? U.fmtDateTime(c.updatedAt) : ''),
        c.messages ? c.messages + ' msgs' : ''].filter(Boolean).join(' · ') || c.id;
      meta.appendChild(title);
      meta.appendChild(sub);

      li.appendChild(cb);
      li.appendChild(meta);
      li.addEventListener('click', function (ev) {
        if (ev.target === cb) return;
        cb.checked = !cb.checked;
        state.selected[c.id] = cb.checked;
        updateCount();
      });
      el.list.appendChild(li);
    });
  }

  async function loadList() {
    if (!state.tab || !state.site) return;
    el.refreshBtn.classList.add('spin');
    el.listNote.textContent = 'loading…';

    try {
      var limit = Math.max(1, Math.min(500, Number(el.limit.value) || 50));
      var since = el.since.value ? new Date(el.since.value + 'T00:00:00').toISOString() : null;
      var res = await send(state.tab.id, {
        type: 'TV_LIST',
        site: state.site,
        limit: limit,
        since: since,
        jobId: nextJobId()
      });

      if (!res || !res.ok) throw new Error((res && res.error) || 'list request failed');

      state.method = res.data.method;
      state.label = res.data.label;
      state.conversations = res.data.conversations.map(function (c) {
        return Object.assign({}, c, {
          dateLabel: c.updatedAt ? U.fmtDate(c.updatedAt) : ''
        });
      });

      // keep only still-valid selections
      var valid = Object.create(null);
      state.conversations.forEach(function (c) { if (state.selected[c.id]) valid[c.id] = true; });
      state.selected = valid;

      renderList();
      updateCount();
      el.listNote.textContent = (state.method === 'dom' ? 'from page' : 'from account') +
        ' · ' + state.conversations.length + ' found';
      el.refreshBtn.classList.remove('spin');
    } catch (err) {
      el.refreshBtn.classList.remove('spin');
      el.listNote.textContent = '';
      showError('Could not read conversations', err.message +
        ' — make sure you are signed in and the page has finished loading.');
    }
  }

  /* ------------------------------- export ------------------------------- */

  function nextJobId() {
    state.jobSeq += 1;
    return 'job-' + Date.now() + '-' + state.jobSeq;
  }

  function waitForTab(tabId, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error('page load timed out'));
      }, timeoutMs || 30000);

      function listener(id, info) {
        if (id !== tabId || info.status !== 'complete') return;
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }

      chrome.tabs.onUpdated.addListener(listener);

      // The tab may already have finished loading before we attached the listener.
      chrome.tabs.get(tabId).then(function (tab) {
        if (tab && tab.status === 'complete' && !done) {
          done = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }).catch(function () { /* tab already gone */ });
    });
  }

  /**
   * Harvest a conversation in a throwaway tab. Used for Gemini (no history
   * API) and for any site whose file cards only exist once the page has
   * actually rendered the messages.
   */
  async function exportInBackgroundTab(conv, opts) {
    var tab = await chrome.tabs.create({ url: conv.url, active: false });
    try {
      await waitForTab(tab.id, 45000);
      await inject(tab.id);

      // SPA settle: wait until the transcript is actually in the DOM
      var ping = null;
      for (var i = 0; i < 40; i++) {
        await U.sleep(500);
        try {
          ping = await send(tab.id, { type: 'TV_PING' });
        } catch (e) { ping = null; }
        if (ping && ping.ok && ping.domMessages > 0) break;
      }

      var res = await send(tab.id, {
        type: 'TV_EXPORT',
        site: opts.site || state.site,
        id: conv.id,
        includeAttachments: opts.attachments,
        maxBytes: MAX_BYTES,
        forceDom: !!opts.forceDom,
        jobId: opts.jobId
      });
      if (!res || !res.ok) throw new Error((res && res.error) || 'export failed');
      return res.data;
    } finally {
      try { await chrome.tabs.remove(tab.id); } catch (e) { /* ignore */ }
    }
  }

  /**
   * Only worth retrying in a tab of our own when the page never rendered the
   * transcript (pageFacts.messages === 0). If messages were rendered and the
   * cards are still absent, a second tab would not help.
   */
  function needsDomRetry(data) {
    var facts = data && data.meta && data.meta.pageFacts;
    if (facts && facts.messages > 0) return false;
    return (data.warnings || []).some(function (w) {
      return String(w).indexOf('Not found on the page') >= 0;
    });
  }

  async function exportInCurrentTab(conv, opts) {
    var res = await send(state.tab.id, {
      type: 'TV_EXPORT',
      site: state.site,
      id: conv.id,
      includeAttachments: opts.attachments,
      maxBytes: MAX_BYTES,
      jobId: opts.jobId
    });
    if (!res || !res.ok) throw new Error((res && res.error) || 'export failed');
    var data = res.data;
    if (data.id && conv.id && data.id !== conv.id) {
      throw new Error('page shows conversation ' + data.id + ' instead of ' + conv.id);
    }
    return data;
  }

  function b64Blob(b64, mime) {
    var bin = atob(b64);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime || 'image/png' });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(',')[1] || ''); };
      reader.onerror = function () { reject(reader.error || new Error('read failed')); };
      reader.readAsDataURL(blob);
    });
  }

  async function mergeImages(list) {
    try {
      var bitmaps = [];
      for (var i = 0; i < list.length; i++) {
        bitmaps.push(await createImageBitmap(b64Blob(list[i].dataBase64, list[i].mime || 'image/png')));
      }
      var w = 0;
      var h = 0;
      bitmaps.forEach(function (b) { w = Math.max(w, b.width); h += b.height; });
      if (!w || !h) return null;
      if (h > 32000 || w * h > 250e6) return null; // canvas limits

      var canvas = new OffscreenCanvas(w, h);
      var ctx = canvas.getContext('2d');
      var y = 0;
      bitmaps.forEach(function (b) { ctx.drawImage(b, 0, y); y += b.height; b.close(); });

      var blob = await canvas.convertToBlob({ type: 'image/png' });
      return { dataBase64: await blobToBase64(blob), width: w, height: h };
    } catch (e) {
      return null;
    }
  }

  function bandsOf(profile, threshold, minSize) {
    var out = [];
    var start = -1;
    for (var i = 0; i < profile.length; i++) {
      var filled = profile[i] > threshold;
      if (filled && start < 0) start = i;
      else if (!filled && start >= 0) {
        if (i - start >= minSize) out.push([start, i]);
        start = -1;
      }
    }
    if (start >= 0 && profile.length - start >= minSize) out.push([start, profile.length]);
    return out;
  }

  /**
   * Contact sheets: a document rendered as a grid of small page cards. Re-lay
   * the cells into a single column so the pages read as one continuous strip.
   */
  async function ungridImage(blobLike) {
    var bmp;
    try {
      bmp = await createImageBitmap(b64Blob(blobLike.dataBase64, blobLike.mime || 'image/png'));
    } catch (e) {
      return null;
    }

    var w = bmp.width;
    var h = bmp.height;
    if (w < 600 || h < 1200) { bmp.close(); return null; }

    try {
      var canvas = new OffscreenCanvas(w, h);
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      bmp.close();

      var px = ctx.getImageData(0, 0, w, h).data;

      // Columns/rows that are flat (a gutter) have a near-zero deviation;
      // page cards carry text and therefore a high one. This works whether
      // the sheet sits on grey or on white.
      var colSum = new Float64Array(w);
      var colSumSq = new Float64Array(w);
      var rowSum = new Float64Array(h);
      var rowSumSq = new Float64Array(h);
      var lum, x, y, i;

      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = (y * w + x) * 4;
          lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          colSum[x] += lum;
          colSumSq[x] += lum * lum;
          rowSum[y] += lum;
          rowSumSq[y] += lum * lum;
        }
      }

      var colStd = new Float32Array(w);
      var rowStd = new Float32Array(h);
      for (x = 0; x < w; x++) {
        var cm = colSum[x] / h;
        colStd[x] = Math.sqrt(Math.max(0, colSumSq[x] / h - cm * cm));
      }
      for (y = 0; y < h; y++) {
        var rm = rowSum[y] / w;
        rowStd[y] = Math.sqrt(Math.max(0, rowSumSq[y] / w - rm * rm));
      }

      var rows = bandsOf(rowStd, 4, 100);
      var cols = bandsOf(colStd, 4, 100);
      if (rows.length < 2 || cols.length < 2) return null; // not a grid
      if (rows.length * cols.length < 4) return null;

      // every column must be the same width, otherwise it is not a contact sheet
      var w0 = cols[0][1] - cols[0][0];
      for (var ci2 = 1; ci2 < cols.length; ci2++) {
        if (Math.abs((cols[ci2][1] - cols[ci2][0]) - w0) > 2) return null;
      }

      var cells = [];
      var cellW = 0;
      rows.forEach(function (r) {
        cols.forEach(function (c) {
          var cw = c[1] - c[0];
          var ch = r[1] - r[0];
          if (cw < 100 || ch < 100) return;
          cellW = Math.max(cellW, cw);
          cells.push([c[0], r[0], cw, ch]);
        });
      });
      if (cells.length < 4) return null;

      var total = cells.reduce(function (sum, c) { return sum + c[3]; }, 0);
      if (total > 32000 || cellW * total > 250e6) return null;

      var out = new OffscreenCanvas(cellW, total);
      var octx = out.getContext('2d');
      var ty = 0;
      cells.forEach(function (c) {
        octx.drawImage(canvas, c[0], c[1], c[2], c[3], Math.round((cellW - c[2]) / 2), ty, c[2], c[3]);
        ty += c[3];
      });

      var outBlob = await out.convertToBlob({ type: 'image/png' });
      return {
        dataBase64: await blobToBase64(outBlob),
        width: cellW,
        height: total,
        rows: rows.length,
        cols: cols.length
      };
    } catch (e) {
      ungridImage.lastError = String((e && e.stack) || e);
      return null;
    }
  }

  /**
   * A long screenshot is often delivered as `name-1.png`, `name-2.png`, …
   * Stitch a complete set back into one tall image so the archive holds one
   * file per screenshot instead of four slices.
   */
  async function stitchConversation(conv) {
    var groups = Object.create(null);

    (conv.messages || []).forEach(function (m) {
      (m.attachments || []).forEach(function (a) {
        if (!a.dataBase64) return;
        var hit = /^(.*?)-(\d+)\.(png|jpe?g|webp)$/i.exec(String(a.name || ''));
        if (!hit) return;
        (groups[hit[1]] = groups[hit[1]] || []).push({ a: a, idx: parseInt(hit[2], 10) });
      });
    });

    var keys = Object.keys(groups);
    for (var k = 0; k < keys.length; k++) {
      var g = groups[keys[k]].sort(function (x, y) { return x.idx - y.idx; });
      if (g.length < 2) continue;

      var consecutive = true;
      for (var i = 0; i < g.length; i++) if (g[i].idx !== i + 1) consecutive = false;
      if (!consecutive) continue;

      var merged = await mergeImages(g.map(function (x) { return x.a; }));
      if (!merged) continue;

      var unfolded = await ungridImage({ dataBase64: merged.dataBase64, mime: 'image/png' });
      if (unfolded) {
        merged = { dataBase64: unfolded.dataBase64, width: unfolded.width, height: unfolded.height,
          grid: unfolded.rows + 'x' + unfolded.cols };
      }

      var base = keys[k];
      var first = g[0].a;
      first.dataBase64 = merged.dataBase64;
      first.mime = 'image/png';
      first.name = base + '.png';
      first.note = (first.note ? first.note + '; ' : '') +
        'stitched from ' + g.length + ' slices (' + merged.width + 'x' + merged.height + ')' +
        (merged.grid ? ', contact sheet ' + merged.grid + ' re-laid into one column' : '');

      var mergedPath = 'attachments/' + U.sanitizeFilename(base + '.png', 'image.png');
      for (var j = 1; j < g.length; j++) {
        g[j].a.mergedInto = true;
        g[j].a.path = mergedPath;
        g[j].a.name = base + '.png';
      }
    }
  }

  /**
   * A conversation often carries the real document source: `cat > file.md <<'EOF'`
   * blocks. Collect them per path so the archive keeps readable text instead of
   * only a low-resolution preview image.
   */
  function extractDocuments(conv) {
    var docs = Object.create(null);
    var order = 0;

    (conv.messages || []).forEach(function (m) {
      var text = m.text || '';
      var re = /cat\s*(>>?)\s*(\/[\w./-]+\.(?:md|txt|json|csv))\s*<<\s*'?(\w+)'?\n([\s\S]*?)\n\3\b/g;
      var hit;
      while ((hit = re.exec(text))) {
        var append = hit[1] === '>>';
        var path = hit[2];
        if (!docs[path]) docs[path] = { parts: [], order: order++ };
        if (append && docs[path].parts.length) docs[path].parts.push(hit[4]);
        else docs[path].parts = [hit[4]];
      }
    });

    var out = [];
    Object.keys(docs).forEach(function (path) {
      var body = docs[path].parts.join('\n\n');
      if (body.length < 1200) return; // too small to be a document
      out.push({ path: path, name: path.split('/').pop(), text: body, order: docs[path].order });
    });
    return out.sort(function (a, b) { return a.order - b.order; });
  }

  async function buildArchive(convs, opts) {
    if (opts.stitch !== false) {
      for (var si = 0; si < convs.length; si++) {
        try { await stitchConversation(convs[si]); } catch (e) { /* keep slices */ }
      }
    }

    var exportedAt = new Date();
    var files = [];
    var indexEntries = [];
    var manifest = [];

    convs.forEach(function (rawConv, i) {
      var conv = M.finalize(rawConv);
      var dir = 'conversations/' + String(i + 1).padStart(2, '0') + '-' + U.slugify(conv.title, 60);
      var attUsed = Object.create(null);
      var attachmentCount = 0;
      var mergedSlices = 0;

      conv.messages.forEach(function (m) {
        (m.attachments || []).forEach(function (a) {
          if (a.mergedInto) { mergedSlices++; return; } // represented by the stitched image
          var base = U.sanitizeFilename(a.name || ('attachment-' + (attachmentCount + 1)), 'attachment');
          var rel = U.uniquePath(attUsed, 'attachments/' + base);
          a.path = rel;
          attachmentCount++;
          if (a.dataBase64) {
            files.push({
              path: dir + '/' + rel,
              data: U.base64ToBytes(a.dataBase64),
              mtime: exportedAt
            });
          }
        });
      });

      extractDocuments(conv).forEach(function (doc) {
        files.push({
          path: dir + '/documents/' + U.sanitizeFilename(doc.name, 'document.md'),
          data: doc.text,
          mtime: exportedAt
        });
        if (!conv.meta) conv.meta = {};
        conv.meta.documents = (conv.meta.documents || []).concat([doc.name + ' (' + doc.text.length + ' chars)']);
      });

      if (opts.markdown) {
        files.push({ path: dir + '/conversation.md', data: X.markdown(conv, { exportedAt: exportedAt }), mtime: exportedAt });
      }
      if (opts.html) {
        files.push({ path: dir + '/conversation.html', data: X.html(conv, { exportedAt: exportedAt }), mtime: exportedAt });
      }
      if (opts.json) {
        files.push({ path: dir + '/conversation.json', data: X.json(conv, { exportedAt: exportedAt }), mtime: exportedAt });
      }

      // Only when something could not be resolved: a structural digest of the
      // provider payload so the missing files can be tracked down.
      if (conv.meta && conv.meta.apiProbe && (conv.warnings || []).length) {
        files.push({
          path: dir + '/_debug/api-probe.json',
          data: JSON.stringify(conv.meta.apiProbe, null, 2),
          mtime: exportedAt
        });
      }

      var stats = M.stats(conv);
      stats.attachments = attachmentCount; // files actually written, not the raw list
      if (!conv.meta) conv.meta = {};
      conv.meta.attachmentFiles = attachmentCount;
      indexEntries.push({
        dir: dir,
        title: conv.title,
        source: conv.source,
        dateLabel: conv.createdAt ? U.fmtDate(conv.createdAt) : '',
        messages: stats.messages,
        attachments: attachmentCount
      });
      manifest.push({
        dir: dir,
        id: conv.id,
        title: conv.title,
        source: conv.source,
        url: conv.url,
        model: conv.model,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        stats: stats,
        attachmentFiles: attachmentCount,
        stitchedImages: (conv.messages || []).reduce(function (n, m) {
          return n + (m.attachments || []).filter(function (a) {
            return (a.note || '').indexOf('stitched from') >= 0;
          }).length;
        }, 0),
        mergedSlices: mergedSlices,
        warnings: conv.warnings
      });
    });

    var stamp = U.fmtStamp(exportedAt);

    if (opts.index) {
      files.push({ path: 'index.html', data: X.indexHtml(indexEntries, { stamp: stamp }), mtime: exportedAt });
      files.push({ path: 'README.txt', data: X.readme(indexEntries, { exportedAt: exportedAt }), mtime: exportedAt });
      files.push({
        path: 'CONTINUE_PROMPT.md',
        data: X.continuePrompt(indexEntries, { dateLabel: U.fmtDate(exportedAt), stamp: stamp }),
        mtime: exportedAt
      });
    }

    files.push({
      path: 'export.json',
      data: JSON.stringify({
        schema: 'threadvault.export/1',
        generator: 'ThreadVault ' + (function () { try { return chrome.runtime.getManifest().version; } catch (e) { return '1.4.0'; } })(),
        exportedAt: exportedAt.toISOString(),
        options: {
          markdown: !!opts.markdown,
          html: !!opts.html,
          json: !!opts.json,
          attachments: !!opts.attachments
        },
        conversations: manifest
      }, null, 2),
      mtime: exportedAt
    });

    return {
      bytes: TV.zip.build(files),
      fileCount: files.length,
      stamp: stamp,
      conversationCount: convs.length
    };
  }

  async function downloadZip(bytes, filename) {
    var blob = new Blob([bytes], { type: 'application/zip' });
    var url = URL.createObjectURL(blob);
    var id = await chrome.downloads.download({
      url: url,
      filename: filename,
      saveAs: !!(el.askSaveAs && el.askSaveAs.checked)
    });
    setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
    return id;
  }

  async function runExport() {
    var convs = selectedIds();
    if (!convs.length) return;

    var opts = {
      markdown: el.fmtMd.checked,
      html: el.fmtHtml.checked,
      json: el.fmtJson.checked,
      attachments: el.withAttachments.checked,
      index: el.withIndex.checked
    };

    if (!opts.markdown && !opts.html && !opts.json) {
      log('Pick at least one format.', 'err');
      return;
    }

    clearLog();
    state.cancel = false;
    setBusy(true);
    setProgress(0, 'Starting…');

    var done = [];
    var failed = [];
    var useTabs = state.site === 'gemini';

    for (var i = 0; i < convs.length; i++) {
      if (state.cancel) { log('Cancelled by user.', 'err'); break; }
      var conv = convs[i];
      var jobId = nextJobId();
      state.jobId = jobId;
      setProgress(i / convs.length, 'Fetching ' + (i + 1) + '/' + convs.length + ' — ' + U.truncate(conv.title, 60));

      try {
        var data = useTabs
          ? await exportInBackgroundTab(conv, { attachments: opts.attachments, jobId: jobId, forceDom: true })
          : await exportInCurrentTab(conv, { attachments: opts.attachments, jobId: jobId });

        // ChatGPT's generated-file cards only exist after the page renders the
        // transcript. If they were missing, redo this conversation in a tab we
        // control and wait for it.
        if (!useTabs && needsDomRetry(data)) {
          log('File cards were not rendered — retrying in a background tab…');
          try {
            var retry = await exportInBackgroundTab(conv, {
              attachments: opts.attachments,
              jobId: jobId,
              site: state.site,
              forceDom: false
            });
            var recovered = (retry.meta && retry.meta.recoveredFiles) || 0;
            if (!needsDomRetry(retry) || recovered > 0) data = retry;
          } catch (e) {
            log('Background retry failed: ' + e.message, 'err');
          }
        }

        if (conv.title && conv.title !== 'Untitled conversation') data.title = conv.title;

        var stats = M.stats(M.finalize(data));
        var warns = (data.warnings || []).length;
        log('✓ ' + U.truncate(data.title, 46) + ' · ' + stats.messages + ' msgs · ' +
          ((data.meta && data.meta.attachmentFiles) || stats.attachments) + ' files' +
          (warns ? ' · ' + warns + ' note(s)' : ''), 'ok');
        done.push(data);
      } catch (err) {
        log('✗ ' + U.truncate(conv.title, 46) + ' — ' + err.message, 'err');
        failed.push({ title: conv.title, error: err.message });
      }

      if (!useTabs) await U.sleep(250);
    }

    if (!done.length) {
      setBusy(false);
      setProgress(0, 'Nothing exported.');
      log('No conversation could be exported.', 'err');
      return;
    }

    setProgress(0.98, 'Packing ' + done.length + ' conversation(s)…');
    await U.sleep(40);

    var archive;
    try {
      archive = await buildArchive(done, opts);
    } catch (err) {
      setBusy(false);
      log('Packaging failed: ' + err.message, 'err');
      return;
    }

    var name = 'threadvault-' + (state.site || 'export') + '-' + archive.stamp + '.zip';
    try {
      await downloadZip(archive.bytes, name);
      setProgress(1, 'Done — ' + archive.conversationCount + ' conversation(s), ' +
        (archive.bytes.length / 1048576).toFixed(1) + ' MB');
      log('Saved ' + name + ' (' + archive.fileCount + ' files, ' +
        (archive.bytes.length / 1048576).toFixed(1) + ' MB)', 'ok');
      if (failed.length) log(failed.length + ' conversation(s) skipped.', 'err');
    } catch (err) {
      log('Download failed: ' + err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  /* -------------------------------- wiring -------------------------------- */

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg || msg.type !== 'TV_PROGRESS') return;
    if (msg.jobId && state.jobId && msg.jobId !== state.jobId) return;
    if (msg.phase === 'attachments' && msg.total) {
      el.progressText.textContent = 'File ' + msg.done + '/' + msg.total + ' — ' + U.truncate(msg.name || '', 40);
    } else if (msg.phase === 'prepare') {
      el.progressText.textContent = 'Loading conversation history' +
        (msg.loadedTurns ? ' (' + msg.loadedTurns + ' turns)' : '') + '…';
    } else if (msg.warning) {
      log(msg.warning, 'err');
    }
  });

  function filenameFromDisposition(value) {
    if (!value) return '';
    var star = /filename\*=UTF-8''([^;]+)/i.exec(value);
    if (star) {
      try { return decodeURIComponent(star[1].replace(/["']/g, '').trim()); } catch (e) { /* ignore */ }
    }
    var plain = /filename="?([^";]+)"?/i.exec(value);
    return plain ? plain[1].trim() : '';
  }

  async function saveCaptured(msg) {
    var url = msg && msg.url;
    if (!url) return;
    try {
      var res = await fetch(url, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var blob = await res.blob();
      if (!blob.size) throw new Error('empty response');
      var name = filenameFromDisposition(res.headers.get('content-disposition')) ||
        (msg.filename ? msg.filename.split(/[\\/]/).pop() : '') || 'captured-file';
      var objUrl = URL.createObjectURL(blob);
      await chrome.downloads.download({ url: objUrl, filename: name, saveAs: false });
      setTimeout(function () { URL.revokeObjectURL(objUrl); }, 120000);
      log('Captured ' + name + ' (' + U.bytesHuman(blob.size) + ')', 'ok');
    } catch (err) {
      log('Capture failed: ' + err.message + ' — trying the raw URL', 'err');
      try {
        await chrome.downloads.download({ url: url, saveAs: false });
      } catch (err2) {
        log('Direct download also failed: ' + err2.message, 'err');
      }
    }
  }

  var captureTimer = null;
  async function armManualCapture() {
    try {
      await chrome.runtime.sendMessage({ type: 'TV_ARM_CAPTURE', mode: 'any', timeoutMs: 60000 });
      log('Capture armed — click a file card in the chat.', 'ok');
      var left = 60;
      el.captureState.textContent = 'listening… ' + left + 's';
      clearInterval(captureTimer);
      captureTimer = setInterval(function () {
        left--;
        el.captureState.textContent = left > 0 ? 'listening… ' + left + 's' : '';
        if (left <= 0) clearInterval(captureTimer);
      }, 1000);
    } catch (err) {
      log('Could not arm capture: ' + err.message, 'err');
    }
  }

  el.captureBtn.addEventListener('click', armManualCapture);
  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === 'TV_CAPTURED_ANY') saveCaptured(msg);
  });

  el.refreshBtn.addEventListener('click', function () {
    if (!state.busy) init();
  });

  el.retryBtn.addEventListener('click', function () { init(); });

  el.search.addEventListener('input', renderList);

  el.since.addEventListener('change', function () { if (!state.busy) loadList(); });
  el.limit.addEventListener('change', function () { if (!state.busy) loadList(); });

  el.clearFilters.addEventListener('click', function () {
    el.search.value = '';
    el.since.value = '';
    renderList();
    if (!state.busy) loadList();
  });

  el.selectAll.addEventListener('change', function () {
    var q = (el.search.value || '').toLowerCase().trim();
    state.conversations.forEach(function (c) {
      if (q && (c.title || '').toLowerCase().indexOf(q) < 0) return;
      state.selected[c.id] = el.selectAll.checked;
    });
    renderList();
    updateCount();
  });

  el.exportBtn.addEventListener('click', function () { if (!state.busy) runExport(); });

  el.cancelBtn.addEventListener('click', function () {
    state.cancel = true;
    el.cancelBtn.disabled = true;
    setTimeout(function () { el.cancelBtn.disabled = false; }, 1500);
  });

  async function init() {
    el.errorBox.classList.add('hidden');
    try {
      state.tab = await activeTab();
      if (!state.tab || !SUPPORTED.test(state.tab.url || '')) {
        el.main.classList.add('hidden');
        el.unsupported.classList.remove('hidden');
        el.siteLine.textContent = 'Waiting for a supported tab';
        state.site = null;
        return;
      }

      el.unsupported.classList.add('hidden');
      el.main.classList.remove('hidden');
      el.siteLine.textContent = 'Connecting…';

      await inject(state.tab.id);
      var ping = await send(state.tab.id, { type: 'TV_PING' });

      if (!ping || !ping.ok || !ping.site) {
        showError('Unsupported page', 'This page does not expose a supported chat interface.');
        return;
      }

      state.site = ping.site;
      state.label = ping.label;
      el.siteLine.textContent = ping.label + ' · ' + (ping.title || '').slice(0, 60);

      await loadList();
    } catch (err) {
      showError('Cannot read this tab', (err && err.message) || String(err) +
        ' — reload the page and try again.');
    }
  }

  var refreshTimer = null;
  function scheduleRefresh() {
    if (state.busy) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () { init(); }, 600);
  }

  chrome.tabs.onActivated.addListener(scheduleRefresh);
  chrome.tabs.onUpdated.addListener(function (tabId, info) {
    if (info.status === 'complete' || info.url) scheduleRefresh();
  });

  chrome.storage.local.get({ limit: 50 }).then(function (stored) {
    el.limit.value = stored.limit;
  }).catch(function () { /* ignore */ });

  el.limit.addEventListener('change', function () {
    chrome.storage.local.set({ limit: Number(el.limit.value) || 50 }).catch(function () {});
  });

  // Test seam: lets the e2e harness inspect the archive builder directly.
  globalThis.__TV_PANEL__ = { buildArchive: buildArchive, stitch: stitchConversation, ungrid: ungridImage, documents: extractDocuments, state: state, utils: U };

  init();
})();
