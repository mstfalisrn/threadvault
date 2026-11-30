/* ThreadVault — canonical conversation model + normalizers */
var TV = globalThis.TV || (globalThis.TV = {});

TV.model = (function () {
  'use strict';

  var ROLES = { user: 'user', human: 'user', assistant: 'assistant', ai: 'assistant', bot: 'assistant', system: 'system', tool: 'tool' };

  function normalizeRole(role) {
    var r = String(role || '').toLowerCase().trim();
    return ROLES[r] || r || 'assistant';
  }

  function emptyConversation(partial) {
    return {
      source: partial && partial.source || 'unknown',
      id: partial && partial.id || '',
      title: (partial && partial.title) || 'Untitled conversation',
      url: (partial && partial.url) || '',
      model: (partial && partial.model) || '',
      createdAt: (partial && partial.createdAt) || null,
      updatedAt: (partial && partial.updatedAt) || null,
      messages: (partial && partial.messages) || [],
      warnings: (partial && partial.warnings) || [],
      meta: (partial && partial.meta) || {}
    };
  }

  function makeMessage(partial) {
    var p = partial || {};
    return {
      id: p.id || '',
      role: normalizeRole(p.role),
      createdAt: p.createdAt || null,
      model: p.model || '',
      text: typeof p.text === 'string' ? p.text : '',
      blocks: p.blocks || [],
      attachments: p.attachments || [],
      citations: p.citations || []
    };
  }

  /** Final tidy-up before export: drop empty messages, trim trailing spaces. */
  function finalize(conv) {
    var c = emptyConversation(conv);
    c.title = String(c.title || '').trim() || 'Untitled conversation';
    c.messages = c.messages
      .map(makeMessage)
      .map(function (m) {
        m.text = String(m.text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
        return m;
      })
      .filter(function (m) {
        return m.text || m.attachments.length || m.blocks.length;
      });
    return c;
  }

  function stats(conv) {
    var counts = { user: 0, assistant: 0, system: 0, tool: 0, other: 0 };
    var chars = 0;
    var attachments = 0;
    var bytes = 0;
    conv.messages.forEach(function (m) {
      if (counts[m.role] === undefined) counts.other++;
      else counts[m.role]++;
      chars += (m.text || '').length;
      attachments += (m.attachments || []).length;
      (m.attachments || []).forEach(function (a) { bytes += a.size || (a.data ? a.data.length : 0); });
    });
    return {
      messages: conv.messages.length,
      userMessages: counts.user,
      assistantMessages: counts.assistant,
      otherMessages: counts.system + counts.tool + counts.other,
      characters: chars,
      attachments: attachments,
      attachmentBytes: bytes
    };
  }

  function allAttachments(conv) {
    var out = [];
    conv.messages.forEach(function (m, mi) {
      (m.attachments || []).forEach(function (a, ai) {
        out.push({ messageIndex: mi, attachmentIndex: ai, attachment: a });
      });
    });
    return out;
  }

  return {
    emptyConversation: emptyConversation,
    makeMessage: makeMessage,
    normalizeRole: normalizeRole,
    finalize: finalize,
    stats: stats,
    allAttachments: allAttachments
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.model;
