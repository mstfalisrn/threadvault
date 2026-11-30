/* ThreadVault — Markdown / HTML / JSON exporters */
var TV = globalThis.TV || (globalThis.TV = {});

TV.exporters = (function () {
  'use strict';

  var U = TV.util;
  var M = TV.model;
  var GENERATOR = 'ThreadVault ' + (function () {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest) {
        return chrome.runtime.getManifest().version;
      }
    } catch (e) { /* ignore */ }
    return '1.1.1';
  })();

  var SOURCE_LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', unknown: 'Web chat' };
  var ROLE_LABEL = { user: 'User', assistant: 'Assistant', system: 'System', tool: 'Tool' };

  function roleLabel(role) {
    return ROLE_LABEL[role] || (role ? role.charAt(0).toUpperCase() + role.slice(1) : 'Message');
  }

  function sourceLabel(source) {
    return SOURCE_LABEL[source] || source || 'Web chat';
  }

  function yamlValue(value) {
    var s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function attachmentPath(a) {
    return a.path || ('attachments/' + U.sanitizeFilename(a.name, 'file'));
  }

  /* ------------------------------ Markdown ------------------------------ */

  function markdown(conv, opts) {
    opts = opts || {};
    var c = M.finalize(conv);
    var s = M.stats(c);
    var stamp = opts.exportedAt instanceof Date ? opts.exportedAt.toISOString() : (opts.exportedAt || new Date().toISOString());
    var L = [];

    L.push('---');
    L.push('title: ' + yamlValue(c.title));
    L.push('source: ' + (c.source || 'unknown'));
    L.push('conversation_id: ' + yamlValue(c.id));
    if (c.url) L.push('url: ' + yamlValue(c.url));
    if (c.model) L.push('model: ' + yamlValue(c.model));
    if (c.createdAt) L.push('created: ' + yamlValue(c.createdAt));
    if (c.updatedAt) L.push('updated: ' + yamlValue(c.updatedAt));
    L.push('messages: ' + s.messages);
    L.push('attachments: ' + s.attachments);
    L.push('exported: ' + yamlValue(stamp));
    L.push('generator: ' + yamlValue(GENERATOR));
    L.push('---');
    L.push('');
    L.push('# ' + c.title);
    L.push('');
    L.push('> **Source:** ' + sourceLabel(c.source) +
      (c.model ? ' · **Model:** ' + c.model : '') +
      ' · **Messages:** ' + s.messages +
      (s.attachments ? ' · **Attachments:** ' + s.attachments : ''));
    if (c.createdAt) {
      L.push('> ');
      L.push('> **Started:** ' + U.fmtDateTime(c.createdAt) + (c.url ? ' · ' + c.url : ''));
    }
    L.push('');

    c.messages.forEach(function (m, i) {
      L.push('---');
      L.push('');
      L.push('## ' + (i + 1) + ' · ' + roleLabel(m.role) + (m.model ? ' · ' + m.model : ''));
      if (m.createdAt) {
        L.push('');
        L.push('*' + U.fmtDateTime(m.createdAt) + '*');
      }
      L.push('');
      L.push(m.text || '*(empty message)*');
      L.push('');
      if (m.attachments && m.attachments.length) {
        L.push('**Attachments**');
        L.push('');
        m.attachments.forEach(function (a) {
          var meta = [a.mime || U.mimeFromName(a.name), a.size ? U.bytesHuman(a.size) : '']
            .filter(Boolean).join(', ');
          var kind = U.isImageName(a.name, a.mime) ? 'Image' : 'Document';
          L.push('- ' + kind + ': [' + (a.name || 'file') + '](' + attachmentPath(a) + ')' +
            (meta ? ' — ' + meta : ''));
          if (a.note) L.push('  - ' + a.note);
        });
        L.push('');
        m.attachments.forEach(function (a) {
          if (!a.extractedText) return;
          var body = String(a.extractedText).replace(/\r\n?/g, '\n').trim();
          var clipped = body.length > 20000;
          if (clipped) body = body.slice(0, 20000) + '\n\n[… truncated, full text in conversation.json]';
          L.push('**Extracted text — ' + (a.name || 'file') + '**');
          L.push('');
          L.push('```text');
          L.push(body);
          L.push('```');
          L.push('');
        });
      }
      if (m.citations && m.citations.length) {
        L.push('**Sources**');
        L.push('');
        m.citations.forEach(function (cite, ci) {
          L.push((ci + 1) + '. [' + (cite.title || cite.url || 'source') + '](' + cite.url + ')');
        });
        L.push('');
      }
    });

    if (c.warnings && c.warnings.length) {
      L.push('---');
      L.push('');
      L.push('## Export notes');
      L.push('');
      c.warnings.forEach(function (w) { L.push('- ' + w); });
      L.push('');
    }

    return L.join('\n').replace(/\n{4,}/g, '\n\n\n');
  }

  /* -------------------------------- HTML -------------------------------- */

  var CSS = [
    ':root{color-scheme:light dark;--bg:#ffffff;--fg:#1c1b21;--muted:#6b6776;--line:#e5e2ea;',
    '--user:#f4f2ff;--userb:#ddd6fe;--asst:#ffffff;--code:#1b1b21;--codetx:#f2f2f7;--link:#5b3df5}',
    '@media (prefers-color-scheme:dark){:root{--bg:#141318;--fg:#eceaf2;--muted:#9a95a8;--line:#2c2a35;',
    '--user:#1e1b2e;--userb:#3a2f66;--asst:#191820;--code:#0d0d12;--codetx:#e8e6f0;--link:#a594ff}}',
    '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);',
    'font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif}',
    '.wrap{max-width:860px;margin:0 auto;padding:40px 22px 80px}',
    'header.doc{border-bottom:1px solid var(--line);padding-bottom:22px;margin-bottom:30px}',
    'header.doc h1{font-size:1.7rem;line-height:1.25;margin:0 0 10px}',
    '.meta{color:var(--muted);font-size:.875rem;display:flex;flex-wrap:wrap;gap:6px 16px}',
    '.meta a{color:var(--link);text-decoration:none}',
    'article.msg{border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:0 0 18px;background:var(--asst)}',
    'article.msg.user{background:var(--user);border-color:var(--userb)}',
    '.role{display:flex;align-items:center;gap:10px;font-size:.8rem;letter-spacing:.04em;',
    'text-transform:uppercase;color:var(--muted);margin-bottom:10px;font-weight:600}',
    '.role .n{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;',
    'border-radius:7px;background:var(--line);color:var(--fg);font-size:.7rem;letter-spacing:0}',
    '.body>*:first-child{margin-top:0}.body>*:last-child{margin-bottom:0}',
    '.body h1,.body h2,.body h3,.body h4{line-height:1.3;margin:1.4em 0 .5em}',
    '.body p{margin:.7em 0}.body ul,.body ol{margin:.6em 0;padding-left:1.4em}',
    '.body a{color:var(--link)}',
    '.body code{background:rgba(128,128,128,.16);padding:.12em .38em;border-radius:5px;font-size:.9em;',
    'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
    '.body pre{background:var(--code);color:var(--codetx);padding:14px 16px;border-radius:10px;',
    'overflow:auto;font-size:.86rem;line-height:1.5}',
    '.body pre code{background:none;padding:0;color:inherit;font-size:inherit}',
    '.body blockquote{margin:.8em 0;padding:.1em 0 .1em 14px;border-left:3px solid var(--line);color:var(--muted)}',
    '.body table{border-collapse:collapse;width:100%;margin:.9em 0;font-size:.92rem;display:block;overflow:auto}',
    '.body th,.body td{border:1px solid var(--line);padding:7px 10px;text-align:left;vertical-align:top}',
    '.body th{background:rgba(128,128,128,.07);font-weight:600}',
    '.body img{max-width:100%;height:auto;border-radius:8px}',
    '.atts{margin-top:16px;border-top:1px dashed var(--line);padding-top:12px}',
    '.atts h4{margin:0 0 8px;font-size:.78rem;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}',
    '.atts ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}',
    '.atts li{font-size:.9rem}.atts a{color:var(--link);text-decoration:none}',
    '.atts a:hover{text-decoration:underline}.atts .sz{color:var(--muted);font-size:.8rem;margin-left:6px}',
    '.atts details{margin-top:8px;font-size:.86rem;color:var(--muted)}',
    '.atts summary{cursor:pointer}.atts pre{white-space:pre-wrap;max-height:280px;overflow:auto;',
    'background:rgba(128,128,128,.08);color:inherit;padding:10px;border-radius:8px}',
    'footer.doc{margin-top:40px;padding-top:16px;border-top:1px solid var(--line);',
    'color:var(--muted);font-size:.8rem}',
    '@media print{body{background:#fff;color:#000}article.msg{break-inside:avoid;page-break-inside:avoid}',
    '.atts details{display:none}header.doc a{color:inherit}}'
  ].join('');

  function html(conv, opts) {
    opts = opts || {};
    var c = M.finalize(conv);
    var s = M.stats(c);
    var out = [];
    out.push('<!doctype html>');
    out.push('<html lang="en"><head><meta charset="utf-8">');
    out.push('<meta name="viewport" content="width=device-width,initial-scale=1">');
    out.push('<title>' + U.escapeHtml(c.title) + ' — ' + sourceLabel(c.source) + '</title>');
    out.push('<meta name="generator" content="' + U.escapeHtml(GENERATOR) + '">');
    if (c.createdAt) out.push('<meta name="created" content="' + U.escapeHtml(String(c.createdAt)) + '">');
    out.push('<style>' + CSS + '</style></head><body><div class="wrap">');

    out.push('<header class="doc"><h1>' + U.escapeHtml(c.title) + '</h1><div class="meta">');
    out.push('<span>' + U.escapeHtml(sourceLabel(c.source)) + '</span>');
    if (c.model) out.push('<span>' + U.escapeHtml(c.model) + '</span>');
    out.push('<span>' + s.messages + ' messages</span>');
    if (s.attachments) out.push('<span>' + s.attachments + ' attachments</span>');
    if (c.createdAt) out.push('<span>' + U.escapeHtml(U.fmtDateTime(c.createdAt)) + '</span>');
    if (c.url) out.push('<a href="' + U.escapeHtml(c.url) + '" target="_blank" rel="noopener">original conversation</a>');
    out.push('</div></header><main>');

    c.messages.forEach(function (m, i) {
      out.push('<article class="msg ' + (m.role === 'user' ? 'user' : m.role) + '">');
      out.push('<div class="role"><span class="n">' + (i + 1) + '</span>' + U.escapeHtml(roleLabel(m.role)) +
        (m.model ? ' · ' + U.escapeHtml(m.model) : '') +
        (m.createdAt ? ' · ' + U.escapeHtml(U.fmtDateTime(m.createdAt)) : '') + '</div>');
      out.push('<div class="body">' + U.markdownToHtml(m.text || '') + '</div>');
      if (m.attachments && m.attachments.length) {
        out.push('<div class="atts"><h4>Attachments</h4><ul>');
        m.attachments.forEach(function (a) {
          var href = attachmentPath(a).split('/').map(encodeURIComponent).join('/');
          out.push('<li><a href="' + href + '" download>' + U.escapeHtml(a.name || 'file') + '</a>' +
            (a.size ? '<span class="sz">' + U.bytesHuman(a.size) + '</span>' : '') +
            (a.note ? '<span class="sz">' + U.escapeHtml(a.note) + '</span>' : '') + '</li>');
        });
        out.push('</ul>');
        m.attachments.forEach(function (a) {
          if (!a.extractedText) return;
          out.push('<details><summary>Extracted text — ' + U.escapeHtml(a.name || 'file') + '</summary>' +
            '<pre>' + U.escapeHtml(U.truncate(a.extractedText, 200000)) + '</pre></details>');
        });
        out.push('</div>');
      }
      if (m.citations && m.citations.length) {
        out.push('<div class="atts"><h4>Sources</h4><ul>');
        m.citations.forEach(function (cite) {
          out.push('<li><a href="' + U.escapeHtml(cite.url || '#') + '" target="_blank" rel="noopener">' +
            U.escapeHtml(cite.title || cite.url || 'source') + '</a></li>');
        });
        out.push('</ul></div>');
      }
      out.push('</article>');
    });

    out.push('</main><footer class="doc">Exported ' + U.escapeHtml(U.fmtDateTime(opts.exportedAt || new Date())) +
      ' · ' + U.escapeHtml(GENERATOR) + '</footer></div></body></html>');
    return out.join('\n');
  }

  /* -------------------------------- JSON -------------------------------- */

  function json(conv, opts) {
    opts = opts || {};
    var c = M.finalize(conv);
    var payload = {
      schema: 'threadvault.conversation/1',
      generator: GENERATOR,
      exportedAt: (opts.exportedAt instanceof Date ? opts.exportedAt.toISOString() : opts.exportedAt) || new Date().toISOString(),
      conversation: {
        source: c.source,
        id: c.id,
        title: c.title,
        url: c.url,
        model: c.model,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        stats: M.stats(c),
        warnings: c.warnings,
        meta: c.meta,
        messages: c.messages.map(function (m) {
          return {
            id: m.id,
            role: m.role,
            createdAt: m.createdAt,
            model: m.model,
            text: m.text,
            attachments: (m.attachments || []).map(function (a) {
              return {
                name: a.name,
                mime: a.mime || U.mimeFromName(a.name),
                size: a.size || (a.data ? a.data.length : 0),
                path: a.path || null,
                sourceUrl: a.sourceUrl || null,
                note: a.note || null,
                extractedText: a.extractedText || null
              };
            }),
            citations: m.citations || []
          };
        })
      }
    };
    return JSON.stringify(payload, null, 2);
  }

  /* ----------------------------- Archive index ----------------------------- */

  function indexHtml(entries, opts) {
    opts = opts || {};
    var rows = entries.map(function (e) {
      return '<tr><td><a href="' + encodeURI(e.dir) + '/conversation.html">' + U.escapeHtml(e.title) + '</a></td>' +
        '<td>' + U.escapeHtml(sourceLabel(e.source)) + '</td>' +
        '<td>' + U.escapeHtml(e.dateLabel || '') + '</td>' +
        '<td class="num">' + e.messages + '</td>' +
        '<td class="num">' + e.attachments + '</td></tr>';
    }).join('');
    return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>ThreadVault export — ' + U.escapeHtml(opts.stamp || '') + '</title>' +
      '<style>:root{color-scheme:light dark}body{margin:0;padding:36px 22px;font:15px/1.6 ' +
      '-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;background:#fff;color:#1c1b21}' +
      '@media (prefers-color-scheme:dark){body{background:#141318;color:#eceaf2}a{color:#a594ff}' +
      'th{border-color:#2c2a35}td{border-color:#2c2a35}}' +
      'h1{font-size:1.35rem;margin:0 0 4px}p.sub{color:#6b6776;margin:0 0 24px;font-size:.9rem}' +
      'table{border-collapse:collapse;width:100%;max-width:900px}' +
      'th,td{border-bottom:1px solid #e5e2ea;padding:9px 10px;text-align:left;vertical-align:top}' +
      'th{font-size:.75rem;letter-spacing:.05em;text-transform:uppercase;color:#6b6776}' +
      'td.num{text-align:right;font-variant-numeric:tabular-nums;width:90px}' +
      'a{color:#5b3df5;text-decoration:none}a:hover{text-decoration:underline}</style></head><body>' +
      '<h1>ThreadVault export</h1><p class="sub">' + entries.length + ' conversations · ' +
      U.escapeHtml(opts.stamp || '') + ' · ' + U.escapeHtml(GENERATOR) + '</p>' +
      '<table><thead><tr><th>Conversation</th><th>Source</th><th>Date</th><th>Msgs</th><th>Files</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></body></html>';
  }

  /**
   * A ready-to-paste continuation prompt. Drop the archive into a new chat, hand
   * the model this file, and it knows what it is looking at and what to do next.
   */
  function continuePrompt(entries, opts) {
    opts = opts || {};
    var list = entries || [];
    var sources = [];
    list.forEach(function (e) {
      var name = sourceLabel(e.source) || 'an AI assistant';
      if (sources.indexOf(name) < 0) sources.push(name);
    });
    if (!sources.length) sources = ['an AI assistant'];

    var out = [];
    out.push('# Continuation prompt');
    out.push('');
    out.push('Paste this file (or point the model at it) together with the archive folder.');
    out.push('');
    out.push('---');
    out.push('');
    out.push('You are continuing work that was started in another AI chat. The attached archive is an');
    out.push('export of ' + list.length + ' conversation(s) with ' + sources.join(', ') +
      ', taken on ' + (opts.dateLabel || 'the export date') + '.');
    out.push('');
    out.push('## What the archive contains');
    out.push('');
    out.push('- `conversations/<NN-slug>/conversation.md` — the full transcript, in order');
    out.push('- `conversations/<NN-slug>/conversation.html` — the same transcript, rendered');
    out.push('- `conversations/<NN-slug>/conversation.json` — messages, metadata, attachment references');
    out.push('- `conversations/<NN-slug>/attachments/` — every exchanged file, original bytes');
    out.push('- `conversations/<NN-slug>/documents/` — documents written in the chat, as plain text');
    out.push('- `index.html` — an overview of the export');
    out.push('');
    out.push('## The conversations');
    out.push('');
    out.push('| # | Title | Source | Messages | Files | Date |');
    out.push('|---|-------|--------|----------|-------|------|');
    list.forEach(function (e, i) {
      out.push('| ' + (i + 1) + ' | ' + String(e.title || 'Untitled').replace(/\|/g, '\\|') +
        ' | ' + (sourceLabel(e.source) || '') +
        ' | ' + (e.messages || 0) + ' | ' + (e.attachments || 0) +
        ' | ' + (e.dateLabel || '') + ' |');
    });
    out.push('');
    out.push('## Your task');
    out.push('');
    out.push('1. Read the transcripts and the documents they produced before answering anything.');
    out.push('2. Summarise what was decided, what is still open, and which constraints apply.');
    out.push('3. Continue the work from that point: keep the established terminology and the');
    out.push('   decisions already made, and do not redo settled parts unless asked.');
    out.push('4. When you write files, keep the names used in the archive so references stay valid.');
    out.push('5. If something is missing from the archive, say it is missing instead of inventing it.');
    out.push('');
    out.push('## Ground rules');
    out.push('');
    out.push('- The archive is the source of truth.');
    out.push('- Some produced files may exist only as preview images inside an attachment; say so');
    out.push('  rather than guessing their text.');
    out.push('- Do not assume access to the original account or to files that are not in the archive.');
    out.push('');
    return out.join('\n');
  }

  function readme(entries, opts) {
    opts = opts || {};
    var L = [];
    L.push('ThreadVault export');
    L.push('=================');
    L.push('');
    L.push('Conversations: ' + entries.length);
    L.push('Exported at:   ' + U.fmtDateTime(opts.exportedAt || new Date()));
    L.push('');
    L.push('Layout');
    L.push('------');
    L.push('  index.html                    Browsable index of every conversation');
    L.push('  export.json                   Machine-readable manifest');
    L.push('  conversations/<n>-<slug>/     One folder per conversation');
    L.push('    conversation.md             Markdown (front matter + full transcript)');
    L.push('    conversation.html           Standalone HTML (no assets required)');
    L.push('    conversation.json           Structured transcript');
    L.push('    attachments/                Original uploaded files');
    L.push('');
    L.push('Notes');
    L.push('-----');
    L.push('  • Everything here was produced locally by the ThreadVault extension.');
    L.push('  • Files under attachments/ are the originals as served to the browser;');
    L.push('    nothing was re-encoded.');
    L.push('  • Where the source application exposed extracted text for a document,');
    L.push('    it is embedded in conversation.md and conversation.html.');
    L.push('');
    L.push('Conversations');
    L.push('-------------');
    entries.forEach(function (e, i) {
      L.push('  ' + (i + 1) + '. ' + e.title + '  [' + sourceLabel(e.source) + ']');
      L.push('     ' + e.dir + '/conversation.html');
    });
    L.push('');
    return L.join('\n');
  }

  return {
    markdown: markdown,
    html: html,
    json: json,
    indexHtml: indexHtml,
    continuePrompt: continuePrompt,
    readme: readme,
    sourceLabel: sourceLabel,
    roleLabel: roleLabel
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.exporters;
