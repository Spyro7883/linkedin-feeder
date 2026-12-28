// A hidden page that Chrome opens only for the automatic backup (auto-backup.js).
// Downloads need a blob URL for the backup file, and Chrome's service worker
// cannot create one; this page creates it, and releases it once downloaded.
// Firefox does not use this page: its background page creates the URL itself.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'offscreen-backup') return;
  if (message.type === 'create') {
    sendResponse({ url: URL.createObjectURL(new Blob([message.text], { type: 'application/json' })) });
  } else if (message.type === 'release') {
    URL.revokeObjectURL(message.url);
    sendResponse({ ok: true });
  }
});
