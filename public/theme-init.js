(function () {
  var theme = 'dark';
  try {
    var saved = localStorage.getItem('kh-theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
    else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) theme = 'light';
  } catch (error) {
    /* storage can be unavailable */
  }
  document.documentElement.setAttribute('data-theme', theme);
  var lang = 'en';
  try {
    if (localStorage.getItem('kh-lang') === 'ar') lang = 'ar';
  } catch (error) {
    /* storage can be unavailable */
  }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  if (window.desktop) document.documentElement.classList.add('is-desktop');
})();
