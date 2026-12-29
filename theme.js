// Shows an extension page (the menu, the backup page) in the colors of the
// Feeder theme in use, as the LinkedIn panel last found them (feeder.js).
// Feeder can show one theme while the system is light and another while it
// is dark, so the colors are kept for each. Until the panel has been opened
// in the current system theme, the page keeps its own colors for it.
//
// The page's stylesheet works out its colors from --page and --text, and
// from data-theme ("light" or "dark") on the root element.
(function (root) {
  const KEYS = { light: 'feederThemeLight', dark: 'feederThemeDark' };
  const DARK = '(prefers-color-scheme: dark)';

  // The storage key for the colors of the current system theme.
  function keyFor(systemDark) {
    return systemDark ? KEYS.dark : KEYS.light;
  }

  // Show the colors kept for a theme ({ page, text, light, and accent and
  // onAccent: the theme's own color, for buttons, and the text color on it});
  // none: the page's own colors.
  function apply(element, theme) {
    const colors = [['--page', theme?.page], ['--text', theme?.text], ['--accent', theme?.accent], ['--on-accent', theme?.onAccent]];
    for (const [name, value] of colors) {
      if (value) element.style.setProperty(name, value);
      else element.style.removeProperty(name);
    }
    if (theme?.page) element.dataset.theme = theme.light ? 'light' : 'dark';
    else delete element.dataset.theme;
  }

  async function start({ storage, matchMedia, element }) {
    const show = async () => {
      const key = keyFor(matchMedia(DARK).matches);
      apply(element, (await storage.local.get(key))[key]);
    };
    storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes[KEYS.light] || changes[KEYS.dark])) show().catch(() => {});
    });
    matchMedia(DARK).addEventListener('change', () => show().catch(() => {}));
    await show();
  }

  const utils = { KEYS, keyFor, apply, start };
  if (typeof module !== 'undefined' && module.exports) module.exports = utils;
  root.FeederTheme = utils;

  // In an extension page, start at once, before the page is drawn if possible.
  const api = root.browser || root.chrome;
  if (api?.storage && root.document?.documentElement && root.matchMedia) {
    start({ storage: api.storage, matchMedia: query => root.matchMedia(query), element: root.document.documentElement })
      .catch(() => {});
  }
})(globalThis);
