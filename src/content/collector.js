/* ThreadVault — page-side collector (injected on demand into the active tab) */
(function () {
  'use strict';

  if (globalThis.__TV_COLLECTOR__) return;
  globalThis.__TV_COLLECTOR__ = true;

  var U = TV.util;
  var M = TV.model;

  function site() {
    var a = TV.adapters.pick(window.location);
    return a ? a.name : null;
  }

  function progress(jobId, payload) {
    if (!jobId) return;
    try {
      chrome.runtime.sendMessage(Object.assign({ type: 'TV_PROGRESS', jobId: jobId }, payload));
    } catch (e) { /* panel may be closed */ }
  }

  async function handleList(msg) {
    var adapter = TV.adapters.pick(window.location) || TV.adapters.byName(msg.site);
    if (!adapter) throw new Error('This page is not a supported chat site.');

    var limit = msg.limit || 50;
    var since = msg.since || null;
    var list = [];
    var method = 'api';

    if (adapter.listConversations) {
      try {
        list = await adapter.listConversations({
          limit: limit,
          since: since,
          onProgress: function (p) { progress(msg.jobId, { phase: 'list', listed: p.listed }); }
        });
      } catch (err) {
        method = 'dom';
        list = [];
        progress(msg.jobId, { phase: 'list', warning: 'API list failed: ' + err.message + ' — falling back to sidebar.' });
      }
    } else {
      method = 'dom';
    }

    if (!list.length && adapter.listFromDom) {
      method = 'dom';
      if (adapter.ensureSidebar) {
        try { await adapter.ensureSidebar(document); } catch (e) { /* ignore */ }
      }
      list = adapter.listFromDom(document);
    }

    return {
      site: adapter.name,
      label: adapter.label,
      method: method,
      conversations: list.slice(0, limit)
    };
  }

  function armCapture(name, timeoutMs) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(value) {
        if (settled) return;
        settled = true;
        chrome.runtime.onMessage.removeListener(onMessage);
        resolve(value);
      }
      function onMessage(m) {
        if (m && m.type === 'TV_CAPTURED' && m.name === name) done(m.url || '');
      }
      chrome.runtime.onMessage.addListener(onMessage);
      try {
        chrome.runtime.sendMessage({ type: 'TV_ARM_CAPTURE', name: name, timeoutMs: timeoutMs || 8000 });
      } catch (e) { /* ignore */ }
      setTimeout(function () { done(''); }, (timeoutMs || 8000) + 400);
    });
  }

  /** Chips in rich (canvas) messages are buttons: click, capture, fetch. */
  async function captureViaClick(adapter, a) {
    var finder = adapter.findSandboxElement;
    if (!finder) throw new Error('this adapter cannot click');
    var el = finder(a.sandboxPath || a.name, document);
    if (!el) throw new Error('file chip not found on the page');

    try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
    await U.sleep(150);

    var waiting = armCapture(a.name, 9000);
    try { el.click(); } catch (e) { /* ignore */ }
    var url = await waiting;
    // A chip may open a preview panel instead of downloading; clear it.
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch (e) { /* ignore */ }
    if (!url) throw new Error('the page did not start a download for this file');
    if (!/^https?:/i.test(url)) throw new Error('unsupported download URL');

    var res = await TV.transfer.fetchBytes(url, {
      maxBytes: msgMaxBytes(),
      name: a.name
    });
    return res;
  }

  function msgMaxBytes() { return 20 * 1024 * 1024; }

  async function attachFiles(adapter, conv, msg) {
    if (msg.includeAttachments === false) return;
    var total = 0;
    conv.messages.forEach(function (m) { total += (m.attachments || []).length; });
    var done = 0;

    for (var mi = 0; mi < conv.messages.length; mi++) {
      var m = conv.messages[mi];
      for (var ai = 0; ai < (m.attachments || []).length; ai++) {
        var a = m.attachments[ai];
        if (a.dataBase64) continue;
        done++;
        progress(msg.jobId, { phase: 'attachments', done: done, total: total, name: a.name });
        try {
          var res;
          if (a.needsClick) {
            res = await captureViaClick(adapter, a);
          } else {
            res = await adapter.downloadAttachment(a, {
              maxBytes: msg.maxBytes || 20 * 1024 * 1024,
              conversationId: conv.id
            });
          }
          var bytes = res.bytes;

          // The name is a hint, the bytes are the truth: the host often serves
          // a .docx behind an image placeholder.
          try {
            var kind = await TV.filetype.identify(bytes, a.name);
            var fixed = TV.filetype.reconcileName(a.name, kind);
            if (fixed !== a.name) {
              a.note = (a.note ? a.note + ' · ' : '') + 'type corrected from bytes (was ' + a.name + ')';
              a.name = fixed;
            }
            if (kind.mime) a.mime = kind.mime;
            if (kind.kind) a.kind = kind.kind;
          } catch (e) { /* detection is best effort */ }

          a.dataBase64 = U.bytesToBase64(bytes);
          // the bytes we actually got always beat the size the API claims
          a.size = bytes.length || a.size;

          if (!a.extractedText) {
            try {
              var parsed = await TV.docparse.extract(a.name, bytes);
              if (parsed && parsed.text) {
                a.extractedText = parsed.text;
                a.extractionFormat = parsed.format;
              } else if (parsed && parsed.error) {
                a.note = (a.note ? a.note + ' · ' : '') + 'text extraction failed: ' + parsed.error;
              }
            } catch (e) {
              a.note = (a.note ? a.note + ' · ' : '') + 'text extraction skipped';
            }
          }
        } catch (err) {
          a.failed = true;
          a.note = 'download failed — ' + err.message;
          conv.warnings.push('Attachment "' + a.name + '" could not be downloaded (' + err.message + ').');
        }
      }
    }
  }

  async function handleExport(msg) {
    var adapter = TV.adapters.pick(window.location) || TV.adapters.byName(msg.site);
    if (!adapter) throw new Error('This page is not a supported chat site.');

    var conv;
    var usedDom = false;

    if (adapter.prepare) {
      progress(msg.jobId, { phase: 'prepare' });
      await adapter.prepare({
        onProgress: function (p) { progress(msg.jobId, { phase: 'prepare', loadedTurns: p.loadedTurns }); }
      });
    }

    if (msg.forceDom || adapter.name === 'gemini') {
      usedDom = true;
      conv = adapter.parseDom(document);
      if (!conv.messages.length) throw new Error('No messages found on this page — scroll the conversation and retry.');
    } else {
      try {
        conv = await adapter.getConversation(msg.id, {
          includeAttachments: msg.includeAttachments,
          probe: true,
          onRetry: function (err, attempt) {
            progress(msg.jobId, { phase: 'retry', warning: 'retry ' + attempt + ': ' + err.message });
          }
        });
      } catch (err) {
        usedDom = true;
        conv = adapter.parseDom(document);
        conv.warnings.push('API export failed (' + err.message + ') — used page text instead.');
        if (!conv.messages.length) throw err;
      }
    }

    if (usedDom) conv.meta.method = 'dom';
    if (msg.id && conv.id && msg.id !== conv.id) {
      conv.warnings.push('Requested conversation ' + msg.id + ' but the page shows ' + conv.id + '.');
    }

    // Files the API omits (ChatGPT's "sandbox:" links) only exist as rendered
    // download anchors. Scroll the transcript, then pick them up by name.
    if (adapter.recoverSandboxFiles && !usedDom) {
      try {
        var refs = adapter.sandboxRefs ? adapter.sandboxRefs(conv) : [];
        if (refs.length) {
          if (adapter.revealDomFiles) {
            progress(msg.jobId, { phase: 'prepare', note: 'rendering file links' });
            await adapter.revealDomFiles({ maxRounds: 12, stepMs: 250 });
          }
          var rec = adapter.recoverSandboxFiles(conv, document);
          if (rec.added) conv.meta.recoveredFiles = rec.added;
          if (rec.missing.length) {
            var facts = adapter.pageFacts ? adapter.pageFacts(rec.missing, document) : null;
            var detail = '[' + rec.linksSeen + ' link(s), ' + rec.clickable + ' chip(s)';
            if (facts) {
              detail += ', ' + facts.messages + ' rendered msg, ' + facts.anchors + ' anchor, ' +
                facts.iframes + ' iframe, metin: ' +
                facts.bodyHits.filter(function (b) { return b.seen; }).length + '/' + facts.bodyHits.length;
            }
            detail += ']';
            conv.warnings.push('Not found on the page (scroll the chat and retry): ' +
              rec.missing.join(', ') + ' ' + detail);
            if (facts) conv.meta.pageFacts = facts;
          }
        }
      } catch (e) {
        conv.warnings.push('File link recovery failed: ' + e.message);
      }
    }

    await attachFiles(adapter, conv, msg);
    conv.meta.site = adapter.name;
    conv.meta.capturedAt = new Date().toISOString();
    return conv;
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || !msg.type || msg.type.indexOf('TV_') !== 0) return;
    if (msg.type === 'TV_PROGRESS' || msg.type === 'TV_FETCH_BYTES') return;

    (async function () {
      try {
        if (msg.type === 'TV_PING') {
          var a = TV.adapters.pick(window.location);
          sendResponse({
            ok: true,
            site: a ? a.name : null,
            label: a ? a.label : null,
            url: window.location.href,
            title: document.title,
            domMessages: a && a.parseDom ? (function () {
              try { return a.parseDom(document).messages.length; } catch (e) { return 0; }
            })() : 0
          });
        } else if (msg.type === 'TV_LIST') {
          var out = await handleList(msg);
          sendResponse({ ok: true, data: out });
        } else if (msg.type === 'TV_EXPORT') {
          var conv = await handleExport(msg);
          sendResponse({ ok: true, data: conv });
        } else {
          sendResponse({ ok: false, error: 'Unknown command: ' + msg.type });
        }
      } catch (err) {
        sendResponse({ ok: false, error: (err && err.message) || String(err) });
      }
    })();

    return true; // async response
  });
})();
