/* ThreadVault — service worker: side panel wiring + cross-origin byte fetching */
'use strict';

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 45000;
const PANEL_PATH = 'src/sidepanel/panel.html';

/**
 * chrome.sidePanel does not exist on every Chromium build (older Chrome,
 * some forks). Never dereference it directly — a throw inside an event
 * handler surfaces as "Error in event handler" and nothing else runs.
 */
function sidePanelApi() {
  try {
    const api = chrome.sidePanel;
    return api && typeof api.setPanelBehavior === 'function' ? api : null;
  } catch (e) {
    return null;
  }
}

function enablePanelOnActionClick() {
  const api = sidePanelApi();
  if (!api) return Promise.resolve(false);
  try {
    return Promise.resolve(api.setPanelBehavior({ openPanelOnActionClick: true }))
      .then(() => true)
      .catch(() => false);
  } catch (e) {
    return Promise.resolve(false);
  }
}

enablePanelOnActionClick();

chrome.runtime.onInstalled.addListener(() => {
  enablePanelOnActionClick();
});

chrome.runtime.onStartup.addListener(() => {
  enablePanelOnActionClick();
});

/**
 * With openPanelOnActionClick enabled Chrome opens the panel itself and this
 * listener never fires. It is the fallback for browsers with no side panel:
 * open the same UI in a tab instead of doing nothing.
 */
async function openPanelInTab() {
  return chrome.tabs.create({ url: chrome.runtime.getURL(PANEL_PATH) });
}

chrome.action.onClicked.addListener((tab) => {
  (async () => {
    const api = sidePanelApi();
    if (api && typeof api.open === 'function') {
      try {
        await api.open({ windowId: tab.windowId });
        return;
      } catch (e) {
        // fall through to the tab fallback
      }
    }
    try {
      await openPanelInTab();
    } catch (e) {
      console.warn('ThreadVault: could not open the panel', e);
    }
  })();
});

// Exposed for the end-to-end suite: the toolbar click cannot be simulated.
globalThis.__TV_SW__ = {
  sidePanelApi: sidePanelApi,
  enablePanelOnActionClick: enablePanelOnActionClick,
  openPanelInTab: openPanelInTab
};

function toBase64(bytes) {
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

async function fetchBytes(url, maxBytes) {
  const limit = Math.min(Number(maxBytes) || DEFAULT_MAX_BYTES, DEFAULT_MAX_BYTES * 3);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);

    const declared = Number(res.headers.get('content-length') || 0);
    if (declared && declared > limit) {
      throw new Error('file is ' + Math.round(declared / 1048576) + ' MB, over the ' +
        Math.round(limit / 1048576) + ' MB limit');
    }

    const buf = await res.arrayBuffer();
    if (buf.byteLength > limit) {
      throw new Error('file is over the ' + Math.round(limit / 1048576) + ' MB limit');
    }
    if (!buf.byteLength) throw new Error('empty response');

    return {
      ok: true,
      mime: (res.headers.get('content-type') || '').split(';')[0] || '',
      size: buf.byteLength,
      base64: toBase64(new Uint8Array(buf))
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Click-capture: some file chips on the page are JavaScript buttons with no
 * usable href. We click them, watch chrome.downloads, cancel the real download
 * and hand the resolved URL back to the content script.
 */
let captureArm = null;
globalThis.__TV_CAPTURE_LOG__ = [];

chrome.downloads.onCreated.addListener((item) => {
  try {
    globalThis.__TV_CAPTURE_LOG__.push({
      armed: !!captureArm,
      filename: item.filename,
      url: String(item.url || '').slice(0, 120),
      finalUrl: String(item.finalUrl || '').slice(0, 120),
      state: item.state
    });
    if (globalThis.__TV_CAPTURE_LOG__.length > 20) globalThis.__TV_CAPTURE_LOG__.shift();
  } catch (e) { /* ignore */ }

  try {
    if (!captureArm || Date.now() > captureArm.until) return;
    const hay = ((item.filename || '') + ' ' + (item.url || '') + ' ' + (item.finalUrl || '')).toLowerCase();
    // Chrome leaves `filename` empty until the response headers arrive, so a
    // name match alone is not enough: while a capture is armed, any download
    // pointing at a file endpoint belongs to us.
    const matchesName = captureArm.name && hay.indexOf(captureArm.name.toLowerCase()) >= 0;
    const looksLikeFile = /estuary\/content|files\.oaiusercontent|\/backend-api\/files\//.test(hay);
    if (!matchesName && !looksLikeFile) return;

    const url = item.url || '';
    const tabId = captureArm.tabId;
    const name = captureArm.name;
    const mode = captureArm.mode || 'name';
    const suggested = item.filename || '';
    captureArm = null;

    chrome.downloads.cancel(item.id).catch(() => {});
    chrome.downloads.erase({ id: item.id }).catch(() => {});

    if (mode === 'any') {
      chrome.runtime.sendMessage({ type: 'TV_CAPTURED_ANY', url: url, filename: suggested })
        .catch(() => {});
    } else if (tabId != null) {
      chrome.tabs.sendMessage(tabId, { type: 'TV_CAPTURED', name: name, url: url }).catch(() => {});
    }
  } catch (e) {
    // never let the download listener throw
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'TV_ARM_CAPTURE') {
    captureArm = {
      mode: msg.mode === 'any' ? 'any' : 'name',
      name: String(msg.name || ''),
      tabId: sender && sender.tab ? sender.tab.id : null,
      until: Date.now() + (Number(msg.timeoutMs) || 8000)
    };
    sendResponse({ ok: true });
    return;
  }
  if (!msg || msg.type !== 'TV_FETCH_BYTES') return;

  (async () => {
    try {
      if (!/^https?:\/\//i.test(String(msg.url || ''))) {
        throw new Error('refusing to fetch a non-http(s) URL');
      }
      const out = await fetchBytes(msg.url, msg.maxBytes);
      sendResponse(out);
    } catch (err) {
      sendResponse({ ok: false, error: (err && err.message) || String(err) });
    }
  })();

  return true;
});
