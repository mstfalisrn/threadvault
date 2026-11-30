'use strict';

/**
 * Builds a sample archive from the test fixtures, so the output format can be
 * inspected without touching a real account.
 *
 *   node test/demo.js [outfile]
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function load(rel) {
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), { filename: rel });
}

load('src/core/util.js');
load('src/core/model.js');
load('src/core/zip.js');
load('src/core/exporters.js');
load('src/core/unzip.js');
load('src/core/filetype.js');
load('src/core/docparse.js');
load('src/adapters/chatgpt.js');
load('src/adapters/claude.js');
load('src/adapters/gemini.js');
load('src/adapters/index.js');

const TV = globalThis.TV;
const U = TV.util;
const M = TV.model;
const X = TV.exporters;

const gpt = TV.adapters.chatgpt.mapConversation(
  JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/chatgpt-conversation.json'), 'utf8')));
const claude = TV.adapters.claude.mapConversation(
  JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/claude-conversation.json'), 'utf8')));

const pdf = fs.readFileSync(path.join(ROOT, 'test/fixtures/sample-document.pdf'));

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

const docx = fs.readFileSync(path.join(ROOT, 'test/fixtures/sample.docx'));

(async () => {
  gpt.messages[0].attachments[0].dataBase64 = U.bytesToBase64(new Uint8Array(pdf));
  gpt.messages[0].attachments[0].size = pdf.length;

  gpt.messages[2].attachments[0].dataBase64 = U.bytesToBase64(new Uint8Array(png));
  gpt.messages[2].attachments[0].size = png.length;

  // A Word document that arrived behind an image label — the bug this fixes.
  const extracted = await TV.docparse.extract('spec.docx', new Uint8Array(docx));
  gpt.messages[2].attachments.push({
    id: 'file-docx',
    name: 'spec.docx',
    mime: TV.filetype.MIME.docx,
    size: docx.length,
    kind: 'document',
    dataBase64: U.bytesToBase64(new Uint8Array(docx)),
    extractedText: extracted ? extracted.text : '',
    extractionFormat: 'docx',
    note: 'type corrected from bytes (was image-2.png)'
  });

  const conversations = [gpt, claude];
  const exportedAt = new Date();
  const files = [];
  const indexEntries = [];
  const manifest = [];

  conversations.forEach((rawConv, i) => {
    const conv = M.finalize(rawConv);
    const dir = 'conversations/' + String(i + 1).padStart(2, '0') + '-' + U.slugify(conv.title, 60);
    const used = Object.create(null);
    let count = 0;

    conv.messages.forEach((m) => {
      (m.attachments || []).forEach((a) => {
        const base = U.sanitizeFilename(a.name || 'attachment', 'attachment');
        a.path = U.uniquePath(used, 'attachments/' + base);
        count++;
        if (a.dataBase64) {
          files.push({ path: dir + '/' + a.path, data: U.base64ToBytes(a.dataBase64), mtime: exportedAt });
        }
      });
    });

    files.push({ path: dir + '/conversation.md', data: X.markdown(conv, { exportedAt }) });
    files.push({ path: dir + '/conversation.html', data: X.html(conv, { exportedAt }) });
    files.push({ path: dir + '/conversation.json', data: X.json(conv, { exportedAt }) });

    const stats = M.stats(conv);
    indexEntries.push({
      dir,
      title: conv.title,
      source: conv.source,
      dateLabel: conv.createdAt ? U.fmtDate(conv.createdAt) : '',
      messages: stats.messages,
      attachments: count
    });
    manifest.push({ dir, id: conv.id, title: conv.title, source: conv.source, stats });
  });

  const stamp = U.fmtStamp(exportedAt);
  files.push({ path: 'index.html', data: X.indexHtml(indexEntries, { stamp }) });
  files.push({ path: 'README.txt', data: X.readme(indexEntries, { exportedAt }) });
  files.push({
    path: 'export.json',
    data: JSON.stringify({ schema: 'threadvault.export/1', conversations: manifest }, null, 2)
  });

  const out = process.argv[2] || path.join(ROOT, 'dist', 'threadvault-demo.zip');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const bytes = TV.zip.build(files);
  fs.writeFileSync(out, Buffer.from(bytes));
  console.log('wrote ' + out + ' (' + files.length + ' files, ' + bytes.length + ' bytes)');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
