/* ThreadVault — byte transfer helper (content script -> service worker) */
var TV = globalThis.TV || (globalThis.TV = {});

TV.transfer = (function () {
  'use strict';

  var U = TV.util;
  var DEFAULT_MAX = 20 * 1024 * 1024;

  /**
   * Cross-origin downloads must happen in the service worker: MV3 content
   * scripts are subject to page CORS, the service worker is not (given
   * host_permissions).
   */
  async function fetchBytes(url, opts) {
    opts = opts || {};
    var res = await chrome.runtime.sendMessage({
      type: 'TV_FETCH_BYTES',
      url: url,
      maxBytes: opts.maxBytes || DEFAULT_MAX
    });
    if (!res || !res.ok) {
      throw new Error((res && res.error) || 'download failed');
    }
    return {
      bytes: U.base64ToBytes(res.base64),
      mime: res.mime || opts.mime || '',
      size: res.size || 0,
      name: opts.name || ''
    };
  }

  return { fetchBytes: fetchBytes, DEFAULT_MAX: DEFAULT_MAX };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TV.transfer;
