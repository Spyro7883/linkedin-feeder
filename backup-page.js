const importStatus = document.querySelector('#import-status');
const exportStatus = document.querySelector('#export-status');
const input = document.querySelector('#backup-file');
input.addEventListener('change', async () => {
  try {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > SourceBackup.MAX_BACKUP_SIZE) throw new Error('Backup exceeds the 10 MB limit.');
    const incoming = SourceBackup.parseFull(await file.text());
    const current = await chrome.storage.local.get(['people', 'posts', 'readKeys', 'lastScanAt']);
    const result = SourceBackup.mergeFull(current, incoming);
    await chrome.storage.local.set({ people: result.people, posts: result.posts, readKeys: result.readKeys, lastScanAt: result.lastScanAt });
    importStatus.textContent = `Imported ${result.addedSources} new sources and ${result.addedPosts} posts. Existing posts and their read state were kept.`;
  } catch (error) { importStatus.textContent = error.message || 'Could not import sources.'; }
  finally { input.value = ''; }
});
document.querySelector('#export').addEventListener('click', async () => {
  try {
    const state = await chrome.storage.local.get(['people', 'posts', 'readKeys', 'lastScanAt']);
    if (!(state.people || []).length && !(state.posts || []).length) throw new Error('There is nothing to export.');
    const backup = SourceBackup.createFull(state);
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'linkedin-feeder-backup.json';
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    const skipped = (state.posts || []).length - backup.posts.length;
    exportStatus.textContent = `Exported ${backup.sources.length} sources and ${backup.posts.length} posts${skipped ? `; skipped ${skipped} invalid posts` : ''}. Keep the file private.`;
  } catch (error) { exportStatus.textContent = error.message || 'Could not export sources.'; }
});
if (location.hash === '#import') document.querySelector('#backup-file').focus();
