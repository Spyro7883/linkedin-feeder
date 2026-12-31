"""Build an unlisted Firefox signing ZIP without touching the temporary add-on.

Mozilla must sign the ZIP before it can be installed permanently in release Firefox.
The Firefox ID below must remain stable in future signed versions.
"""
import json
import re
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
OUTPUT_DIR = ROOT.parent.parent / 'outputs'
FIREFOX_ID = '{bef07de3-7152-413a-8ed4-3d944ccc1945}'
# Used only in Chrome (offscreen.html and offscreen.js make the automatic
# backup file there). Firefox does not know this permission: leave it out.
CHROME_ONLY_PERMISSIONS = ('offscreen',)
FILES = (
    'auto-backup.js', 'background.js', 'backup.js', 'backup-page.css', 'backup-page.html', 'backup-page.js',
    'diagnostic.js', 'download-json.js', 'feeder.css', 'feeder.js',
    'interactions.js', 'linkedin-page.js', 'linkedin.js', 'popup.css', 'popup.html', 'popup.js',
    'post-date.js', 'post-view.js', 'scheduler.js', 'source.js', 'store-lock.js', 'theme.js', 'worker.js',
)


def build():
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    version = manifest['version']
    if not re.fullmatch(r'\d+(?:\.\d+){0,3}', version):
        raise ValueError('Invalid manifest version')
    missing = [name for name in FILES if not (ROOT / name).is_file()]
    if missing:
        raise FileNotFoundError(f'Missing extension files: {missing}')
    manifest['permissions'] = [name for name in manifest['permissions'] if name not in CHROME_ONLY_PERMISSIONS]
    manifest['browser_specific_settings'] = {
        'gecko': {
            'id': FIREFOX_ID,
            'strict_min_version': '140.0',
            # The extension opens selected LinkedIn pages and inserts website
            # content into Feeder's page; declare these data types conservatively.
            'data_collection_permissions': {'required': ['browsingActivity', 'websiteContent']},
        }
    }
    OUTPUT_DIR.mkdir(exist_ok=True)
    destination = OUTPUT_DIR / f'linkedin-feeder-{version}-firefox-unlisted.zip'
    with destination.open('xb') as stream:
        with ZipFile(stream, 'w', compression=ZIP_DEFLATED) as archive:
            archive.writestr('manifest.json', json.dumps(manifest, indent=2, ensure_ascii=False) + '\n')
            for name in FILES:
                archive.write(ROOT / name, name)
    print(destination)


if __name__ == '__main__':
    try:
        build()
    except (OSError, ValueError, KeyError) as error:
        print(f'Build failed: {error}', file=sys.stderr)
        sys.exit(1)
