const importStatus = document.querySelector('#import-status');
const exportStatus = document.querySelector('#export-status');
const input = document.querySelector('#backup-file');
input.addEventListener('change', async () => {
  try {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > 1048576) throw new Error('Backup exceeds the 1 MB limit.');
    const incoming = SourceBackup.parse(await file.text());
    const { people = [] } = await chrome.storage.local.get('people');
    const result = SourceBackup.merge(people, incoming);
    await chrome.storage.local.set({ people: result.sources });
    importStatus.textContent = `Imported ${result.added} new sources. Total: ${result.sources.length}. Existing sources were kept.`;
  } catch (error) { importStatus.textContent = error.message || 'Could not import sources.'; }
  finally { input.value = ''; }
});
document.querySelector('#export').addEventListener('click', async () => {
  try {
    const { people = [] } = await chrome.storage.local.get('people');
    if (!people.length) throw new Error('There are no sources to export.');
    const backup = SourceBackup.create(people);
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'linkedin-feeder-sources-backup.json';
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    exportStatus.textContent = `Exported ${backup.sources.length} sources. Keep the file private.`;
  } catch (error) { exportStatus.textContent = error.message || 'Could not export sources.'; }
});
if (location.hash === '#import') document.querySelector('#backup-file').focus();
