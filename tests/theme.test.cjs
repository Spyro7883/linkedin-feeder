const test = require('node:test');
const assert = require('node:assert/strict');
const FeederTheme = require('../theme.js');

// An extension page (the menu or the backup page) with the given stored
// colors, in a system whose theme is dark or light.
async function page(stored, { systemDark = false } = {}) {
  const data = structuredClone(stored);
  const storageListeners = []; const schemeListeners = [];
  const storage = {
    local: {
      async get(key) { return { [key]: data[key] }; },
      async set(values) {
        Object.assign(data, values);
        for (const listener of storageListeners) listener(Object.fromEntries(Object.keys(values).map(k => [k, {}])), 'local');
      }
    },
    onChanged: { addListener: fn => storageListeners.push(fn) }
  };
  const system = { dark: systemDark };
  const matchMedia = () => ({ get matches() { return system.dark; }, addEventListener: (name, fn) => schemeListeners.push(fn) });
  const element = { dataset: {}, style: { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } } };
  await FeederTheme.start({ storage, matchMedia, element });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const shown = () => ({ theme: element.dataset.theme, page: element.style['--page'], text: element.style['--text'] });
  const switchSystem = async dark => { system.dark = dark; for (const fn of schemeListeners) fn(); await flush(); };
  return { storage, shown, switchSystem, flush };
}

const sand = { page: 'rgb(247, 241, 230)', text: 'rgb(40, 35, 30)', light: true };
const grey = { page: 'rgb(63, 63, 70)', text: 'rgb(228, 228, 231)', light: false };

test('shows the colors Feeder had in the current system theme', async () => {
  const { shown } = await page({ feederThemeLight: sand, feederThemeDark: grey }, { systemDark: true });
  assert.deepEqual(shown(), { theme: 'dark', page: grey.page, text: grey.text });
});

test('keeps its own colors until the panel has been opened in this system theme', async () => {
  const { shown } = await page({ feederThemeLight: sand }, { systemDark: true });
  assert.deepEqual(shown(), { theme: undefined, page: undefined, text: undefined });
});

test('follows a change of the system theme and newly found colors', async () => {
  const { shown, switchSystem, storage, flush } = await page({ feederThemeLight: sand, feederThemeDark: grey });
  assert.deepEqual(shown(), { theme: 'light', page: sand.page, text: sand.text });
  await switchSystem(true);
  assert.deepEqual(shown(), { theme: 'dark', page: grey.page, text: grey.text });
  const dark = { page: 'rgb(24, 24, 27)', text: 'rgb(238, 238, 238)', light: false };
  await storage.local.set({ feederThemeDark: dark }); await flush();
  assert.deepEqual(shown(), { theme: 'dark', page: dark.page, text: dark.text });
});

test('without a readable text color from Feeder, keeps its own text color for that theme', async () => {
  const { shown } = await page({ feederThemeDark: { page: grey.page, text: null, light: false } }, { systemDark: true });
  assert.deepEqual(shown(), { theme: 'dark', page: grey.page, text: undefined });
});

test('buttons take the accent color of Feeder\'s theme, with the text color that reads on it', async () => {
  const orange = { page: 'rgb(255, 255, 255)', text: 'rgb(24, 24, 27)', light: true, accent: 'rgb(245, 134, 1)', onAccent: 'rgb(26, 26, 26)' };
  const element = { dataset: {}, style: { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } } };
  FeederTheme.apply(element, orange);
  assert.deepEqual([element.style['--accent'], element.style['--on-accent']], [orange.accent, orange.onAccent]);
  FeederTheme.apply(element, { page: orange.page, text: orange.text, light: true });
  assert.deepEqual([element.style['--accent'], element.style['--on-accent']], [undefined, undefined]);
});
