// Automatic backups: a copy of the sources, saved posts and read state in the
// Downloads folder, outside the extension's own storage. Changes are grouped and
// saved at most once an hour, in one file for each day of the week, so the last
// seven days of use are kept without ever deleting a file.
(function (root) {
  const FOLDER = 'linkedin-feeder-backups';
  const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const ALARM = 'linkedin-backup-pending';

  // The file for the given day, such as automatic-backup-1-monday.json. The
  // number keeps the files in weekday order in the folder. Chrome's files are
  // named automatic-backup-chrome-1-monday.json and so on: with the extension
  // in both browsers, one must not replace the other's backup of the day.
  function backupFilename(date, browserName) {
    const day = (date.getDay() + 6) % 7; // Monday is 0.
    const name = browserName ? `automatic-backup-${browserName}` : 'automatic-backup';
    return `${FOLDER}/${name}-${day + 1}-${WEEKDAYS[day]}.json`;
  }

  // A download reads its file from a blob URL. Firefox's background page
  // creates one itself. (Firefox does not accept data: URLs for downloads.)
  function blobURLs() {
    return {
      async create(text) { return URL.createObjectURL(new Blob([text], { type: 'application/json' })); },
      async release(url) { URL.revokeObjectURL(url); }
    };
  }

  // Chrome's service worker cannot create blob URLs: a hidden extension page,
  // the offscreen document (offscreen.js), creates them instead. It stays open
  // while a file is waiting to be downloaded, since closing it ends its URLs.
  function offscreenURLs(api) {
    const message = fields => api.runtime.sendMessage({ target: 'offscreen-backup', ...fields });
    let waiting = 0; // Files created and not yet released.
    let opening = null;
    async function open() {
      const documents = await api.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      if (documents.length) return;
      opening ??= api.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS'],
        justification: 'Create the automatic backup file for download.'
      }).finally(() => { opening = null; });
      await opening;
    }
    return {
      async create(text) {
        waiting++;
        try {
          await open();
          return (await message({ type: 'create', text })).url;
        } catch (error) {
          if (--waiting === 0) await api.offscreen.closeDocument().catch(() => {});
          throw error;
        }
      },
      async release(url) {
        try {
          await message({ type: 'release', url });
        } finally {
          if (--waiting === 0) await api.offscreen.closeDocument();
        }
      }
    };
  }

  function start(api, backup, options = {}) {
    const delayMinutes = options.delayMinutes ?? 60;
    const now = options.now ?? (() => new Date());
    const canCreateBlobURLs = options.canCreateBlobURLs ?? typeof URL.createObjectURL === 'function';
    const files = canCreateBlobURLs ? blobURLs() : offscreenURLs(api);
    // Only Chrome has offscreen documents.
    const browserName = options.browserName ?? (api.offscreen ? 'chrome' : '');
    let running = false;
    let scheduling = null;
    // The download started last, and what it contains, for its final status.
    let latest = { id: null, filename: '', summary: '' };
    // The blob URL each download reads its file from, released once it is done.
    const objectUrls = new Map();

    async function status(message) {
      await api.storage.local.set({ autoBackupStatus: { message, at: Date.now() } });
    }
    function savedMessage() {
      return `Automatic backup saved in Downloads/${latest.filename} (${latest.summary}).`;
    }
    const failedMessage = 'Automatic backup failed. Use Export backup and check download settings.';

    async function save() {
      if (running) { await schedule(); return; }
      running = true;
      try {
        const { people = [], posts = [], readKeys = {}, starredKeys = {}, lastScanAt = 0 } =
          await api.storage.local.get(['people', 'posts', 'readKeys', 'starredKeys', 'lastScanAt']);
        // Never replace a useful copy with an empty list.
        if (!people.length && !posts.length) return;
        const snapshot = backup.create({ people, posts, readKeys, starredKeys, lastScanAt });
        const skipped = posts.length - snapshot.posts.length;
        const filename = backupFilename(now(), browserName);
        const url = await files.create(JSON.stringify(snapshot, null, 2));
        let id;
        try {
          id = await api.downloads.download({ url, filename, conflictAction: 'overwrite', saveAs: false });
        } catch (error) {
          await files.release(url).catch(() => {});
          throw error;
        }
        objectUrls.set(id, url);
        latest = {
          id,
          filename,
          summary: `${snapshot.sources.length} sources, ${snapshot.posts.length} posts${skipped ? `; skipped ${skipped} invalid` : ''}`
        };
        await status('Automatic backup started; check your Downloads folder.');
        // Completion can occur before the download() promise resolves.
        const [item] = await api.downloads.search({ id });
        if (item?.state === 'complete' || item?.state === 'interrupted') {
          await release(id);
          await status(item.state === 'complete' ? savedMessage() : failedMessage);
        }
      } catch (error) {
        await status(`Automatic backup failed: ${String(error?.message || error).slice(0, 120)}. Use Export backup.`);
      } finally {
        running = false;
      }
    }

    // Do not postpone the backup on every change or create several alarms.
    function schedule() {
      if (!scheduling) {
        scheduling = (async () => {
          if (!(await api.alarms.get(ALARM))) await api.alarms.create(ALARM, { delayInMinutes: delayMinutes });
        })().finally(() => { scheduling = null; });
      }
      return scheduling;
    }

    // Called when a download ends, possibly twice for the same one.
    async function release(id) {
      const url = objectUrls.get(id);
      if (!url) return;
      objectUrls.delete(id);
      await files.release(url).catch(() => {});
    }

    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.people || changes.posts || changes.readKeys || changes.starredKeys || changes.lastScanAt)) {
        schedule().catch(() => {});
      }
    });
    api.alarms.onAlarm.addListener(alarm => {
      if (alarm.name === ALARM) save().catch(() => {});
    });
    api.downloads.onChanged.addListener(delta => {
      const state = delta.state?.current;
      if (state === 'complete' || state === 'interrupted') release(delta.id);
      if (delta.id !== latest.id) return;
      if (state === 'complete') status(savedMessage()).catch(() => {});
      if (state === 'interrupted') status(failedMessage).catch(() => {});
    });
    // The extension may start with data already present, after a reload or
    // when the browser starts: back it up too.
    schedule().catch(() => {});
    return { save };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { start };
  else start(root.browser || root.chrome, root.SourceBackup);
})(globalThis);
