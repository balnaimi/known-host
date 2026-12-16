(function () {
  var STORAGE_KEY = 'known-host-site-lang';
  var locales = {};
  var current = 'en';

  function readSavedLanguage() {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'ar' ? 'ar' : 'en';
    } catch (error) {
      return 'en';
    }
  }

  function saveLanguage(lang) {
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch (error) {
      /* The site still works for this visit if storage is disabled. */
    }
  }

  function t(key) {
    return (locales[current] && locales[current][key]) || (locales.en && locales.en[key]) || key;
  }

  function applyText() {
    document.documentElement.lang = current;
    document.documentElement.dir = current === 'ar' ? 'rtl' : 'ltr';
    document.title = t('meta.title');

    for (const element of document.querySelectorAll('[data-i18n]')) {
      element.textContent = t(element.dataset.i18n);
    }
    for (const element of document.querySelectorAll('[data-i18n-alt]')) {
      element.setAttribute('alt', t(element.dataset.i18nAlt));
    }
    for (const element of document.querySelectorAll('[data-i18n-aria-label]')) {
      element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel));
    }
    for (const element of document.querySelectorAll('[data-i18n-content]')) {
      element.setAttribute('content', t(element.dataset.i18nContent));
    }
    for (const image of document.querySelectorAll('img[data-src-en][data-src-ar]')) {
      const source = current === 'ar' ? image.dataset.srcAr : image.dataset.srcEn;
      if (image.getAttribute('src') !== source) image.setAttribute('src', source);
    }

    const languageSelect = document.getElementById('siteLang');
    if (languageSelect) languageSelect.value = current;
  }

  async function init() {
    const [en, ar] = await Promise.all([
      fetch('locales/en.json').then((response) => response.json()),
      fetch('locales/ar.json').then((response) => response.json()),
    ]);
    locales = { en, ar };
    current = readSavedLanguage();
    applyText();

    const languageSelect = document.getElementById('siteLang');
    if (languageSelect) {
      languageSelect.addEventListener('change', () => {
        current = languageSelect.value === 'ar' ? 'ar' : 'en';
        saveLanguage(current);
        applyText();
      });
    }
  }

  init().catch(() => {
    /* Keep the English fallback if the locale files cannot be fetched. */
  });
})();
