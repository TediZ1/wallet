// Applies the chosen look (system, light or dark) before the page paints, so it never flashes.
(function () {
  var COLORS = { light: '#f7f7fa', dark: '#0e0d14' };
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
