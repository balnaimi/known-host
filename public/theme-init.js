(function () {
  function readPreference(key) {
    try {
      if (window.desktop && window.desktop.preferences && typeof window.desktop.preferences.get === 'function') {
        var value = window.desktop.preferences.get(key);
        if (value !== null && value !== undefined) return value;
      }
    } catch (error) {
      /* fall through to localStorage */
    }
    try {
      return localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }
  var theme = 'dark';
  var saved = readPreference('kh-theme');
  if (saved === 'light' || saved === 'dark') theme = saved;
  else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) theme = 'light';
  document.documentElement.setAttribute('data-theme', theme);
  var lang = 'en';
  if (readPreference('kh-lang') === 'ar') lang = 'ar';
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  var mode = 'simple';
  if (readPreference('kh-mode') === 'advanced') mode = 'advanced';
  document.documentElement.setAttribute('data-mode', mode);
  if (window.desktop) document.documentElement.classList.add('is-desktop');
})();
