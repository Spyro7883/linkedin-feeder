// Save independent, private snapshots outside extension storage.
(function (root) {
  function start(api, backup, options = {}) {
    let timer;
    let running = false;
    let pending = false;
    let latestDownloadId = null;
    const objectUrls = new Map();
    const delay = options.delay ?? 1000;

    async function status(message) {
      await api.storage.local.set({ autoBackupStatus: { message, at: Date.now() } });
    }
    async function save() {
      if (running) { pending = true; return; }
      running = true;
      try {
        const { people = [] } = await api.storage.local.get('people');
        // Never replace the last useful copy with an empty list.
        if (!people.length) return;
        const snapshot = backup.create(people);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        // Firefox denies data: URLs in downloads.download; background pages can
        // instead create an extension-owned blob URL for the local JSON file.
        const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
        let id;
        try {
          id = await api.downloads.download({ url, filename: `linkedin-feeder-backups/sources-${stamp}.json`, conflictAction: 'uniquify', saveAs: false });
        } catch (error) { URL.revokeObjectURL(url); throw error; }
        objectUrls.set(id, url);
        latestDownloadId = id;
        await status('Automatic backup started; check your Downloads folder.');
        // Completion can occur before the download() promise resolves.
        const [item] = await api.downloads.search({ id });
        if (item?.state === 'complete' || item?.state === 'interrupted') {
          release(id);
          if (item.state === 'complete') await status(`Automatic backup saved (${snapshot.sources.length} sources).`);
          else await status('Automatic backup failed. Use Export sources and check download settings.');
        }
      } catch (error) {
        await status(`Automatic backup failed: ${String(error.message || error).slice(0, 120)}. Use Export sources.`);
      } finally {
        running = false;
        if (pending) { pending = false; schedule(); }
      }
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => { save().catch(() => {}); }, delay);
    }
    function release(id) {
      const url = objectUrls.get(id);
      if (url) { URL.revokeObjectURL(url); objectUrls.delete(id); }
    }
    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.people) schedule();
    });
    api.downloads.onChanged.addListener(delta => {
      if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') release(delta.id);
      if (delta.id !== latestDownloadId || !delta.state) return;
      if (delta.state.current === 'complete') status('Automatic backup saved in Downloads/linkedin-feeder-backups.').catch(() => {});
      if (delta.state.current === 'interrupted') status('Automatic backup failed. Use Export sources and check download settings.').catch(() => {});
    });
    schedule();
    return { save };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { start };
  else start(root.browser || root.chrome, root.SourceBackup);
})(globalThis);
