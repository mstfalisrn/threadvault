#!/usr/bin/env python3
"""
ThreadVault end-to-end test.

Loads the *real* extension into Chrome (headless=new), serves mocked
chatgpt.com / gemini.google.com pages through Playwright routing, and drives
the side panel UI exactly like a user would. Attachments are downloaded from a
local HTTP server so the service-worker byte path is exercised for real.

    python3 test/e2e.py
"""

import base64
import glob
import hashlib
import json
import os
import shutil
import socket
import sys
import tempfile
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def _find_chrome():
    """Browser to drive: $TV_CHROME, else a Playwright download, else a system Chrome."""
    env = os.environ.get("TV_CHROME")
    if env:
        return env
    for pattern in ("~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome",
                    "~/.cache/ms-playwright/chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium"):
        hits = sorted(glob.glob(os.path.expanduser(pattern)))
        if hits:
            return hits[-1]
    for name in ("google-chrome", "chromium", "chromium-browser"):
        path = shutil.which(name)
        if path:
            return path
    raise SystemExit("No Chrome found — set TV_CHROME to a Chrome/Chromium binary")


CHROME = _find_chrome()

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "sample-document.pdf"), "rb") as _fh:
    PDF = _fh.read()
PDF_SHA = hashlib.sha256(PDF).hexdigest()

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "sample.docx"), "rb") as _fh:
    DOCX = _fh.read()
DOCX_SHA = hashlib.sha256(DOCX).hexdigest()

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)

results = []


def check(name, cond, detail=""):
    cond = bool(cond)
    results.append((name, cond, str(detail)))
    mark = "\x1b[32m✓\x1b[0m" if cond else "\x1b[31m✗\x1b[0m"
    print("  " + mark + " " + name + ("" if cond or not detail else " — " + str(detail)))


def section(title):
    print("\n" + title)


# --------------------------------------------------------------------------
# local asset server (service-worker download path)
# --------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/schema.pdf":
            body, ctype = PDF, "application/pdf"
        elif path == "/spec.docx":
            body, ctype = DOCX, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        elif path == "/upload.png":
            body, ctype = PNG, "image/png"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def start_server():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


# --------------------------------------------------------------------------
# extension under test (copy + localhost permission so SW downloads hit our server)
# --------------------------------------------------------------------------

def build_extension(dst):
    os.makedirs(dst, exist_ok=True)
    for item in ("manifest.json", "src", "icons"):
        src = os.path.join(ROOT, item)
        tgt = os.path.join(dst, item)
        if os.path.isdir(src):
            shutil.copytree(src, tgt)
        else:
            shutil.copy2(src, tgt)
    mpath = os.path.join(dst, "manifest.json")
    with open(mpath, encoding="utf-8") as fh:
        manifest = json.load(fh)
    manifest["host_permissions"].append("http://127.0.0.1/*")
    with open(mpath, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, ensure_ascii=False)
    return dst


def read_fixture(name):
    with open(os.path.join(ROOT, "test", "fixtures", name), encoding="utf-8") as fh:
        return fh.read()


def json_response(route, payload, status=200):
    route.fulfill(status=status, content_type="application/json",
                  body=json.dumps(payload))


def launch(p, ext_dir, downloads_dir, user_dir, extra_args=None):
    ctx = p.chromium.launch_persistent_context(
        user_dir,
        executable_path=CHROME,
        headless=False,
        accept_downloads=True,
        downloads_path=downloads_dir,
        viewport={"width": 1280, "height": 900},
        args=[
            "--headless=new",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            f"--disable-extensions-except={ext_dir}",
            f"--load-extension={ext_dir}",
        ] + (extra_args or []),
    )
    ctx.set_default_timeout(45000)
    return ctx


def extension_id(ctx):
    for _ in range(120):
        if ctx.service_workers:
            return ctx.service_workers[0].url.split("/")[2]
        time.sleep(0.1)
    raise RuntimeError("extension service worker never started")


def panel_url(ext_id):
    return "chrome-extension://%s/src/sidepanel/panel.html" % ext_id



