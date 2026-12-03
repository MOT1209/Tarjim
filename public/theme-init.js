/* تطبيق السمة قبل رسم الصفحة (يمنع وميض الألوان) */
(function () {
  /* B06: one-time migration of the old "aralink-*" localStorage keys to the
     unified "tarjim-*" name, so renaming the project does not wipe users'
     theme, history, glossary or project tokens. Old keys are kept (rollback-safe).
     This script loads first on every page, before any module reads storage. */
  try {
    var ls = window.localStorage;
    if (!ls.getItem('tarjim-migrated')) {
      for (var i = 0; i < ls.length; i++) {
        var k = ls.key(i);
        if (k && k.indexOf('aralink-') === 0) {
          var nk = 'tarjim-' + k.slice('aralink-'.length);
          if (ls.getItem(nk) === null) ls.setItem(nk, ls.getItem(k));
        }
      }
      ls.setItem('tarjim-migrated', '1');
    }
  } catch (e) { /* storage unavailable — nothing to migrate */ }

  var saved = null;
  try { saved = localStorage.getItem('tarjim-theme'); } catch (e) { /* تجاهل */ }
  var theme = (saved === 'light' || saved === 'dark') ? saved
    : (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.documentElement.setAttribute('data-theme', theme);
})();
