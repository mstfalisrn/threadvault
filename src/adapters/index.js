/* ThreadVault — adapter registry */
var TV = globalThis.TV || (globalThis.TV = {});

TV.adapters = TV.adapters || {};

TV.adapters.all = [
  TV.adapters.chatgpt,
  TV.adapters.claude,
  TV.adapters.gemini
];

TV.adapters.pick = function (loc) {
  var location = loc || (typeof window !== 'undefined' ? window.location : null);
  if (!location) return null;
  for (var i = 0; i < TV.adapters.all.length; i++) {
    var a = TV.adapters.all[i];
    try {
      if (a && a.matches(location)) return a;
    } catch (e) { /* ignore */ }
  }
  return null;
};

TV.adapters.byName = function (name) {
  for (var i = 0; i < TV.adapters.all.length; i++) {
    if (TV.adapters.all[i].name === name) return TV.adapters.all[i];
  }
  return null;
};

if (typeof module !== 'undefined' && module.exports) module.exports = TV.adapters;
