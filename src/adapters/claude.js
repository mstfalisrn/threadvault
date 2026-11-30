/* ThreadVault — Claude adapter (claude.ai) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.adapters = TV.adapters || {};

TV.adapters.claude = (function () {
  'use strict';

  var U = TV.util;
  var M = TV.model;

  var orgCache = { id: null, ts: 0 };

  function matches(loc) {
    var host = (loc && loc.hostname) || '';
    return host === 'claude.ai' || host.endsWith('.claude.ai');
  }

  function conversationUrl(id) {
    return 'https://claude.ai/chat/' + id;
  }

  async function getJson(path, opts) {
    opts = opts || {};
    var res = await fetch(path, {
      method: opts.method || 'GET',
      credentials: 'include',
      headers: Object.assign({
        accept: '*/*',
        'anthropic-client-platform': 'web_claude_ai'
      }, opts.headers || {}),
      body: opts.body,
      cache: 'no-store'
    });
    if (!res.ok) {
      var detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch (e) { /* ignore */ }
      throw new Error('Claude API HTTP ' + res.status + (detail ? ' — ' + detail : ''));
    }
    var text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return text; }
  }

  async function orgId() {
    if (orgCache.id && Date.now() - orgCache.ts < 10 * 60 * 1000) return orgCache.id;
    var orgs = await getJson('/api/organizations');
    var list = Array.isArray(orgs) ? orgs : (orgs && orgs.organizations) || [];
    if (!list.length) throw new Error('No Claude organization found — sign in first.');
    var active = list.filter(function (o) { return o && (o.uuid || o.id); });
    if (!active.length) throw new Error('Claude organization list has no usable id.');
    orgCache.id = active[0].uuid || active[0].id;
    orgCache.ts = Date.now();
    return orgCache.id;
  }

  function messageText(msg) {
    var parts = [];
    if (Array.isArray(msg.content)) {
      msg.content.forEach(function (block) {
        if (!block) return;
        if (typeof block === 'string') { parts.push(block); return; }
        if (block.type === 'text' && typeof block.text === 'string') { parts.push(block.text); return; }
        if (block.type === 'tool_use') {
          parts.push('**Tool call — ' + (block.name || 'tool') + '**\n\n```json\n' +
            JSON.stringify(block.input || {}, null, 2) + '\n```');
          return;
        }
        if (block.type === 'tool_result') {
          var inner = Array.isArray(block.content) ? block.content.filter(function (c) {
            return c && c.type === 'text' && c.text;
          }).map(function (c) { return c.text; }).join('\n\n') : String(block.content || '');
          if (inner) parts.push('**Tool result**\n\n```\n' + U.truncate(inner, 4000) + '\n```');
        }
      });
    }
    if (!parts.length && typeof msg.text === 'string' && msg.text.trim()) parts.push(msg.text);
    return parts.join('\n\n').trim();
  }

  function mapAttachments(msg) {
    var out = [];
    var seen = Object.create(null);

    (msg.attachments || []).forEach(function (a, i) {
      if (!a) return;
      var key = a.id || a.file_uuid || a.file_name || ('a' + i);
      if (seen[key]) return;
      seen[key] = 1;
      var name = a.file_name || a.name || ('attachment-' + (i + 1));
      out.push({
        id: a.id || a.file_uuid || '',
        name: name,
        mime: a.file_type || a.mime_type || U.mimeFromName(name),
        size: a.file_size || a.size || 0,
        kind: 'file',
        extractedText: typeof a.extracted_content === 'string' ? a.extracted_content : '',
        previewUrl: a.preview_url || a.thumbnail_url || null
      });
    });

    (msg.files || []).forEach(function (f, i) {
      if (!f) return;
      var key = f.file_uuid || f.uuid || f.file_name || ('f' + i);
      if (seen[key]) return;
      seen[key] = 1;
      var name = f.file_name || f.name || ('file-' + (i + 1));
      out.push({
        id: f.file_uuid || f.uuid || '',
        name: name,
        mime: f.file_type || U.mimeFromName(name),
        size: f.file_size || f.size || 0,
        kind: U.isImageName(name, f.file_type) ? 'image' : 'file',
        extractedText: typeof f.extracted_content === 'string' ? f.extracted_content : ''
      });
    });

    return out;
  }

  function mapConversation(payload) {
    var id = payload.uuid || payload.id || '';
    var msgs = [];
    (payload.chat_messages || []).forEach(function (m, i) {
      if (!m) return;
      var role = m.sender === 'human' ? 'user' : M.normalizeRole(m.sender || 'assistant');
      var text = messageText(m);
      var attachments = mapAttachments(m);
      if (!text && !attachments.length) return;
      msgs.push(M.makeMessage({
        id: m.uuid || m.id || '',
        role: role,
        createdAt: m.created_at || null,
        model: m.model || '',
        text: text,
        attachments: attachments
      }));
    });

    var model = payload.model || '';
    if (!model) {
      for (var i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].model) { model = msgs[i].model; break; }
      }
    }

    return M.finalize(M.emptyConversation({
      source: 'claude',
      id: id,
      title: (payload.name || '').trim() || 'Untitled conversation',
      url: conversationUrl(id),
      model: model,
      createdAt: payload.created_at || null,
      updatedAt: payload.updated_at || null,
      messages: msgs,
      meta: { org: orgCache.id || null }
    }));
  }

  async function listConversations(opts) {
    opts = opts || {};
    var limit = opts.limit || 50;
    var since = opts.since ? U.toDate(opts.since) : null;
    var org = await orgId();
    var out = [];
    var offset = 0;
    var pageSize = 100;

    while (out.length < limit) {
      var page = await getJson('/api/organizations/' + org + '/chat_conversations' +
        '?limit=' + pageSize + '&offset=' + offset);
      var items = Array.isArray(page) ? page : (page && page.data) || [];
      if (!items.length) break;

      var stop = false;
      for (var i = 0; i < items.length && out.length < limit; i++) {
        var it = items[i];
        var updated = U.toDate(it.updated_at);
        if (since && updated && updated < since) { stop = true; break; }
        out.push({
          id: it.uuid || it.id,
          title: (it.name || '').trim() || 'Untitled conversation',
          updatedAt: updated ? updated.toISOString() : null,
          createdAt: U.toDate(it.created_at) ? U.toDate(it.created_at).toISOString() : null,
          url: conversationUrl(it.uuid || it.id),
          source: 'claude'
        });
      }
      if (stop) break;
      offset += items.length;
      if (opts.onProgress) opts.onProgress({ listed: out.length });
      if (items.length < pageSize) break;
    }
    return out;
  }

  async function getConversation(id, opts) {
    opts = opts || {};
    var org = await orgId();
    var payload = await U.retry(function () {
      return getJson('/api/organizations/' + org + '/chat_conversations/' + encodeURIComponent(id) +
        '?tree=True&rendering_mode=messages&render_all_tools=true');
    }, { attempts: 3, baseMs: 500, onRetry: opts.onRetry });

    var conv = mapConversation(payload || {});
    conv.meta.org = org;
    conv.meta.conversationId = id;
    if (opts.includeAttachments === false) {
      conv.messages.forEach(function (m) {
        m.attachments.forEach(function (a) { a.note = 'not downloaded (attachments disabled)'; });
      });
    }
    return conv;
  }

  /**
   * Claude serves files from several URL shapes depending on deployment.
   * We try them in order and fall back to embedded extracted text.
   */
  async function downloadAttachment(attachment, opts) {
    opts = opts || {};
    var org = await orgId();
    var convId = (opts.conversationId || '').trim();
    var candidates = [];

    if (attachment.previewUrl) candidates.push(attachment.previewUrl);
    if (attachment.id) {
      candidates.push('/api/organizations/' + org + '/files/' + encodeURIComponent(attachment.id));
      if (convId) {
        candidates.push('/api/organizations/' + org + '/conversations/' +
          encodeURIComponent(convId) + '/files/' + encodeURIComponent(attachment.id));
      }
      candidates.push('/api/organizations/' + org + '/files/' + encodeURIComponent(attachment.id) + '/preview');
    }

    var lastErr = null;
    for (var i = 0; i < candidates.length; i++) {
      try {
        var res = await fetch(candidates[i], { credentials: 'include', cache: 'no-store' });
        if (!res.ok) { lastErr = new Error('HTTP ' + res.status); continue; }
        var buf = await res.arrayBuffer();
        if (!buf.byteLength) { lastErr = new Error('empty response'); continue; }
        return {
          bytes: new Uint8Array(buf),
          mime: res.headers.get('content-type') || attachment.mime || U.mimeFromName(attachment.name)
        };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('attachment download failed');
  }

  /* ---------------------------- DOM fallback ---------------------------- */

  function parseDom(doc) {
    doc = doc || document;
    var msgs = [];
    var nodes = doc.querySelectorAll('[data-testid="user-message"], .font-claude-message');

    nodes.forEach(function (el) {
      var isUser = el.getAttribute('data-testid') === 'user-message';
      var body = isUser ? el : (el.querySelector('.grid-cols-1') || el);
      var text = U.domToMarkdown(body) || (el.innerText || '').trim();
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
      msgs.push(M.makeMessage({ role: isUser ? 'user' : 'assistant', text: text, attachments: attachments }));
    });

    var title = (doc.title || '').replace(/\s*[|\-–]\s*Claude\s*$/i, '').trim();
    var m = /\/chat\/([0-9a-f-]{8,})/i.exec((doc.location && doc.location.pathname) || '');
    return M.finalize(M.emptyConversation({
      source: 'claude',
      id: m ? m[1] : '',
      title: title || 'Claude conversation',
      url: m ? conversationUrl(m[1]) : (doc.location ? doc.location.href : ''),
      messages: msgs,
      meta: { method: 'dom' }
    }));
  }

  function listFromDom(doc) {
    doc = doc || document;
    var out = [];
    var seen = Object.create(null);
    doc.querySelectorAll('a[href^="/chat/"]').forEach(function (a) {
      var id = (a.getAttribute('href') || '').replace('/chat/', '').replace(/[?#].*$/, '');
      if (!id || seen[id]) return;
      seen[id] = 1;
      var title = (a.textContent || '').trim().replace(/\s+/g, ' ');
      if (!title) return;
      out.push({ id: id, title: title, updatedAt: null, createdAt: null, url: conversationUrl(id), source: 'claude' });
    });
    return out;
  }

  return {
    name: 'claude',
    label: 'Claude',
    matches: matches,
    listConversations: listConversations,
    getConversation: getConversation,
    parseDom: parseDom,
    listFromDom: listFromDom,
    downloadAttachment: downloadAttachment,
    mapConversation: mapConversation,
    orgId: orgId
  };
})();
