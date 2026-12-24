"""Session-only, read-only links to recordings chosen on the local desktop."""
import json
import shutil
import subprocess
import sys
import tempfile
import threading
import uuid
import zipfile
from pathlib import Path

from backend.research import schema
from backend.research.store import read_json

# Run Tk on a separate main thread, isolated from acquisition and FastAPI.
_PICKER = """
import json, sys, tkinter as tk
from tkinter import filedialog
root = tk.Tk()
root.withdraw()
root.attributes('-topmost', True)
if sys.argv[1] == 'folder':
    path = filedialog.askdirectory(parent=root, mustexist=True, title='Connect a recording folder')
    paths = [path] if path else []
else:
    paths = filedialog.askopenfilenames(parent=root, title='Open recordings or session metadata',
        filetypes=[('Recordings', '*.zip *.csv metadata.json recording.sqlite'), ('All files', '*')])
print(json.dumps(paths))
root.destroy()
"""

FILES = {'metadata.json', 'summary.json', 'events.jsonl', 'frames.jsonl',
         'metrics.jsonl', 'predictions.jsonl', *(f'{table}.csv' for table in schema.ORDER)}


def unpack(archive, target):
    """Only copy known files beside the single session metadata file."""
    with zipfile.ZipFile(archive) as z:
        roots = [name[:-13] for name in z.namelist() if name.split('/')[-1] == 'metadata.json']
        if len(roots) != 1:
            raise ValueError('Choose a single experiment or research ZIP export.')
        members = {name: z.getinfo(roots[0] + name) for name in FILES if roots[0] + name in z.NameToInfo}
        if sum(info.file_size for info in members.values()) > 2 * 1024**3:
            raise ValueError('For exports over 2 GB, unzip first and connect the folder.')
        for name, info in members.items():
            with z.open(info) as src, (target / name).open('xb') as dest:
                shutil.copyfileobj(src, dest)


def describe(path):
    if path.is_symlink() or not path.is_file():
        return None
    if path.match('BrainFlow-RAW*.csv'):
        return dict(kind='raw', label=path.stem, sources=['replay'], games=[], state='saved')
    if path.name != 'metadata.json' or path.stat().st_size > 8 * 1024**2:
        return None
    meta = read_json(path)
    if not isinstance(meta, dict) or not isinstance(meta.get('state'), str):
        return None
    if meta['state'] in ('recording', 'running', 'saving', 'finalizing'):
        return None
    if any((path.parent / name).is_symlink() for name in FILES | {'recording.sqlite'}):
        return None
    csv = (path.parent / 'eeg.csv').is_file()
    if meta.get('experiment_id') and csv:
        kind, participant = 'experiment', meta.get('participant')
        games, sources = [meta.get('kind')], [meta.get('source')]
    elif meta.get('recording_id') and (csv or (path.parent / 'recording.sqlite').is_file()):
        kind, participant = 'research', meta.get('participant_id')
        games, sources = meta.get('games', []), meta.get('sources', [])
    else:
        return None
    if not all(isinstance(items, list) and all(isinstance(x, str) for x in items) for items in (games, sources)):
        return None
    return dict(kind=kind, label=f"{participant or kind} · {', '.join(games) or 'EEG'}",
                state=meta['state'], participant_id=str(participant or ''), games=games, sources=sources,
                condition=str(meta.get('condition') or ''), started_at=str(meta.get('started_at') or ''))


class LocalLibrary:
    def __init__(self):
        self.links = {}
        self.entries = {}
        self.lock = threading.RLock()
        self.picking = threading.Lock()

    def browse(self, mode):
        if not self.picking.acquire(blocking=False):
            raise ValueError('A recording picker is already open.')
        try:
            result = subprocess.run([sys.executable, '-c', _PICKER, mode],
                                    capture_output=True, timeout=300)
            if result.returncode:
                raise ValueError('Open the backend on a desktop with Python Tk support to browse recordings.')
            return self.connect([Path(p) for p in json.loads(result.stdout)])
        finally:
            self.picking.release()

    def connect(self, paths):
        with self.lock:
            added = []
            for path in paths:
                path = path.resolve()
                if path.name in ('eeg.csv', 'recording.sqlite'):
                    path = path.with_name('metadata.json')
                link = next((key for key, item in self.links.items() if item[0] == path), None)
                if not link:
                    tmp = None
                    if path.is_file() and path.suffix.lower() == '.zip':
                        tmp = tempfile.TemporaryDirectory(prefix='bci-review-')
                        try:
                            unpack(path, Path(tmp.name))
                        except Exception:
                            tmp.cleanup()
                            raise
                    link = uuid.uuid4().hex
                    self.links[link] = (path, tmp)
                added.append(link)
            self.refresh()
            return [row for row, path in self.entries.values() if row['link'] in added]

    def refresh(self):
        with self.lock:
            entries, links = {}, []
            for key, (source, tmp) in self.links.items():
                root = Path(tmp.name) if tmp else source
                count = 0
                paths = (root.rglob('*') if root.is_dir() else [root])
                for path in paths:
                    if path.name != 'metadata.json' and not path.match('BrainFlow-RAW*.csv'):
                        continue
                    try:
                        if not path.resolve().is_relative_to(root):
                            continue
                        row = describe(path)
                    except OSError:
                        continue
                    if row:
                        ident = 'linked-' + uuid.uuid5(uuid.UUID(key), str(path)).hex
                        row.update(id=ident, link=key, label=row['label'] + ' · ' + (source.name if tmp else path.parent.name))
                        entries[ident] = (row, path)
                        count += 1
                links.append(dict(id=key, name=source.name, count=count))
            self.entries = entries
            return links

    def disconnect(self, key):
        with self.lock:
            _, tmp = self.links.pop(key)
            self.refresh()
            if tmp:
                tmp.cleanup()

    def path(self, ident, kind):
        row, path = self.entries[ident]
        if row['kind'] != kind or not describe(path):
            raise ValueError('Recording unavailable. Refresh the library.')
        return path if kind == 'raw' else path.parent
