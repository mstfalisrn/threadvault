#!/usr/bin/env python3
"""Renders the side panel and a sample export to PNG (visual check + store shots)."""

import json
import os
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import e2e

from playwright.sync_api import sync_playwright

ROOT = e2e.ROOT
OUT = os.path.join(ROOT, "dist")


def build_demo():
    subprocess.run(["node", os.path.join(ROOT, "test", "demo.js")], check=True)
    target = os.path.join(OUT, "demo")
    if os.path.isdir(target):
        subprocess.run(["rm", "-rf", target], check=True)
    os.makedirs(target, exist_ok=True)
    subprocess.run(["unzip", "-q", os.path.join(OUT, "threadvault-demo.zip"), "-d", target], check=True)
    return target


def shot_export(p, target):
    browser = p.chromium.launch(executable_path=e2e.CHROME, args=["--no-sandbox", "--headless=new"])
    page = browser.new_page(viewport={"width": 1100, "height": 1000}, device_scale_factor=2)
    page.goto("file://" + os.path.join(target, "conversations/01-refactor-a-payments-service/conversation.html"))
    page.wait_for_timeout(400)
    page.screenshot(path=os.path.join(OUT, "sample-conversation.png"), full_page=False)
    print("wrote dist/sample-conversation.png")
    browser.close()


def shot_panel(p, ext_dir):
    talk = json.loads(e2e.read_fixture("chatgpt-conversation.json"))
    page_html = e2e.read_fixture("chatgpt-page.html")
    listing = {
        "items": [
            {"id": "conv-abc123", "title": "Refactor a payments service",
             "create_time": 1764000000, "update_time": 1764003600},
            {"id": "conv-claude-1", "title": "Database migration strategy",
             "create_time": 1763900000, "update_time": 1763990000},
            {"id": "conv-4", "title": "Zero-downtime deploy notes",
             "create_time": 1763800000, "update_time": 1763880000},
            {"id": "conv-5", "title": "Kubernetes ingress + cert-manager",
             "create_time": 1763700000, "update_time": 1763780000},
        ],
        "total": 4, "limit": 100, "offset": 0,
    }

    ctx = e2e.launch(p, ext_dir, tempfile.mkdtemp(), tempfile.mkdtemp())

    def handler(route, request):
        path = urlsplit(request.url).path
        if not request.url.startswith("https://chatgpt.com/"):
            return route.continue_()
        if path.startswith("/api/auth/session"):
            return e2e.json_response(route, {"accessToken": "t"})
        if path.startswith("/backend-api/conversations"):
            return e2e.json_response(route, listing)
        if path.startswith("/backend-api/conversation/"):
            return e2e.json_response(route, talk)
        return route.fulfill(status=200, content_type="text/html", body=page_html)

    ctx.route("**/*", handler)
    page = ctx.new_page()
    page.goto("https://chatgpt.com/c/conv-abc123", wait_until="domcontentloaded")

    ext = e2e.extension_id(ctx)
    panel = ctx.new_page()
    panel.set_viewport_size({"width": 404, "height": 1000})
    panel.goto(e2e.panel_url(ext))
    e2e.wait_js(panel, "document.querySelectorAll('#list li input[type=checkbox]').length >= 4", 30000)
    panel.locator("#list li input[type=checkbox]").nth(0).check()
    panel.locator("#list li input[type=checkbox]").nth(1).check()
    panel.wait_for_timeout(300)
    panel.screenshot(path=os.path.join(OUT, "panel.png"), full_page=True)
    print("wrote dist/panel.png")
    ctx.close()


def main():
    os.makedirs(OUT, exist_ok=True)
    target = build_demo()
    ext_dir = e2e.build_extension(tempfile.mkdtemp(prefix="tv-shot-ext-") + "/ext")
    with sync_playwright() as p:
        shot_panel(p, ext_dir)
        shot_export(p, target)


if __name__ == "__main__":
    main()
