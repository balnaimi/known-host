/* Kept in the head so a saved Arabic preference does not flash in the wrong direction. */
(function () {
  var lang = 'en';
  try {
    if (localStorage.getItem('known-host-site-lang') === 'ar') lang = 'ar';
  } catch (error) {
    /* localStorage can be unavailable in privacy modes. */
  }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
})();