def wait_js(page, expr, timeout=45000, poll=250, label=None):
    """Poll a page from the outside: extension pages block in-page eval (CSP)."""
    end = time.time() + timeout / 1000.0
    last = None
    wrapped = ("() => { try { return (%s); } catch (e) { return '__err__' + e.message; } }" % expr)
    while time.time() < end:
        try:
            last = page.evaluate(wrapped)
            if isinstance(last, str) and last.startswith("__err__"):
                last = last
            elif last:
                return last
        except Exception as exc:  # page navigating, etc.
            last = str(exc)[:160]
        time.sleep(poll / 1000.0)
    raise AssertionError("timed out waiting for %s (last=%r)" % (label or expr, last))


def find_zip(directory):
    for base, _dirs, files in os.walk(directory):
        for f in files:
            if f.endswith(".zip"):
                return os.path.join(base, f)
    return None


def wait_saved(panel, timeout=90000):
    wait_js(panel, "document.querySelector('#log').textContent.includes('Saved')",
            timeout=timeout, label="export log shows Saved")


# --------------------------------------------------------------------------
# ChatGPT scenario
# --------------------------------------------------------------------------

def test_chatgpt(p, ext_dir, downloads_dir, asset_port):
    section("chatgpt.com — API path, attachments, full package")
    talk = json.loads(read_fixture("chatgpt-conversation.json"))
    page_html = read_fixture("chatgpt-page.html")
    panel_html = page_html

    user_dir = tempfile.mkdtemp(prefix="tv-gpt-profile-")
    ctx = launch(p, ext_dir, downloads_dir, user_dir)

    list_payload = {
        "items": [
            {"id": "conv-abc123", "title": "Refactor a payments service",
             "create_time": 1764000000, "update_time": 1764003600},
            {"id": "conv-second", "title": "Second thread",
             "create_time": 1764000000, "update_time": 1764000000},
        ],
        "total": 2, "limit": 100, "offset": 0,
    }

    def handler(route, request):
        url = request.url
        path = urlsplit(url).path
        if url.startswith("https://chatgpt.com/"):
            if path.startswith("/api/auth/session"):
                json_response(route, {"accessToken": "test-token", "expires": "2099-01-01T00:00:00Z"})
            elif path.startswith("/backend-api/conversations"):
                json_response(route, list_payload)
            elif path.startswith("/backend-api/conversation/conv-abc123"):
                json_response(route, talk)
            elif path.startswith("/backend-api/files/file-123/download"):
                json_response(route, {"status": "success",
                                      "download_url": "http://127.0.0.1:%d/schema.pdf" % asset_port,
                                      "file_name": "schema.pdf", "mime_type": "application/pdf"})
            elif path.startswith("/backend-api/files/file-hidden1/download"):
                json_response(route, {"status": "success",
                                      "download_url": "http://127.0.0.1:%d/spec.docx" % asset_port,
                                      "file_name": "hidden.docx",
                                      "mime_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"})
            elif path.startswith("/backend-api/estuary/content"):
                route.fulfill(status=200,
                              content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                              body=DOCX)
            elif path.startswith("/backend-api/files/file-img1/download"):
                # Reproduces the reported bug: the message says image/png, the
                # bytes are a Word document.
                json_response(route, {"status": "success",
                                      "download_url": "http://127.0.0.1:%d/spec.docx" % asset_port,
                                      "file_name": "image-1.png", "mime_type": "image/png"})
            else:
                route.fulfill(status=200, content_type="text/html", body=panel_html)
        else:
            route.continue_()

    ctx.route("**/*", handler)

    try:
        page = ctx.new_page()
        page.goto("https://chatgpt.com/c/conv-abc123", wait_until="domcontentloaded")
        ext = extension_id(ctx)
        sw = ctx.service_workers[0]
        api = sw.evaluate("() => ({ sidePanel: typeof chrome.sidePanel, hooks: typeof __TV_SW__ })")
        check("service worker starts cleanly", api["hooks"] == "object", api)
        check("no unhandled sidePanel dependency", api["sidePanel"] in ("object", "undefined"), api)

        with ctx.expect_page() as fallback_info:
            sw.evaluate("() => __TV_SW__.openPanelInTab()")
        fallback = fallback_info.value
        fallback.wait_for_load_state("domcontentloaded")
        check("toolbar fallback opens the panel in a tab",
              fallback.url.endswith("/src/sidepanel/panel.html"), fallback.url)
        fallback.close()

        panel = ctx.new_page()
        panel.goto(panel_url(ext))

        wait_js(panel, "document.querySelector('#siteLine').textContent.includes('ChatGPT')",
                timeout=30000, label="site line detects ChatGPT")
        check("panel detects chatgpt.com", True)

        wait_js(panel, "document.querySelectorAll('#list li input[type=checkbox]').length >= 2",
                timeout=30000, label="conversation list renders")
        titles = panel.eval_on_selector_all(
            "#list li .title", "els => els.map(e => e.textContent.trim())")
        check("conversation list loads from the API", len(titles) == 2, titles)
        check("list carries titles", "Refactor a payments service" in titles, titles)
        check("list shows the account source", "from account" in panel.inner_text("#listNote"),
              panel.inner_text("#listNote"))

        # slice stitching: two PNGs named page-1/page-2 become one image
        import base64, io
        from PIL import Image

        def png_b64(w, h, colour):
            buf = io.BytesIO()
            Image.new("RGB", (w, h), colour).save(buf, "PNG")
            return base64.b64encode(buf.getvalue()).decode()

        a_b64 = png_b64(200, 120, (255, 0, 0))
        b_b64 = png_b64(200, 80, (0, 0, 255))
        stitched = panel.evaluate('''async ([a, b]) => {
            const conv = { id: 's', title: 's', messages: [{ role: 'user', text: 'x', attachments: [
                { id: '1', name: 'page-1.png', mime: 'image/png', dataBase64: a },
                { id: '2', name: 'page-2.png', mime: 'image/png', dataBase64: b }] }] };
            await window.__TV_PANEL__.stitch(conv);
            const at = conv.messages[0].attachments;
            return { name: at[0].name, merged: at.filter((x) => x.mergedInto).length,
                     b64: at[0].dataBase64, note: at[0].note || '' };
        }''', [a_b64, b_b64])
        merged_img = Image.open(io.BytesIO(base64.b64decode(stitched["b64"])))
        check("slices stitched into one tall image",
              stitched["merged"] == 1 and stitched["name"] == "page.png" and
              merged_img.size == (200, 200), (stitched["name"], merged_img.size))
        check("stitched attachment records the source", "stitched from 2 slices" in stitched["note"],
              stitched["note"])

        # contact sheet: a 2x2 grid of page cards becomes one column
        from PIL import ImageDraw

        sheet = Image.new("RGB", (800, 1600), (221, 221, 221))
        draw = ImageDraw.Draw(sheet)
        draw.rectangle([10, 10, 390, 790], fill=(200, 40, 40))
        draw.rectangle([410, 10, 790, 790], fill=(40, 160, 40))
        draw.rectangle([10, 810, 390, 1590], fill=(40, 40, 200))
        draw.rectangle([410, 810, 790, 1590], fill=(200, 170, 40))
        sheet_buf = io.BytesIO()
        sheet.save(sheet_buf, "PNG")
        sheet_b64 = base64.b64encode(sheet_buf.getvalue()).decode()

        unfolded = panel.evaluate("""async (b64) => {
            const r = await window.__TV_PANEL__.ungrid({ dataBase64: b64, mime: 'image/png' });
            return r ? { w: r.width, h: r.height, rows: r.rows, cols: r.cols, b64: r.dataBase64 } : null;
        }""", sheet_b64)
        if not unfolded:
            print("    ungrid error: " + str(panel.evaluate("window.__TV_PANEL__.ungrid.lastError || '(none)'")))
        check("contact sheet detected as a grid",
              unfolded and unfolded["rows"] == 2 and unfolded["cols"] == 2,
              unfolded and (unfolded["rows"], unfolded["cols"]))
        if unfolded:
            flat = Image.open(io.BytesIO(base64.b64decode(unfolded["b64"])))
            check("grid re-laid into a single column",
                  flat.size[0] == 381 and flat.size[1] == 3124, flat.size)
            check("re-laid column keeps the cards in reading order",
                  flat.getpixel((190, 390))[:3] == (200, 40, 40) and
                  flat.getpixel((190, 1170))[:3] == (40, 160, 40),
                  (flat.getpixel((190, 390))[:3], flat.getpixel((190, 1170))[:3]))

        # document sources carried in heredocs are extracted for the archive
        body = "A" * 1500
        conv_json = {"id": "d", "title": "d", "messages": [
            {"role": "assistant", "text": "bash -lc cat > /mnt/data/rapor.md <<'EOF'\n# Baslik\n" + body + "\nEOF"},
            {"role": "assistant", "text": "bash -lc cat >> /mnt/data/rapor.md <<'EOF'\n## Ikinci bolum\n" + body + "\nEOF"},
        ]}
        extracted = panel.evaluate("(conv) => window.__TV_PANEL__.documents(conv)", conv_json)
        check("heredoc document is reconstructed",
              len(extracted) == 1 and extracted[0]["name"] == "rapor.md", extracted)
        check("appended heredoc parts are joined",
              len(extracted) == 1 and len(extracted[0]["text"]) > 3000 and "Ikinci bolum" in extracted[0]["text"],
              [d["name"] for d in extracted])

        panel.locator("#list li input[type=checkbox]").first.check()
        check("export button enables on selection", panel.is_enabled("#exportBtn"))
        check("button counts the selection", "1 selected" in panel.inner_text("#exportBtn"),
              panel.inner_text("#exportBtn"))

        panel.click("#exportBtn")
        wait_saved(panel, 120000)
        log_text = panel.inner_text("#log")
        check("export finishes without errors", "✗" not in log_text, log_text)
        check("log reports message and file counts", "6 msgs" in log_text and "5 files" in log_text, log_text)
        check("progress reports completion", "Done" in panel.inner_text("#progressText"),
              panel.inner_text("#progressText"))

        capture_log = sw.evaluate("() => globalThis.__TV_CAPTURE_LOG__ || []")
        if capture_log:
            print("    capture log: " + json.dumps(capture_log, ensure_ascii=False)[:600])

        downloads = panel.evaluate("""async () => {
            const items = await chrome.downloads.search({ limit: 10 });
            return items.map(i => ({ filename: i.filename, state: i.state,
                                     bytes: i.fileSize, exists: i.exists }));
        }""")
        # Playwright renames intercepted downloads to a UUID; trust the path
        # chrome.downloads reports, then validate the archive itself.
        finished = [d for d in downloads if d["state"] == "complete" and d["bytes"]]
        check("chrome.downloads reports a finished archive",
              bool(finished), downloads)

        # manual capture: arm, click a file chip, the extension saves it
        panel.click("#captureBtn")
        panel.wait_for_timeout(400)
        page.evaluate("document.getElementById('sandbox-chip').click()")
        try:
            wait_js(panel, "document.querySelector('#log').textContent.includes('Captured')",
                    timeout=20000, label="manual capture")
            check("manual capture saves a clicked chip", True)
        except AssertionError:
            print("    log: " + panel.inner_text("#log").replace("\n", " | "))
            check("manual capture saves a clicked chip", False)

        path = finished[0]["filename"] if finished else find_zip(downloads_dir)
        check("archive lands on disk", bool(path) and os.path.exists(path), path)

        if path and os.path.exists(path):
            with zipfile.ZipFile(path) as z:
                names = z.namelist()
                check("archive passes a CRC check", z.testzip() is None)
                check("markdown present", any(n.endswith("/conversation.md") for n in names), names)
                check("html present", any(n.endswith("/conversation.html") for n in names))
                check("json present", any(n.endswith("/conversation.json") for n in names))
                check("index + readme present", "index.html" in names and "README.txt" in names)
                check("export manifest present", "export.json" in names)
                check("original pdf stored",
                      any(n.endswith("attachments/schema.pdf") for n in names), names)
                check("word file behind an image label is renamed",
                      any(n.endswith("attachments/image-1.docx") for n in names), names)

                md_name = [n for n in names if n.endswith("/conversation.md")][0]
                md = z.read(md_name).decode("utf-8")
                check("front matter names the source", 'source: chatgpt' in md, md[:200])
                check("markdown keeps conversation title", "Refactor a payments service" in md)
                check("markdown links the pdf", "[schema.pdf](attachments/schema.pdf)" in md)
                check("markdown keeps code fences", "```js" in md)
                check("markdown keeps the table", "| Idempotency | 1 day |" in md, md[-600:])
                check("markdown records the unresolved sandbox file",
                      "## Export notes" in md and "notes.md" in md, md[-500:])

                pdf = z.read([n for n in names if n.endswith("attachments/schema.pdf")][0])
                check("pdf is a real document", pdf.startswith(b"%PDF-") and b"%%EOF" in pdf[-2048:])
                check("pdf byte-for-byte identical to the source",
                      hashlib.sha256(pdf).hexdigest() == PDF_SHA,
                      "%d bytes archived vs %d served" % (len(pdf), len(PDF)))
                check("pdf size recorded from the real file", len(pdf) > 40000, len(pdf))
                docx = z.read([n for n in names if n.endswith("attachments/image-1.docx")][0])
                check("docx bytes identical to the source",
                      hashlib.sha256(docx).hexdigest() == DOCX_SHA, len(docx))
                check("docx is a real zip container", docx[:2] == b"PK")
                check("docx text extracted into the markdown",
                      "**Extracted text — image-1.docx**" in md and "Payments Refactor" in md,
                      md[-800:])
                check("docx heading preserved as markdown", "# Payments Refactor" in md)
                check("docx table converted", "| Step | Duration |" in md)
                check("docx lists converted", "- Expand" in md)
                check("hidden tool attachment recovered",
                      any(n.endswith("attachments/hidden.docx") for n in names), names)
                check("continuation prompt is in the archive",
                      any(n.endswith("CONTINUE_PROMPT.md") for n in names), names)
                if any(n.endswith("CONTINUE_PROMPT.md") for n in names):
                    prompt_text = z.read([n for n in names if n.endswith("CONTINUE_PROMPT.md")][0]).decode()
                    check("prompt is English and points at the transcripts",
                          "Continuation prompt" in prompt_text and "conversation.md" in prompt_text)
                    check("prompt carries the conversation title",
                          "Refactor a payments service" in prompt_text, prompt_text[:80])
                check("api probe written for unresolved files",
                      any(n.endswith("_debug/api-probe.json") for n in names), names)
                check("sandbox file recovered from the page",
                      any(n.endswith("attachments/spec.docx") for n in names), names)
                recovered = z.read([n for n in names if n.endswith("attachments/spec.docx")][0])
                check("recovered file is byte-identical",
                      hashlib.sha256(recovered).hexdigest() == DOCX_SHA, len(recovered))
                check("recovered file is linked in the transcript",
                      "[spec.docx](attachments/spec.docx)" in md, md[-700:])
                check("click-captured chip file stored",
                      any(n.endswith("attachments/clicked.docx") for n in names), names)
                clicked = [n for n in names if n.endswith("attachments/clicked.docx")]
                if clicked:
                    check("click-captured file is byte-identical",
                          hashlib.sha256(z.read(clicked[0])).hexdigest() == DOCX_SHA,
                          len(z.read(clicked[0])))

                html = z.read([n for n in names if n.endswith("/conversation.html")][0]).decode("utf-8")
                check("html hides script injection", "<script>alert" not in html)
                check("html links the local attachment", "attachments/schema.pdf" in html)

                cjson = json.loads(z.read([n for n in names if n.endswith("/conversation.json")][0]).decode("utf-8"))
                check("conversation records the recovery",
                      cjson["conversation"]["meta"].get("recoveredFiles") == 2,
                      cjson["conversation"]["meta"])

                manifest = json.loads(z.read("export.json").decode("utf-8"))
                check("export.json schema tag", manifest["schema"] == "threadvault.export/1", manifest.get("schema"))
                check("export.json counts conversations", len(manifest["conversations"]) == 1)
                check("export.json records attachments",
                      manifest["conversations"][0]["attachmentFiles"] == 5,
                      manifest["conversations"][0].get("attachmentFiles"))
    finally:
        ctx.close()
        shutil.rmtree(user_dir, ignore_errors=True)


