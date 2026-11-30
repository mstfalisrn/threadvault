/* ThreadVault — ChatGPT adapter (chatgpt.com / chat.openai.com) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.adapters = TV.adapters || {};

TV.adapters.chatgpt = (function () {
  'use strict';

  var U = TV.util;
  var M = TV.model;

  var HOSTS = ['chatgpt.com', 'chat.openai.com'];
  var tokenCache = { value: null, expires: 0 };

  function matches(loc) {
    var host = (loc && loc.hostname) || '';
    return HOSTS.some(function (h) { return host === h || host.endsWith('.' + h); });
  }

  function conversationUrl(id) {
    return 'https://chatgpt.com/c/' + id;
  }

  async function authToken() {
    if (tokenCache.value && Date.now() < tokenCache.expires) return tokenCache.value;
    var res = await fetch('/api/auth/session', {
      credentials: 'include',
      headers: { accept: 'application/json' },
      cache: 'no-store'
    });
    if (!res.ok) throw new Error('ChatGPT session request failed: HTTP ' + res.status);
    var data = await res.json();
    if (!data || !data.accessToken) throw new Error('ChatGPT session has no access token — sign in first.');
    tokenCache.value = data.accessToken;
    tokenCache.expires = Date.now() + 5 * 60 * 1000;
    return tokenCache.value;
  }

  async function api(path, opts) {
    opts = opts || {};
    var token = await authToken();
    var res = await fetch(path, {
      method: opts.method || 'GET',
      credentials: 'include',
      headers: Object.assign({
        authorization: 'Bearer ' + token,
        accept: 'application/json'
      }, opts.body ? { 'content-type': 'application/json' } : {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    });
    if (!res.ok) {
      var detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch (e) { /* ignore */ }
      throw new Error('ChatGPT API HTTP ' + res.status + (detail ? ' — ' + detail : ''));
    }
    return res.json();
  }

  async function listConversations(opts) {
    opts = opts || {};
    var limit = opts.limit || 50;
    var since = opts.since ? U.toDate(opts.since) : null;
    var out = [];
    var offset = 0;
    var pageSize = 100;

    while (out.length < limit) {
      var page = await api('/backend-api/conversations?offset=' + offset +
        '&limit=' + pageSize + '&order=updated');
      var items = (page && page.items) || [];
      if (!items.length) break;

      var stop = false;
      for (var i = 0; i < items.length && out.length < limit; i++) {
        var it = items[i];
        var updated = U.toDate(it.update_time);
        if (since && updated && updated < since) { stop = true; break; }
        out.push({
          id: it.id,
          title: (it.title || '').trim() || 'Untitled conversation',
          updatedAt: updated ? updated.toISOString() : null,
          createdAt: U.toDate(it.create_time) ? U.toDate(it.create_time).toISOString() : null,
          url: conversationUrl(it.id),
          source: 'chatgpt'
        });
      }
      if (stop) break;
      offset += items.length;
      if (opts.onProgress) opts.onProgress({ listed: out.length });
      if (items.length < pageSize) break;
    }
    return out;
  }

  function partsToText(content) {
    if (!content) return '';
    if (Array.isArray(content.parts)) {
      return content.parts.map(function (p) {
        if (typeof p === 'string') return p;
        if (p && typeof p.text === 'string') return p.text;
        return '';
      }).filter(Boolean).join('\n\n');
    }
    if (typeof content.text === 'string') return content.text;
    return '';
  }

  function imageParts(content) {
    var out = [];
    if (!content || !Array.isArray(content.parts)) return out;
    content.parts.forEach(function (p) {
      if (p && typeof p === 'object' && p.content_type === 'image_asset_pointer' && p.asset_pointer) {
        out.push(p);
      }
    });
    return out;
  }

  function assetIdFromPointer(pointer) {
    var m = /^file-service:\/\/(.+)$/.exec(String(pointer || ''));
    return m ? m[1] : '';
  }

  function linearize(payload) {
    var mapping = payload.mapping || {};
    var order = [];
    var nodeId = payload.current_node;

    if (nodeId && mapping[nodeId]) {
      var guard = 0;
      while (nodeId && mapping[nodeId] && guard++ < 10000) {
        order.push(mapping[nodeId]);
        nodeId = mapping[nodeId].parent;
      }
      order.reverse();
      return order;
    }

    // Fallback: longest root-to-leaf path.
    var roots = Object.keys(mapping).filter(function (k) { return !mapping[k].parent; });
    var best = [];
    roots.forEach(function (rootId) {
      (function walk(id, path) {
        var n = mapping[id];
        if (!n) return;
        var next = path.concat([n]);
        var kids = n.children || [];
        if (!kids.length) {
          if (next.length > best.length) best = next;
          return;
        }
        kids.forEach(function (kid) { walk(kid, next); });
      })(rootId, []);
    });
    return best;
  }

  function mapConversation(payload, opts) {
    opts = opts || {};
    var id = payload.conversation_id || payload.id || '';
    var model = payload.default_model_slug || '';
    var msgs = [];
    var seen = Object.create(null);

    var lastAssistant = -1;
    var hiddenOrphans = [];

    linearize(payload).forEach(function (node) {
      var m = node && node.message;
      if (!m) return;
      var meta = m.metadata || {};

      // Files produced by tools are often parked on messages the UI hides.
      // Keep those attachments and re-home them on the visible answer.
      if (meta.is_visually_hidden_from_conversation) {
        (meta.attachments || []).forEach(function (a) {
          hiddenOrphans.push({ owner: lastAssistant, att: a });
        });
        return;
      }
      if (meta.is_user_system_message) return;
      var contentType = (m.content && m.content.content_type) || '';
      if (contentType === 'user_editable_context' || contentType === 'model_editable_context') return;
      if (seen[m.id]) return;
      seen[m.id] = 1;

      var role = M.normalizeRole((m.author && m.author.role) || 'assistant');
      var text = partsToText(m.content);
      var attachments = [];

      // Files uploaded with this turn
      (meta.attachments || []).forEach(function (a, i) {
        attachments.push({
          id: a.id || '',
          name: a.name || ('attachment-' + (i + 1)),
          mime: a.mime_type || '',
          size: a.size || 0,
          kind: 'file',
          sourceUrl: null
        });
      });

      // Inline images (uploaded or generated)
      imageParts(m.content).forEach(function (p, i) {
        var assetId = assetIdFromPointer(p.asset_pointer);
        var meta = p.metadata || {};
        var mime = meta.mime_type || meta.file_type || 'image/png';
        var ext = mime.indexOf('jpeg') >= 0 ? 'jpg' : (mime.split('/')[1] || 'png');
        // Uploaded documents sometimes arrive as an asset pointer; keep the
        // original file name when the payload carries one.
        var hint = meta.file_name || meta.name || meta.filename || '';
        attachments.push({
          id: assetId,
          name: hint || ('image-' + (i + 1) + '.' + ext),
          mime: mime,
          size: p.size_bytes || 0,
          kind: 'image',
          sourceUrl: null
        });
      });

      if (!text && !attachments.length) return;

      var slug = meta.model_slug || '';
      if (!model && slug) model = slug;

      if (role === 'assistant') lastAssistant = msgs.length;

      msgs.push(M.makeMessage({
        id: m.id || '',
        role: role,
        createdAt: U.toDate(m.create_time) ? U.toDate(m.create_time).toISOString() : null,
        model: slug,
        text: text,
        attachments: attachments
      }));
    });

    hiddenOrphans.forEach(function (orphan, i) {
      var target = msgs[orphan.owner >= 0 ? orphan.owner : msgs.length - 1];
      if (!target) return;
      var id = orphan.att.id || ('hidden-' + i);
      var dup = (target.attachments || []).some(function (x) { return x.id === id; });
      if (dup) return;
      target.attachments.push({
        id: orphan.att.id || '',
        name: orphan.att.name || ('attachment-' + (i + 1)),
        mime: orphan.att.mime_type || '',
        size: orphan.att.size || 0,
        kind: 'file',
        note: 'from a hidden tool message'
      });
    });

    return M.finalize(M.emptyConversation({
      source: 'chatgpt',
      id: id,
      title: (payload.title || '').trim() || 'Untitled conversation',
      url: conversationUrl(id),
      model: model,
      createdAt: U.toDate(payload.create_time) ? U.toDate(payload.create_time).toISOString() : null,
      updatedAt: U.toDate(payload.update_time) ? U.toDate(payload.update_time).toISOString() : null,
      messages: msgs,
      meta: { raw_node_count: Object.keys(payload.mapping || {}).length }
    }));
  }

  /**
   * Structural digest of the raw payload: where file ids, sandbox links and
   * attachments actually live. No conversation text beyond short excerpts.
   */
  function buildProbe(payload) {
    var nodes = (payload && payload.mapping) || {};
    var out = { nodes: Object.keys(nodes).length, fileIds: [], hits: [] };
    var seen = Object.create(null);
    var ID_RE = /file-service:\/\/([A-Za-z0-9_-]+)|"?(file-[A-Za-z0-9]{4,})"?/g;
    var SIGNAL = /sandbox:|\.docx|\.pdf|\.xlsx|\.pptx|attachments|canvas|textdoc/i;

    Object.keys(nodes).forEach(function (id) {
      var msg = nodes[id] && nodes[id].message;
      if (!msg) return;
      var blob;
      try { blob = JSON.stringify(msg); } catch (e) { return; }

      var mm;
      ID_RE.lastIndex = 0;
      while ((mm = ID_RE.exec(blob))) {
        var fid = mm[1] || mm[2];
        if (fid && fid !== 'file-service' && !seen[fid]) { seen[fid] = 1; out.fileIds.push(fid); }
      }

      if (!SIGNAL.test(blob)) return;
      if (out.hits.length >= 40) return;

      out.hits.push({
        node: id,
        role: (msg.author && msg.author.role) || '',
        content_type: msg.content && msg.content.content_type,
        hidden: !!(msg.metadata && msg.metadata.is_visually_hidden_from_conversation),
        recipient: msg.recipient || '',
        metadata_keys: Object.keys(msg.metadata || {}),
        attachments: ((msg.metadata && msg.metadata.attachments) || []).map(function (a) {
          return { id: a.id, name: a.name, mime: a.mime_type, size: a.size };
        }),
        excerpt: blob.length > 1400 ? blob.slice(0, 1400) + '\u2026' : blob
      });
    });

    return out;
  }

  async function getConversation(id, opts) {
    opts = opts || {};
    var payload = await U.retry(function () {
      return api('/backend-api/conversation/' + encodeURIComponent(id));
    }, { attempts: 3, baseMs: 500, onRetry: opts.onRetry });

    var conv = mapConversation(payload, opts);
    if (opts.probe) conv.meta.apiProbe = buildProbe(payload);
    if (opts.includeAttachments === false) {
      conv.messages.forEach(function (m) {
        m.attachments.forEach(function (a) { a.note = 'not downloaded (attachments disabled)'; });
      });
    }
    return conv;
  }

  /** Resolve a signed, time-limited download URL for an uploaded file / image. */
  async function resolveFileUrl(attachment) {
    if (!attachment.id) throw new Error('attachment has no file id');
    var info = await api('/backend-api/files/' + encodeURIComponent(attachment.id) + '/download');
    if (!info || !info.download_url) throw new Error('no download_url returned');
    return {
      url: info.download_url,
      name: info.file_name || info.name || attachment.name,
      mime: info.mime_type || attachment.mime
    };
  }

  /* ---------------------------- DOM fallback ---------------------------- */

  /**
   * Files ChatGPT creates ("sandbox:/mnt/data/x.docx") are NOT part of the
   * conversation API payload — only a text link. The rendered page however
   * carries a signed download anchor for them. Harvest those anchors so the
   * real file can be fetched instead of silently dropping it.
   */
  var SANDBOX_RE = /sandbox:\/mnt\/data\/([^\s)\]"'<>*]+)/g;

  function sandboxRefs(conv) {
    var out = [];
    (conv.messages || []).forEach(function (m, mi) {
      var text = String(m.text || '');
      var re = new RegExp(SANDBOX_RE.source, 'g');
      var mm;
      while ((mm = re.exec(text))) {
        var path = mm[1];
        out.push({ messageIndex: mi, path: path, name: path.split('/').pop() });
      }
    });
    return out;
  }

  var DOWNLOADABLE = /\/backend-api\/(estuary\/)?content|files\.oaiusercontent\.com|\/backend-api\/files\//;
  var SANDBOX_HREF = /^sandbox:|sandbox:\/mnt\/data\//i;

  /** Every root we can see: the document plus any open shadow root. */
  function collectRoots(doc) {
    var roots = [doc];
    for (var i = 0; i < roots.length && i < 50; i++) {
      var all = roots[i].querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot) roots.push(all[j].shadowRoot);
      }
    }
    return roots;
  }

  function anchorsOf(root) {
    return Array.prototype.slice.call(root.querySelectorAll('a[href]'));
  }

  function nameOf(a) {
    var raw = a.getAttribute('download') || a.textContent || '';
    var name = raw.trim().replace(/\s+/g, ' ');
    if (!name) return '';
    if (name.indexOf('/') >= 0) name = name.split('/').pop();
    return name;
  }

  /**
   * name -> { url } for real download links,
   * name -> { sandboxPath } for chips that only carry a sandbox: href.
   */
  function fileLinksFromDom(doc) {
    doc = doc || document;
    var map = Object.create(null);
    var roots = collectRoots(doc);

    roots.forEach(function (root) {
      anchorsOf(root).forEach(function (a) {
        var href = a.getAttribute('href') || '';
        var name = nameOf(a);

        if (DOWNLOADABLE.test(href)) {
          var abs = U.absoluteUrl(href, doc.baseURI);
          if (abs && name && !map[name]) map[name] = { url: abs };
          return;
        }
        if (SANDBOX_HREF.test(href)) {
          var m = /sandbox:\/mnt\/data\/([^\s?#]+)/i.exec(href);
          var path = m ? decodeURIComponent(m[1]) : '';
          var base = path ? path.split('/').pop() : name;
          if (base && !map[base]) map[base] = { sandboxPath: path || base, needsClick: true };
        }
      });
    });

    return map;
  }

  function recoverSandboxFiles(conv, doc) {
    var links = fileLinksFromDom(doc || document);
    var refs = sandboxRefs(conv);
    var added = 0;
    var missing = [];
    var clickable = 0;

    refs.forEach(function (ref) {
      var m = conv.messages[ref.messageIndex];
      if (!m) return;
      var exists = (m.attachments || []).some(function (a) {
        return String(a.name || '').toLowerCase() === ref.name.toLowerCase();
      });
      if (exists) return;

      var hit = links[ref.name];
      if (!hit) {
        // No anchor at all: the chip may be a button or a div with a handler.
        var el = findSandboxElement(ref.name, doc || document);
        if (el) {
          hit = { sandboxPath: ref.name, needsClick: true };
          clickable++;
        }
      }
      if (!hit) { missing.push(ref.name); return; }

      m.attachments = m.attachments || [];
      if (hit.url) {
        m.attachments.push({
          id: '', name: ref.name, mime: '', size: 0, kind: 'file',
          direct: true, sourceUrl: hit.url,
          note: 'recovered from the page (download card)'
        });
      } else {
        m.attachments.push({
          id: '', name: ref.name, mime: '', size: 0, kind: 'file',
          direct: true, sandboxPath: hit.sandboxPath, needsClick: true,
          note: 'recovered from the page (sandbox chip)'
        });
        clickable++;
      }
      added++;
    });

    var uniqueMissing = missing.filter(function (v, i, arr) { return arr.indexOf(v) === i; });
    return { added: added, missing: uniqueMissing, clickable: clickable, linksSeen: Object.keys(links).length };
  }

  /** Finds the chip element for a sandbox path (checked across shadow roots). */
  function findSandboxElement(pathOrName, doc) {
    doc = doc || document;
    var needle = String(pathOrName || '');
    var fileName = needle.split('/').pop();
    var base = fileName.replace(/\.[a-z0-9]{1,8}$/i, '');
    var lowerFile = fileName.toLowerCase();
    var lowerBase = base ? base.toLowerCase() : '';
    var found = null;

    collectRoots(doc).forEach(function (root) {
      if (found) return;
      var nodes = root.querySelectorAll('a[href], button, [role="button"]');
      for (var i = 0; i < nodes.length && i < 5000; i++) {
        var el = nodes[i];
        var href = (el.getAttribute && el.getAttribute('href')) || '';
        if (href && needle && href.indexOf(needle) >= 0) { found = el; return; }

        var text = (el.textContent || '').trim();
        if (!text || text.length > 240) continue;
        var lowerText = text.toLowerCase();
        if (lowerFile && lowerText.indexOf(lowerFile) >= 0) { found = el; return; }
        if (lowerBase && lowerText.indexOf(lowerBase) >= 0) { found = el; return; }
      }
    });

    return found;
  }

  /** What the page actually exposes right now — used when something is missing. */
  function pageFacts(names, doc) {
    doc = doc || document;
    var roots = collectRoots(doc);
    var anchors = 0;
    var buttons = 0;
    var sandboxAnchors = 0;

    roots.forEach(function (root) {
      anchors += root.querySelectorAll('a[href]').length;
      buttons += root.querySelectorAll('button, [role="button"]').length;
      root.querySelectorAll('a[href^="sandbox:"]').forEach(function () { sandboxAnchors++; });
    });

    var body = '';
    try { body = (doc.body && doc.body.innerText) || ''; } catch (e) { body = ''; }

    var bodyHits = (names || []).map(function (n) {
      var base = String(n).split('/').pop();
      return { name: base, seen: base ? body.indexOf(base) >= 0 : false };
    });

    return {
      rootNodes: roots.length,
      anchors: anchors,
      sandboxAnchors: sandboxAnchors,
      buttons: buttons,
      iframes: doc.querySelectorAll('iframe').length,
      messages: doc.querySelectorAll('[data-message-author-role]').length,
      scrollY: (doc.scrollingElement && doc.scrollingElement.scrollTop) || 0,
      bodyHits: bodyHits
    };
  }

  /** Scroll the transcript so virtualised, older turns (and their links) render. */
  async function revealDomFiles(opts) {
    opts = opts || {};
    var anchor = document.querySelector('[data-message-author-role]');
    var scroller = null;
    var node = anchor;
    while (node && node !== document.body) {
      if (node.scrollHeight > node.clientHeight + 40) { scroller = node; break; }
      node = node.parentElement;
    }
    if (!scroller) scroller = document.scrollingElement || document.documentElement;

    var lastHeight = -1;
    var lastCount = -1;
    var stable = 0;

    for (var i = 0; i < (opts.maxRounds || 20); i++) {
      scroller.scrollTop = 0;
      try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
      await U.sleep(opts.stepMs || 300);

      var h = scroller.scrollHeight;
      var count = document.querySelectorAll('[data-message-author-role]').length;
      if (h === lastHeight && count === lastCount) {
        stable++;
        if (stable >= 2) break;
      } else {
        stable = 0;
        lastHeight = h;
        lastCount = count;
      }
    }
    return true;
  }

  function parseDom(doc) {
    doc = doc || document;
    var nodes = doc.querySelectorAll('[data-message-author-role]');
    var msgs = [];
    nodes.forEach(function (el) {
      var role = el.getAttribute('data-message-author-role');
      var body = el.querySelector('.markdown') || el;
      var text = U.domToMarkdown(body);
      if (!text) return;
      var attachments = [];
      el.querySelectorAll('img').forEach(function (img, i) {
        var src = img.getAttribute('src') || '';
        if (!src || src.indexOf('data:') === 0) return;
        var absSrc = U.absoluteUrl(src, doc.baseURI);
        if (!absSrc) return;
        attachments.push({
          id: '',
          name: 'inline-image-' + (i + 1) + '.' + (U.extOf(src.split('?')[0]) || 'png'),
          mime: '',
          size: 0,
          kind: 'image',
          sourceUrl: absSrc,
          direct: true
        });
      });
      msgs.push(M.makeMessage({ role: role, text: text, attachments: attachments }));
    });

    var title = (doc.title || '').replace(/\s*[|\-–]\s*ChatGPT\s*$/i, '').trim();
    var match = /\/c\/([a-z0-9-]+)/i.exec((doc.location && doc.location.pathname) || '');
    hiddenOrphans.forEach(function (orphan, i) {
      var target = msgs[orphan.owner >= 0 ? orphan.owner : msgs.length - 1];
      if (!target) return;
      var id = orphan.att.id || ('hidden-' + i);
      var dup = (target.attachments || []).some(function (x) { return x.id === id; });
      if (dup) return;
      target.attachments.push({
        id: orphan.att.id || '',
        name: orphan.att.name || ('attachment-' + (i + 1)),
        mime: orphan.att.mime_type || '',
        size: orphan.att.size || 0,
        kind: 'file',
        note: 'from a hidden tool message'
      });
    });

    return M.finalize(M.emptyConversation({
      source: 'chatgpt',
      id: match ? match[1] : '',
      title: title || 'ChatGPT conversation',
      url: match ? conversationUrl(match[1]) : (doc.location ? doc.location.href : ''),
      messages: msgs,
      meta: { method: 'dom' }
    }));
  }

  function listFromDom(doc) {
    doc = doc || document;
    var out = [];
    var seen = Object.create(null);
    doc.querySelectorAll('a[href^="/c/"]').forEach(function (a) {
      var id = a.getAttribute('href').replace('/c/', '').replace(/[?#].*$/, '');
      if (!id || seen[id]) return;
      seen[id] = 1;
      var title = (a.textContent || '').trim().replace(/\s+/g, ' ');
      if (!title) return;
      out.push({
        id: id,
        title: title,
        updatedAt: null,
        createdAt: null,
        url: conversationUrl(id),
        source: 'chatgpt'
      });
    });
    return out;
  }

  async function downloadAttachment(attachment, opts) {
    opts = opts || {};
    var info = attachment.direct
      ? { url: attachment.sourceUrl, name: attachment.name, mime: attachment.mime }
      : await resolveFileUrl(attachment);
    return TV.transfer.fetchBytes(info.url, {
      maxBytes: opts.maxBytes,
      name: info.name,
      mime: info.mime
    });
  }

  return {
    name: 'chatgpt',
    label: 'ChatGPT',
    matches: matches,
    listConversations: listConversations,
    getConversation: getConversation,
    parseDom: parseDom,
    listFromDom: listFromDom,
    downloadAttachment: downloadAttachment,
    recoverSandboxFiles: recoverSandboxFiles,
    revealDomFiles: revealDomFiles,
    sandboxRefs: sandboxRefs,
    findSandboxElement: findSandboxElement,
    pageFacts: pageFacts,
    fileLinksFromDom: fileLinksFromDom,
    buildProbe: buildProbe,
    mapConversation: mapConversation, // exported for tests
    _partsToText: partsToText
  };
})();
