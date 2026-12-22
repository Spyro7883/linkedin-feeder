// Save independent, private snapshots outside extension storage.
(function (root) {
  function start(api, backup, options = {}) {
    let running = false;
    let scheduling = null;
    let latestDownloadId = null;
    const objectUrls = new Map();
    const alarmName = 'linkedin-backup-pending';
    const delayMinutes = options.delayMinutes ?? 60;

    async function status(message) {
      await api.storage.local.set({ autoBackupStatus: { message, at: Date.now() } });
    }
    // Reloading a temporary add-on starts with empty storage. Give each
    // installation its own file so it cannot overwrite an earlier full backup.
    async function backupFilename() {
      let { autoBackupFile } = await api.storage.local.get('autoBackupFile');
      if (!autoBackupFile) {
        autoBackupFile = `automatic-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
        await api.storage.local.set({ autoBackupFile });
      }
      return `linkedin-feeder-backups/${autoBackupFile}`;
    }
    async function save() {
      if (running) { await schedule(); return; }
      running = true;
      try {
        const { people = [], posts = [], readKeys = {}, lastScanAt = 0 } = await api.storage.local.get(['people', 'posts', 'readKeys', 'lastScanAt']);
        // Never replace the last useful copy with an empty list.
        if (!people.length && !posts.length) return;
        const snapshot = backup.createFull({ people, posts, readKeys, lastScanAt });
        const skipped = posts.length - snapshot.posts.length;
        const filename = await backupFilename();
        // Firefox denies data: URLs in downloads.download; background pages can
        // instead create an extension-owned blob URL for the local JSON file.
        const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
        let id;
        try {
          id = await api.downloads.download({ url, filename, conflictAction: 'overwrite', saveAs: false });
        } catch (error) { URL.revokeObjectURL(url); throw error; }
        objectUrls.set(id, url);
        latestDownloadId = id;
        await status('Automatic backup started; check your Downloads folder.');
        // Completion can occur before the download() promise resolves.
        const [item] = await api.downloads.search({ id });
        if (item?.state === 'complete' || item?.state === 'interrupted') {
          release(id);
          if (item.state === 'complete') await status(`Automatic backup saved (${snapshot.sources.length} sources, ${snapshot.posts.length} posts${skipped ? `; skipped ${skipped} invalid` : ''}).`);
          else await status('Automatic backup failed. Use Export backup and check download settings.');
        }
      } catch (error) {
        await status(`Automatic backup failed: ${String(error.message || error).slice(0, 120)}. Use Export backup.`);
      } finally {
        running = false;
      }
    }
    function schedule() {
      // Do not postpone the backup on every change or create several alarms.
      if (!scheduling) scheduling = (async () => {
        if (!(await api.alarms.get(alarmName))) await api.alarms.create(alarmName, { delayInMinutes: delayMinutes });
      })().finally(() => { scheduling = null; });
      return scheduling;
    }
    function release(id) {
      const url = objectUrls.get(id);
      if (url) { URL.revokeObjectURL(url); objectUrls.delete(id); }
    }
    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.people || changes.posts || changes.readKeys || changes.lastScanAt)) schedule().catch(() => {});
    });
    api.alarms.onAlarm.addListener(alarm => {
      if (alarm.name === alarmName) save().catch(() => {});
    });
    api.downloads.onChanged.addListener(delta => {
      if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') release(delta.id);
      if (delta.id !== latestDownloadId || !delta.state) return;
      if (delta.state.current === 'complete') status('Automatic backup saved in Downloads/linkedin-feeder-backups.').catch(() => {});
      if (delta.state.current === 'interrupted') status('Automatic backup failed. Use Export backup and check download settings.').catch(() => {});
    });
    // A temporary add-on may have been reloaded with data already present.
    schedule().catch(() => {});
    return { save };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { start };
  else start(root.browser || root.chrome, root.SourceBackup);
})(globalThis);