# --------------------------------------------------------------------------
# Gemini scenario (DOM path + background-tab harvesting)
# --------------------------------------------------------------------------

def start_https_fixture(html):
    """
    Serve the Gemini fixture over real TLS on 127.0.0.1:443 and point the
    browser's resolver at it. Tabs created by the extension (chrome.tabs.create)
    bypass Playwright routing, so the network layer is the only honest way to
    exercise the background-tab harvester.
    """
    import ssl
    import subprocess

    certdir = tempfile.mkdtemp(prefix="tv-cert-")
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
         "-keyout", os.path.join(certdir, "key.pem"), "-out", os.path.join(certdir, "cert.pem"),
         "-days", "2", "-subj", "/CN=gemini.google.com",
         "-addext", "subjectAltName=DNS:gemini.google.com"],
        check=True, capture_output=True)

    body = html.encode("utf-8")

    class TlsHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 443), TlsHandler)
    sslctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    sslctx.load_cert_chain(os.path.join(certdir, "cert.pem"), os.path.join(certdir, "key.pem"))
    srv.socket = sslctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def test_claude(p, ext_dir, downloads_dir, asset_port):
    section("claude.ai — API path, extracted document text")
    talk = json.loads(read_fixture("claude-conversation.json"))
    page_html = read_fixture("claude-page.html")

    user_dir = tempfile.mkdtemp(prefix="tv-claude-profile-")
    ctx = launch(p, ext_dir, downloads_dir, user_dir)

    list_payload = [{
        "uuid": "conv-claude-1",
        "name": "Database migration strategy",
        "created_at": "2026-11-20T09:12:00.000Z",
        "updated_at": "2026-11-20T09:40:00.000Z",
    }]

    def handler(route, request):
        url = request.url
        path = urlsplit(url).path
        if url.startswith("https://claude.ai/"):
            if path.startswith("/api/organizations/org-1/files/att-1"):
                route.fulfill(status=200, content_type="text/plain",
                              body=talk["chat_messages"][0]["attachments"][0]["extracted_content"])
            elif path.startswith("/api/organizations/org-1/files/att-2"):
                route.fulfill(status=200, content_type="application/pdf", body=PDF)
            elif path == "/api/organizations":
                json_response(route, [{"uuid": "org-1", "name": "Test Org"}])
            elif path.startswith("/api/organizations/org-1/chat_conversations/conv-claude-1"):
                json_response(route, talk)
            elif path.startswith("/api/organizations/org-1/chat_conversations"):
                json_response(route, list_payload)
            else:
                route.fulfill(status=200, content_type="text/html", body=page_html)
        else:
            route.continue_()

    ctx.route("**/*", handler)

    try:
        page = ctx.new_page()
        page.goto("https://claude.ai/chat/conv-claude-1", wait_until="domcontentloaded")
        ext = extension_id(ctx)
        panel = ctx.new_page()
        panel.goto(panel_url(ext))

        wait_js(panel, "document.querySelector('#siteLine').textContent.includes('Claude')",
                timeout=30000, label="site line detects Claude")
        check("panel detects claude.ai", True)

        wait_js(panel, "document.querySelectorAll('#list li input[type=checkbox]').length >= 1",
                timeout=30000, label="claude conversation list renders")
        check("claude list from the account", "from account" in panel.inner_text("#listNote"),
              panel.inner_text("#listNote"))

        # slice stitching: two PNGs named page-1/page-2 become one image
        import base64, io
        from PIL import Image

        def png_b64(w, h, colour):
            buf = io.BytesIO()
            Image.new("RGB", (w, h), colour).save(buf, "PNG")
            return base64.b64encode(buf.getvalue()).decode()

        a_b64 = png_b64(200, 120, (255, 0, 0))
        b_b64 = png_b64(200, 80, (0, 0, 255))
        stitched = panel.evaluate('''async ([a, b]) => {
            const conv = { id: 's', title: 's', messages: [{ role: 'user', text: 'x', attachments: [
                { id: '1', name: 'page-1.png', mime: 'image/png', dataBase64: a },
                { id: '2', name: 'page-2.png', mime: 'image/png', dataBase64: b }] }] };
            await window.__TV_PANEL__.stitch(conv);
            const at = conv.messages[0].attachments;
            return { name: at[0].name, merged: at.filter((x) => x.mergedInto).length,
                     b64: at[0].dataBase64, note: at[0].note || '' };
        }''', [a_b64, b_b64])
        merged_img = Image.open(io.BytesIO(base64.b64decode(stitched["b64"])))
        check("slices stitched into one tall image",
              stitched["merged"] == 1 and stitched["name"] == "page.png" and
              merged_img.size == (200, 200), (stitched["name"], merged_img.size))
        check("stitched attachment records the source", "stitched from 2 slices" in stitched["note"],
              stitched["note"])

        panel.locator("#list li input[type=checkbox]").first.check()
        panel.click("#exportBtn")
        try:
            wait_saved(panel, 120000)
        except AssertionError:
            print("    debug log: " + panel.inner_text("#log").replace("\n", " | "))
            raise
        log_text = panel.inner_text("#log")
        check("claude export finishes", "✗" not in log_text, log_text)
        check("claude export reports both files", "2 files" in log_text, log_text)

        downloads = panel.evaluate("""async () => {
            const items = await chrome.downloads.search({ limit: 10 });
            return items.map(i => ({ filename: i.filename, state: i.state, bytes: i.fileSize }));
        }""")
        finished = [d for d in downloads if d["state"] == "complete" and d["bytes"]]
        path = finished[0]["filename"] if finished else find_zip(downloads_dir)
        check("claude archive on disk", bool(path) and os.path.exists(path), downloads)

        if path and os.path.exists(path):
            with zipfile.ZipFile(path) as z:
                names = z.namelist()
                check("claude archive valid", z.testzip() is None)
                md = z.read([n for n in names if n.endswith("/conversation.md")][0]).decode("utf-8")
                check("claude title", "Database migration strategy" in md, md[:200])
                check("tool call preserved", "Tool call — db_query" in md, md)
                check("extracted text embedded in markdown",
                      "**Extracted text — current-schema.sql**" in md, md)
                check("extracted sql body present", "CREATE TABLE payments" in md)
                check("original sql file stored",
                      any(n.endswith("attachments/current-schema.sql") for n in names), names)
                check("original pdf stored", any(n.endswith("attachments/plan.pdf") for n in names), names)

                html = z.read([n for n in names if n.endswith("/conversation.html")][0]).decode("utf-8")
                check("html embeds extracted text in details", "<details>" in html and "CREATE TABLE payments" in html)
    finally:
        ctx.close()
        shutil.rmtree(user_dir, ignore_errors=True)


