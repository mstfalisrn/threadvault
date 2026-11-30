'use strict';

/**
 * ThreadVault core test suite (no browser needed).
 * Loads the extension's classic scripts into the node global scope, exactly
 * the way the content script and the side panel load them, then exercises the
 * real code paths: ZIP writer, exporters, adapter payload mapping.
 *
 *   node test/run.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const os = require('os');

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

let passed = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) {
    passed++;
    console.log('  \x1b[32m✓\x1b[0m ' + name);
  } else {
    failures.push({ name, detail });
    console.log('  \x1b[31m✗\x1b[0m ' + name + (detail ? ' — ' + detail : ''));
  }
}

function eq(name, actual, expected) {
  ok(name, actual === expected, 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}

function section(title) {
  console.log('\n' + title);
}

/* ------------------------------- ZIP reader ------------------------------- */

function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('EOCD signature not found');

  const count = dv.getUint16(eocd + 10, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  const out = [];
  let p = cdOff;

  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad central directory header at ' + p);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = Buffer.from(bytes.buffer, bytes.byteOffset + p + 46, nameLen).toString('utf8');

    const lnameLen = dv.getUint16(localOff + 26, true);
    const lextraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lnameLen + lextraLen;
    const data = bytes.subarray(dataStart, dataStart + size);

    out.push({ name, size, crc, data, isDir: name.endsWith('/') });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/* ---------------------------------- tests --------------------------------- */

section('util');
eq('crc32("123456789") matches the reference vector', TV.zip.crc32(Buffer.from('123456789')).toString(16), 'cbf43926');
eq('slugify folds accented characters', U.slugify('Şirket İçi Ödeme Şeması'), 'sirket-ici-odeme-semasi');
eq('sanitizeFilename removes path separators', U.sanitizeFilename('../../etc/passwd'), 'etc-passwd');
eq('sanitizeFilename keeps the extension when truncating',
  U.sanitizeFilename('a'.repeat(200) + '.pdf').endsWith('.pdf'), true);
eq('bytesHuman formats KB', U.bytesHuman(20480), '20 KB');
eq('toDate treats small numbers as seconds', U.toDate(1764000000).toISOString(), '2025-11-24T16:00:00.000Z');
eq('toDate keeps large numbers as milliseconds', U.toDate(1764000000000).toISOString(), '2025-11-24T16:00:00.000Z');

section('markdown -> html');
const mdHtml = U.markdownToHtml([
  '# Heading',
  '',
  'A **bold** and `code` line.',
  '',
  '```js',
  'const a = 1 < 2;',
  '```',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '- bir',
  '- iki'
].join('\n'));
ok('renders heading', mdHtml.indexOf('<h1>Heading</h1>') >= 0);
ok('renders bold', mdHtml.indexOf('<strong>bold</strong>') >= 0);
ok('renders inline code', mdHtml.indexOf('<code>code</code>') >= 0);
ok('escapes code fenced html', mdHtml.indexOf('const a = 1 &lt; 2;') >= 0);
ok('renders table', mdHtml.indexOf('<table>') >= 0 && mdHtml.indexOf('<th>A</th>') >= 0);
ok('renders list', mdHtml.indexOf('<li>bir</li>') >= 0);

const xss1 = U.markdownToHtml('<script>alert(1)</script>');
ok('escapes raw script tags', xss1.indexOf('<script>') < 0, xss1);
const xss2 = U.markdownToHtml('[click](javascript:alert(1))');
ok('drops javascript: links', xss2.indexOf('javascript:') < 0, xss2);
const xss3 = U.markdownToHtml('![x](javascript:alert(1))');
ok('drops javascript: images', xss3.indexOf('<img') < 0, xss3);
const xss4 = U.markdownToHtml('<img src=x onerror=alert(1)>');
ok('escapes inline html img', xss4.indexOf('<img') < 0, xss4);

section('zip writer');
const zipFiles = [
  { path: 'conversations/01-test/conversation.md', data: '# merhaba\n' },
  { path: 'conversations/01-test/attachments/documento-ação.pdf', data: new Uint8Array([1, 2, 3, 4, 5]) },
  { path: 'conversations/01-test/attachments/empty.txt', data: '' },
  { path: 'index.html', data: '<!doctype html><p>ok</p>' },
  { path: 'dup.txt', data: 'first' },
  { path: 'dup.txt', data: 'second' }
];

const zipBytes = TV.zip.build(zipFiles, { now: new Date('2026-01-02T03:04:06Z') });
ok('produces a non-empty archive', zipBytes.length > 200, 'size=' + zipBytes.length);
eq('starts with the local header signature', Buffer.from(zipBytes.slice(0, 4)).toString('hex'), '504b0304');

const parsed = readZip(zipBytes);
const names = parsed.map((e) => e.name);

ok('adds parent directory entries', names.indexOf('conversations/') >= 0, names.join(','));
ok('keeps UTF-8 file names', names.indexOf('conversations/01-test/attachments/documento-ação.pdf') >= 0);
ok('de-duplicates identical paths', names.indexOf('dup-2.txt') >= 0 && names.indexOf('dup.txt') >= 0, names.join(','));
eq('entry count', parsed.filter((e) => !e.isDir).length, 6);

const mdEntry = parsed.find((e) => e.name === 'conversations/01-test/conversation.md');
eq('round-trips text content', Buffer.from(mdEntry.data).toString('utf8'), '# merhaba\n');
eq('round-trips binary content', Buffer.from(parsed.find((e) => e.name.indexOf('ação') >= 0).data).join(','), '1,2,3,4,5');
eq('CRCs are correct', parsed.every((e) => TV.zip.crc32(e.data) === e.crc), true);

const tmpZip = path.join(os.tmpdir(), 'threadvault-test-' + Date.now() + '.zip');
fs.writeFileSync(tmpZip, Buffer.from(zipBytes));
const unzipCheck = cp.spawnSync('unzip', ['-t', tmpZip], { encoding: 'utf8' });
ok('unzip -t accepts the archive', unzipCheck.status === 0, (unzipCheck.stdout || '').split('\n').slice(-3).join(' '));

// Independent validator: python's zipfile reads UTF-8 names without the
// CP437 mangling Info-ZIP's listing shows.
const pyCheck = cp.spawnSync('python3', ['-c', [
  'import json, sys, zipfile',
  'z = zipfile.ZipFile(sys.argv[1])',
  'bad = z.testzip()',
  'info = [(i.filename, i.file_size) for i in z.infolist()]',
  'data = z.read("conversations/01-test/attachments/documento-ação.pdf")',
  'print(json.dumps({"bad": bad, "names": [n for n, _ in info], "pdf": list(data)}))'
].join('\n'), tmpZip], { encoding: 'utf8' });

let pyResult = null;
try { pyResult = JSON.parse(pyCheck.stdout); } catch (e) { /* handled below */ }

ok('python zipfile validates the archive', pyCheck.status === 0 && pyResult && pyResult.bad === null,
  (pyCheck.stderr || '').split('\n')[0]);
ok('python decodes the UTF-8 file name', !!pyResult && pyResult.names.indexOf('conversations/01-test/attachments/documento-ação.pdf') >= 0);
ok('python reads the binary payload back', !!pyResult && pyResult.pdf.join(',') === '1,2,3,4,5');

fs.unlinkSync(tmpZip);

/* ------------------------------ fixtures --------------------------------- */

const chatgptPayload = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/chatgpt-conversation.json'), 'utf8'));
const claudePayload = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/claude-conversation.json'), 'utf8'));

section('chatgpt adapter');
const gptConv = TV.adapters.chatgpt.mapConversation(chatgptPayload);
eq('keeps only the active branch (6 messages)', gptConv.messages.length, 6);
eq('title', gptConv.title, 'Refactor a payments service');
eq('model from payload', gptConv.model, 'gpt-5');
eq('roles', gptConv.messages.map((m) => m.role).join(','), 'user,assistant,user,assistant,assistant,assistant');
ok('drops visually hidden nodes', gptConv.messages.every((m) => m.text.indexOf('gizli talimat') < 0));
ok('joins multimodal parts', gptConv.messages[2].text.indexOf('Look at this chart too') >= 0);
eq('collects the uploaded pdf', gptConv.messages[0].attachments[0].name, 'schema.pdf');
eq('collects the inline image', gptConv.messages[2].attachments[0].mime, 'image/png');
ok('image attachment carries the file id', gptConv.messages[2].attachments[0].id === 'file-img1');
ok('keeps code fences in assistant text', gptConv.messages[1].text.indexOf('```js') >= 0);

ok('hidden tool attachments are re-homed on the answer',
  gptConv.messages[1].attachments.some((a) => a.name === 'hidden.docx'),
  JSON.stringify(gptConv.messages[1].attachments.map((a) => a.name)));

const probe = TV.adapters.chatgpt.buildProbe(chatgptPayload);
ok('probe counts nodes', probe.nodes >= 8, probe.nodes);
ok('probe lists file ids', probe.fileIds.indexOf('file-img1') >= 0, probe.fileIds);
ok('probe keeps attachment structure',
  probe.hits.some((h) => (h.attachments || []).some((a) => a.name === 'hidden.docx')),
  JSON.stringify(probe.hits.map((h) => h.node)));
ok('probe flags hidden nodes', probe.hits.some((h) => h.hidden));

section('continuation prompt');
const prompt = TV.exporters.continuePrompt([
  { title: 'Refactor a payments service', source: 'chatgpt', messages: 135, attachments: 25, dateLabel: '2026-11-29' },
  { title: 'Database tuning', source: 'claude', messages: 12, attachments: 0, dateLabel: '2026-11-28' }
], { dateLabel: '2026-11-29' });
ok('prompt names the assistant', /with ChatGPT, Claude/.test(prompt));
ok('prompt lists both conversations',
  prompt.indexOf('Refactor a payments service') >= 0 && prompt.indexOf('Database tuning') >= 0);
ok('prompt tells the model to continue', /Continue the work from that point/.test(prompt));
ok('prompt forbids inventing missing content', /instead of inventing it/.test(prompt));
ok('prompt reports message counts', prompt.indexOf('| 135 |') >= 0 && prompt.indexOf('| 12 |') >= 0);

section('claude adapter');
const claudeConv = TV.adapters.claude.mapConversation(claudePayload);
eq('message count', claudeConv.messages.length, 2);
eq('human -> user role', claudeConv.messages[0].role, 'user');
eq('assistant role', claudeConv.messages[1].role, 'assistant');
eq('title', claudeConv.title, 'Database migration strategy');
ok('keeps extracted document text', claudeConv.messages[0].attachments[0].extractedText.indexOf('CREATE TABLE') >= 0);
ok('renders tool calls', claudeConv.messages[1].text.indexOf('Tool call') >= 0);
eq('collects files[] entries', claudeConv.messages[1].attachments[0].name, 'plan.pdf');

section('exporters');
const conv = M.finalize({
  source: 'chatgpt',
  id: 'conv-abc123',
  title: 'Refactor a payments service',
  url: 'https://chatgpt.com/c/conv-abc123',
  model: 'gpt-5',
  createdAt: '2025-11-24T15:20:00.000Z',
  messages: gptConv.messages.map((m) => Object.assign({}, m, {
    attachments: m.attachments.map((a) => Object.assign({}, a, { path: 'attachments/' + a.name }))
  }))
});

const md = X.markdown(conv, { exportedAt: new Date('2026-01-02T03:04:06Z') });
ok('markdown has front matter', md.startsWith('---\ntitle: "Refactor a payments service"'));
ok('markdown has a message heading', md.indexOf('## 1 · User') >= 0);
ok('markdown links attachments', md.indexOf('[schema.pdf](attachments/schema.pdf)') >= 0);
ok('markdown keeps code blocks', md.indexOf('```js') >= 0);
ok('markdown states the message count', md.indexOf('messages: ' + gptConv.messages.length) >= 0);

const html = X.html(conv, { exportedAt: new Date('2026-01-02T03:04:06Z') });
ok('html is a full document', html.startsWith('<!doctype html>'));
ok('html escapes script injection', html.indexOf('<script>alert(\'x\')</script>') < 0);
ok('html includes the escaped payload instead', html.indexOf("&lt;script&gt;alert") >= 0);
ok('html embeds inline styles only', html.indexOf('<link rel="stylesheet"') < 0);
ok('html lists attachments', html.indexOf('schema.pdf</a>') >= 0);
ok('html has no external scripts', html.indexOf('<script') < 0);

const jsonOut = JSON.parse(X.json(conv, { exportedAt: new Date('2026-01-02T03:04:06Z') }));
eq('json schema tag', jsonOut.schema, 'threadvault.conversation/1');
eq('json message count', jsonOut.conversation.messages.length, gptConv.messages.length);
eq('json stats', jsonOut.conversation.stats.attachments, 3);
ok('json has no raw bytes', JSON.stringify(jsonOut).indexOf('dataBase64') < 0);

const indexHtml = X.indexHtml([{ dir: 'conversations/01-x', title: 'A <b>', source: 'claude', dateLabel: '2026-01-01', messages: 3, attachments: 1 }], { stamp: '20260102-0304' });
ok('index escapes titles', indexHtml.indexOf('A &lt;b&gt;') >= 0);
ok('index links the conversation', indexHtml.indexOf('conversations/01-x/conversation.html') >= 0);

section('sandbox file references');
const gptConvWithLinks = TV.adapters.chatgpt.mapConversation(JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/chatgpt-conversation.json'), 'utf8')));
const refs = TV.adapters.chatgpt.sandboxRefs(gptConvWithLinks);
eq('finds every sandbox file', refs.length, 3);
eq('keeps the file name', refs[0].name, 'spec.docx');
eq('keeps the message index', typeof refs[0].messageIndex, 'number');

section('file type detection');
(async () => {
  const pdfBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'test/fixtures/sample-document.pdf')));
  const docxBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'test/fixtures/sample.docx')));
  const xlsxBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'test/fixtures/sample.xlsx')));
  const pptxBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'test/fixtures/sample.pptx')));

  eq('pdf sniffed from magic bytes', TV.filetype.sniff(pdfBytes).ext, 'pdf');
  eq('png sniffed from magic bytes', TV.filetype.sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10])).ext, 'png');
  eq('plain text sniffed as text', TV.filetype.sniff(new TextEncoder().encode('hello world\n')).kind, 'text');

  const docxKind = await TV.filetype.identify(docxBytes, 'image-1.png');
  eq('docx recognised inside a zip', docxKind.ext, 'docx');
  eq('mislabelled png is renamed to docx', TV.filetype.reconcileName('image-1.png', docxKind), 'image-1.docx');
  eq('xlsx recognised inside a zip', (await TV.filetype.identify(xlsxBytes, 'x')).ext, 'xlsx');
  eq('pptx recognised inside a zip', (await TV.filetype.identify(pptxBytes, 'x')).ext, 'pptx');
  eq('matching names are left alone', TV.filetype.reconcileName('report.docx', docxKind), 'report.docx');

  section('document text extraction');
  const docxText = (await TV.docparse.extract('sample.docx', docxBytes)).text;
  ok('docx heading becomes markdown', docxText.indexOf('# Payments Refactor') >= 0, docxText);
  ok('docx bold run kept', docxText.indexOf('**idempotency**') >= 0);
  ok('docx entities decoded', docxText.indexOf('and how to measure it') >= 0);
  ok('docx list kept as bullets', docxText.indexOf('- Expand\n- Migrate\n- Contract') >= 0, docxText);
  ok('docx table converted', docxText.indexOf('| Step | Duration |') >= 0);

  const xlsxText = (await TV.docparse.extract('sample.xlsx', xlsxBytes)).text;
  ok('xlsx shared strings resolved', xlsxText.indexOf('| payments | 42 | ok |') >= 0, xlsxText);
  ok('xlsx header row present', xlsxText.indexOf('| Kalem | Adet | Durum |') >= 0);
  ok('xlsx inline strings resolved', xlsxText.indexOf('| refunds | 7 |') >= 0);

  const pptxText = (await TV.docparse.extract('sample.pptx', pptxBytes)).text;
  ok('pptx slides separated', pptxText.indexOf('## Slide 1') >= 0 && pptxText.indexOf('## Slide 2') >= 0, pptxText);
  ok('pptx bullets present', pptxText.indexOf('- Migration plan') >= 0);

  eq('images produce no extracted text', await TV.docparse.extract('x.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null);
  eq('pdf is left to the original file', await TV.docparse.extract('x.pdf', pdfBytes), null);

  section('adapters registry');
eq('picks chatgpt', TV.adapters.pick({ hostname: 'chatgpt.com' }).name, 'chatgpt');
eq('picks claude', TV.adapters.pick({ hostname: 'claude.ai' }).name, 'claude');
eq('picks gemini', TV.adapters.pick({ hostname: 'gemini.google.com' }).name, 'gemini');
eq('rejects unknown hosts', TV.adapters.pick({ hostname: 'example.com' }), null);

/* -------------------------------- summary -------------------------------- */

  console.log('\n' + '-'.repeat(52));
  if (!failures.length) {
    console.log('\x1b[32mAll ' + passed + ' checks passed.\x1b[0m');
    process.exit(0);
  }
  console.log('\x1b[31m' + failures.length + ' of ' + (passed + failures.length) + ' checks failed:\x1b[0m');
  failures.forEach((f) => console.log('  · ' + f.name + (f.detail ? ' — ' + f.detail : '')));
  process.exit(1);
})().catch((err) => {
  console.error('\x1b[31mtest runner crashed:\x1b[0m', err);
  process.exit(1);
});
