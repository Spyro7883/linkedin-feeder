const importStatus = document.querySelector('#import-status');
const exportStatus = document.querySelector('#export-status');
const input = document.querySelector('#backup-file');
input.addEventListener('change', async () => {
  try {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > SourceBackup.MAX_BACKUP_SIZE) throw new Error(`Backup exceeds the ${SourceBackup.MAX_BACKUP_SIZE / 1024 / 1024} MB limit.`);
    const incoming = SourceBackup.parse(await file.text());
    // A LinkedIn tab may be saving posts now: merge under the lock.
    const result = await StoreLock.run(chrome.runtime, async () => {
      const current = await chrome.storage.local.get(['people', 'posts', 'readKeys', 'starredKeys', 'lastScanAt']);
      const merged = SourceBackup.merge(current, incoming);
      await chrome.storage.local.set({
        people: merged.people, posts: merged.posts, readKeys: merged.readKeys, starredKeys: merged.starredKeys, lastScanAt: merged.lastScanAt
      });
      return merged;
    });
    importStatus.textContent = `Imported ${result.addedSources} new sources and ${result.addedPosts} posts. Existing posts, their read state and stars were kept.`;
  } catch (error) { importStatus.textContent = error.message || 'Could not import sources.'; }
  finally { input.value = ''; }
});
document.querySelector('#export').addEventListener('click', async () => {
  try {
    const state = await chrome.storage.local.get(['people', 'posts', 'readKeys', 'starredKeys', 'lastScanAt']);
    if (!(state.people || []).length && !(state.posts || []).length) throw new Error('There is nothing to export.');
    const backup = SourceBackup.create(state);
    downloadJSON(backup, 'linkedin-feeder-backup.json');
    const skipped = (state.posts || []).length - backup.posts.length;
    exportStatus.textContent = `Exported ${backup.sources.length} sources and ${backup.posts.length} posts${skipped ? `; skipped ${skipped} invalid posts` : ''}. Keep the file private.`;
  } catch (error) { exportStatus.textContent = error.message || 'Could not export sources.'; }
});
if (location.hash === '#import') document.querySelector('#backup-file').focus();
