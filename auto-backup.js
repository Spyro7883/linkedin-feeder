// Automatic backups: a copy of the sources, saved posts and read state in the
// Downloads folder, outside the extension's own storage. Changes are grouped and
// saved at most once an hour, in one file for each day of the week, so the last
// seven days of use are kept without ever deleting a file.
(function (root) {
  const FOLDER = 'linkedin-feeder-backups';
  const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const ALARM = 'linkedin-backup-pending';

  // The file for the given day, such as automatic-backup-1-monday.json. The
  // number keeps the files in weekday order in the folder.
  function backupFilename(date) {
    const day = (date.getDay() + 6) % 7; // Monday is 0.
    return `${FOLDER}/automatic-backup-${day + 1}-${WEEKDAYS[day]}.json`;
  }

  function start(api, backup, options = {}) {
    const delayMinutes = options.delayMinutes ?? 60;
    const now = options.now ?? (() => new Date());
    let running = false;
    let scheduling = null;
    // The download started last, and what it contains, for its final status.
    let latest = { id: null, filename: '', summary: '' };
    // Each download reads its file from a blob URL, released once it is done.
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
        const { people = [], posts = [], readKeys = {}, lastScanAt = 0 } =
          await api.storage.local.get(['people', 'posts', 'readKeys', 'lastScanAt']);
        // Never replace a useful copy with an empty list.
        if (!people.length && !posts.length) return;
        const snapshot = backup.create({ people, posts, readKeys, lastScanAt });
        const skipped = posts.length - snapshot.posts.length;
        const filename = backupFilename(now());
        // Firefox denies data: URLs in downloads.download; background pages can
        // instead create an extension-owned blob URL for the local JSON file.
        const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
        let id;
        try {
          id = await api.downloads.download({ url, filename, conflictAction: 'overwrite', saveAs: false });
        } catch (error) {
          URL.revokeObjectURL(url);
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
          release(id);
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

    function release(id) {
      const url = objectUrls.get(id);
      if (url) {
        URL.revokeObjectURL(url);
        objectUrls.delete(id);
      }
    }

    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.people || changes.posts || changes.readKeys || changes.lastScanAt)) {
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
