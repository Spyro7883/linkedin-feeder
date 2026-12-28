// Let the browser save data as a JSON file, from an extension page such as the
// popup. The automatic backup runs in the background and uses the downloads API.
function downloadJSON(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // The browser can still be reading the file after click(): release it later.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