def test_gemini(p, ext_dir, downloads_dir, asset_port):
    section("gemini.google.com — DOM path + background tab")
    html = read_fixture("gemini-page.html").replace(
        "__ASSET_BASE__", "http://127.0.0.1:%d" % asset_port)

    tls = start_https_fixture(html)
    user_dir = tempfile.mkdtemp(prefix="tv-gem-profile-")
    ctx = launch(p, ext_dir, downloads_dir, user_dir, extra_args=[
        "--ignore-certificate-errors",
        "--host-resolver-rules=MAP gemini.google.com 127.0.0.1",
    ])

    try:
        page = ctx.new_page()
        page.goto("https://gemini.google.com/app/conv-g1", wait_until="domcontentloaded")
        check("fixture served over TLS for gemini", page.title() == "Payments migration - Gemini",
              page.title())
        check("fixture DOM has four turns",
              page.evaluate("document.querySelectorAll('user-query,model-response').length") == 4)

        ext = extension_id(ctx)
        panel = ctx.new_page()
        panel.goto(panel_url(ext))

        wait_js(panel, "document.querySelector('#siteLine').textContent.includes('Gemini')",
                timeout=30000, label="site line detects Gemini")
        check("panel detects gemini.google.com", True)

        wait_js(panel, "document.querySelectorAll('#list li input[type=checkbox]').length >= 2",
                timeout=30000, label="gemini sidebar list renders")
        check("sidebar list read from the page", "from page" in panel.inner_text("#listNote"),
              panel.inner_text("#listNote"))

        # slice stitching: two PNGs named page-1/page-2 become one image
        import base64, io
        from PIL import Image

        def png_b64(w, h, colour):
            buf = io.BytesIO()
            Image.new("RGB", (w, h), colour).save(buf, "PNG")
            return base64.b64encode(buf.getvalue()).decode()

        a_b64 = png_b64(200, 120, (255, 0, 0))
        b_b64 = png_b64(200, 80, (0, 0, 255))
        stitched = panel.evaluate('''async ([a, b]) => {
            const conv = { id: 's', title: 's', messages: [{ role: 'user', text: 'x', attachments: [
                { id: '1', name: 'page-1.png', mime: 'image/png', dataBase64: a },
                { id: '2', name: 'page-2.png', mime: 'image/png', dataBase64: b }] }] };
            await window.__TV_PANEL__.stitch(conv);
            const at = conv.messages[0].attachments;
            return { name: at[0].name, merged: at.filter((x) => x.mergedInto).length,
                     b64: at[0].dataBase64, note: at[0].note || '' };
        }''', [a_b64, b_b64])
        merged_img = Image.open(io.BytesIO(base64.b64decode(stitched["b64"])))
        check("slices stitched into one tall image",
              stitched["merged"] == 1 and stitched["name"] == "page.png" and
              merged_img.size == (200, 200), (stitched["name"], merged_img.size))
        check("stitched attachment records the source", "stitched from 2 slices" in stitched["note"],
              stitched["note"])

        panel.locator("#list li input[type=checkbox]").first.check()
        panel.click("#exportBtn")
        try:
            wait_saved(panel, 120000)
        except AssertionError:
            print("    debug log: " + panel.inner_text("#log").replace("\n", " | "))
            print("    debug progress: " + panel.inner_text("#progressText"))
            raise
        log_text = panel.inner_text("#log")
        check("gemini export finishes", "✗" not in log_text, log_text)
        check("gemini export used the tab harvester", "4 msgs" in log_text, log_text)

        downloads = panel.evaluate("""async () => {
            const items = await chrome.downloads.search({ limit: 10 });
            return items.map(i => ({ filename: i.filename, state: i.state, bytes: i.fileSize }));
        }""")
        finished = [d for d in downloads if d["state"] == "complete" and d["bytes"]]
        path = finished[0]["filename"] if finished else find_zip(downloads_dir)
        check("gemini archive on disk", bool(path) and os.path.exists(path),
              {"downloads": downloads, "log": log_text})

        if path and os.path.exists(path):
            with zipfile.ZipFile(path) as z:
                names = z.namelist()
                check("gemini archive valid", z.testzip() is None)
                md_name = [n for n in names if n.endswith("/conversation.md")][0]
                md = z.read(md_name).decode("utf-8")
                check("title from the page", "Payments migration" in md, md[:300])
                check("all turns captured", md.count("## ") == 4, md.count("## "))
                check("user turn captured", "What is the refactor plan?" in md)
                check("list rendered", "1. Expand" in md, md)
                check("code block kept", "```js" in md and "idempotent" in md)
                check("table converted", "| Step |" in md, md[-500:])
                check("strong text kept", "**feature flag**" in md, md[-400:])
                check("image stored",
                      any("attachments/uploaded-image-1.png" in n for n in names), names)

                js = json.loads(z.read([n for n in names if n.endswith("/conversation.json")][0]).decode("utf-8"))
                check("json records the dom method",
                      js["conversation"]["meta"]["method"] == "dom",
                      js["conversation"]["meta"])
    finally:
        ctx.close()
        shutil.rmtree(user_dir, ignore_errors=True)
        tls.shutdown()


