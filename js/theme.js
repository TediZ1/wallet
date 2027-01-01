// Applies the chosen look (system, light or dark) before the page paints, so it never flashes.
(function () {
  var COLORS = { light: '#f3f5f1', dark: '#0c1311' };
  window.applyTheme = function (theme) {
    var root = document.documentElement;
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
    else delete root.dataset.theme;
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      if (!m.dataset.media) m.dataset.media = m.getAttribute('media') || '';
      if (theme === 'light' || theme === 'dark') { m.removeAttribute('media'); m.content = COLORS[theme]; }
      else { m.setAttribute('media', m.dataset.media); m.content = /dark/.test(m.dataset.media) ? COLORS.dark : COLORS.light; }
    }
  };
  try { window.applyTheme(localStorage.getItem('wallet-theme') || 'system'); } catch (e) {}
})();

// The test copy gets its own name, icon and a TEST mark, so it can't be mixed up with the live
// copy on a phone. Test copies: tediz1.github.io, a computer (localhost), and Cloudflare branch
// addresses like main.<project>.pages.dev. The live copy is <project>.pages.dev (or any other address).
(function () {
  var h = location.hostname;
  var test = window.WALLET_TEST = h === 'tediz1.github.io' || h === 'localhost' || h === '127.0.0.1' || h === '' ||
    (/\.pages\.dev$/.test(h) && h.split('.').length > 3);
  if (!test) return;
  document.documentElement.dataset.channel = 'test';
  document.title = 'Wallet Test';
  var set = function (sel, attr, val) { var el = document.querySelector(sel); if (el) el.setAttribute(attr, val); };
  set('link[rel="manifest"]', 'href', 'manifest-test.webmanifest');
  set('link[rel="icon"]', 'href', 'icons/test-icon-192.png');
  set('link[rel="apple-touch-icon"]', 'href', 'icons/test-apple-touch-icon.png');
  set('meta[name="apple-mobile-web-app-title"]', 'content', 'Wallet Test');
})();
