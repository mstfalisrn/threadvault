/* ThreadVault — Gemini adapter (gemini.google.com) — DOM first, by design */
var TV = globalThis.TV || (globalThis.TV = {});

TV.adapters = TV.adapters || {};

TV.adapters.gemini = (function () {
  'use strict';

  var U = TV.util;
  var M = TV.model;

  function matches(loc) {
    var host = (loc && loc.hostname) || '';
    return host === 'gemini.google.com' || host.endsWith('.gemini.google.com');
  }

  function conversationUrl(id) {
    return id ? 'https://gemini.google.com/app/' + id : 'https://gemini.google.com/app';
  }

  function currentId(doc) {
    var m = /\/app\/([A-Za-z0-9_-]+)/.exec((doc.location && doc.location.pathname) || '');
    return m ? m[1] : '';
  }

  var TURN_SELECTORS = [
    'user-query',
    'model-response',
    '[data-turn-role="user"]',
    '[data-turn-role="model"]'
  ];

  function collectTurns(doc) {
    var nodes = doc.querySelectorAll(TURN_SELECTORS.join(','));
    var turns = [];
    nodes.forEach(function (el) {
      var tag = (el.tagName || '').toLowerCase();
      var role = null;
      if (tag === 'user-query' || el.getAttribute('data-turn-role') === 'user') role = 'user';
      else if (tag === 'model-response' || el.getAttribute('data-turn-role') === 'model') role = 'assistant';
      else if ((el.className || '').toString().indexOf('user') >= 0) role = 'user';
      else role = 'assistant';
      if (!role) return;
      // ignore nested duplicates (user-query inside a conversation container that also matched)
      if (el.parentElement && el.parentElement.closest(TURN_SELECTORS.join(',')) ) return;
      turns.push({ role: role, el: el });
    });
    return turns;
  }

  function textOfTurn(turn) {
    var el = turn.el;
    if (turn.role === 'user') {
      var q = el.querySelector('.query-text, .query-text-line, .user-query-text') || el;
      var t = U.domToMarkdown(q);
      return t || (el.innerText || '').trim();
    }
    var md = el.querySelector('.markdown') || el.querySelector('message-content') || el;
    var out = U.domToMarkdown(md);
    return out || (el.innerText || '').trim();
  }

  function imagesOfTurn(turn) {
    var out = [];
    turn.el.querySelectorAll('img').forEach(function (img, i) {
      var src = img.getAttribute('src') || '';
      if (!src || src.indexOf('data:') === 0) return;
      var absSrc = U.absoluteUrl(src, (turn.el.ownerDocument || document).baseURI);
      if (!absSrc) return;
      src = absSrc;
      out.push({
        id: '',
        name: (turn.role === 'user' ? 'uploaded-image-' : 'generated-image-') + (i + 1) + '.png',
        mime: 'image/png',
        size: 0,
        kind: 'image',
        sourceUrl: src,
        direct: true,
        note: 'inline image'
      });
    });
    return out;
  }

  function parseDom(doc) {
    doc = doc || document;
    var turns = collectTurns(doc);
    var msgs = [];
    var seenText = Object.create(null);

    turns.forEach(function (turn) {
      var text = textOfTurn(turn);
      var attachments = imagesOfTurn(turn);
      if (!text && !attachments.length) return;
      var key = turn.role + '|' + text.slice(0, 160);
      if (text && seenText[key]) return;
      if (text) seenText[key] = 1;
      msgs.push(M.makeMessage({
        role: turn.role,
        text: text,
        attachments: attachments
      }));
    });

    var id = currentId(doc);
    var title = '';
    var titleEl = doc.querySelector(
      '[data-test-id="conversation-title"], .conversation-title, [contenteditable="true"]'
    );
    if (titleEl) title = (titleEl.textContent || '').trim();
    if (!title) title = (doc.title || '').replace(/\s*[-–|]\s*Gemini\s*$/i, '').trim();
    if (!title && msgs.length) title = U.truncate(msgs[0].text.replace(/\s+/g, ' '), 70);
    if (/^Gemini$/i.test(title)) title = '';

    return M.finalize(M.emptyConversation({
      source: 'gemini',
      id: id,
      title: title || 'Gemini conversation',
      url: conversationUrl(id),
      messages: msgs,
      meta: { method: 'dom', turns: turns.length }
    }));
  }

  function listFromDom(doc) {
    doc = doc || document;
    var out = [];
    var seen = Object.create(null);
    var selector = 'a[href^="/app/"], a[href*="/app/"]';
    doc.querySelectorAll(selector).forEach(function (a) {
      var href = a.getAttribute('href') || '';
      var m = /\/app\/([A-Za-z0-9_-]+)/.exec(href);
      if (!m) return;
      var id = m[1];
      if (seen[id]) return;
      var label = (a.getAttribute('aria-label') || a.textContent || '').trim().replace(/\s+/g, ' ');
      if (!label) return;
      seen[id] = 1;
      out.push({
        id: id,
        title: U.truncate(label, 120),
        updatedAt: null,
        createdAt: null,
        url: conversationUrl(id),
        source: 'gemini'
      });
    });
    return out;
  }

  /** Try to reveal the history drawer so listFromDom has something to read. */
  async function ensureSidebar(doc) {
    doc = doc || document;
    if (listFromDom(doc).length) return true;
    var toggles = [
      '[data-test-id="sidebar-expand-button"]',
      'button[aria-label*="menu" i]',
      'button[aria-label*="Main menu" i]',
      'bard-sidenav button',
      '.side-nav-toggle'
    ];
    for (var i = 0; i < toggles.length; i++) {
      var btn = doc.querySelector(toggles[i]);
      if (btn) {
        try { btn.click(); } catch (e) { /* ignore */ }
        await U.sleep(600);
        if (listFromDom(doc).length) return true;
      }
    }
    return listFromDom(doc).length > 0;
  }

  function findScroller(el) {
    var node = el;
    while (node && node !== document.body) {
      if (node.scrollHeight > node.clientHeight + 40) return node;
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  /**
   * Gemini virtualises long chats: older turns only exist in the DOM after
   * scrolling up. Walk to the top until the scroll height stops growing.
   */
  async function prepare(opts) {
    opts = opts || {};
    var first = document.querySelector('user-query, [data-turn-role="user"]');
    var scroller = first ? findScroller(first) : (document.querySelector('infinite-scroller') ||
      document.scrollingElement || document.documentElement);
    var lastHeight = -1;
    var stable = 0;

    for (var i = 0; i < (opts.maxRounds || 40); i++) {
      if (scroller.scrollTop <= 0 && i > 0) {
        scroller.scrollTop = 0;
      } else {
        scroller.scrollTop = 0;
      }
      await U.sleep(opts.stepMs || 350);
      var h = scroller.scrollHeight;
      if (h === lastHeight) {
        stable++;
        if (stable >= 2) break;
      } else {
        stable = 0;
        lastHeight = h;
      }
      if (opts.onProgress && i % 5 === 0) opts.onProgress({ loadedTurns: collectTurns(document).length });
    }
    return collectTurns(document).length;
  }

  async function getConversation(id, opts) {
    opts = opts || {};
    var conv = parseDom(document);
    if (id && conv.id && id !== conv.id) {
      throw new Error('Gemini conversation mismatch: page shows ' + conv.id + ', expected ' + id);
    }
    return conv;
  }

  async function downloadAttachment(attachment) {
    if (!attachment.sourceUrl) throw new Error('no image url');
    // lh3.googleusercontent.com accepts a size suffix; ask for a large but sane one.
    var url = attachment.sourceUrl.replace(/=s\d+.*$/, '=s2048').replace(/=w\d+.*$/, '=s2048');
    return TV.transfer.fetchBytes(url, { maxBytes: 25 * 1024 * 1024, mime: attachment.mime });
  }

  return {
    name: 'gemini',
    label: 'Gemini',
    matches: matches,
    parseDom: parseDom,
    listFromDom: listFromDom,
    ensureSidebar: ensureSidebar,
    prepare: prepare,
    getConversation: getConversation,
    downloadAttachment: downloadAttachment,
    collectTurns: collectTurns
  };
})();