def main():
    if not os.path.exists(CHROME):
        print("Chrome for Testing not found at " + CHROME)
        return 2

    workdir = tempfile.mkdtemp(prefix="tv-e2e-")
    ext_dir = build_extension(os.path.join(workdir, "ext"))
    downloads_dir = os.path.join(workdir, "downloads")
    os.makedirs(downloads_dir, exist_ok=True)

    srv, port = start_server()
    print("asset server on 127.0.0.1:%d" % port)
    print("extension under test: " + ext_dir)

    try:
        with sync_playwright() as p:
            test_chatgpt(p, ext_dir, downloads_dir, port)
            gpt_zip = find_zip(downloads_dir)
            if gpt_zip:
                os.rename(gpt_zip, gpt_zip.replace(".zip", "-chatgpt.zip"))
            test_claude(p, ext_dir, downloads_dir, port)
            claude_zip = find_zip(downloads_dir)
            if claude_zip:
                os.rename(claude_zip, claude_zip.replace(".zip", "-claude.zip"))
            test_gemini(p, ext_dir, downloads_dir, port)
    finally:
        srv.shutdown()

    print("\n" + "-" * 52)
    failed = [r for r in results if not r[1]]
    if failed:
        print("\x1b[31m%d of %d checks failed\x1b[0m" % (len(failed), len(results)))
        for name, _cond, detail in failed:
            print("  · " + name + ((" — " + detail) if detail else ""))
        return 1
    print("\x1b[32mAll %d e2e checks passed.\x1b[0m" % len(results))
    return 0


if __name__ == "__main__":
    sys.exit(main())
