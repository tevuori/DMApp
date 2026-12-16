import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import tempfile
import zipfile


def export_data(workspace, database, output):
    extensions = {'.md', '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.opus', '.mp4', '.webm', '.json', '.csv', '.txt', '.html'}
    excluded = {'dmpass.txt', 'settings.json', 'credentials.json', 'token.json', 'tokens.json', 'secrets.json', 'AGENTS.md'}
    roots = [p for p in workspace.iterdir() if (p.is_dir() and (p.name in {'svet', 'data'} or (p.name.startswith('c') and p.name[1:].isdigit()))) or (p.is_file() and p.suffix.lower() in extensions - {'.txt', '.json', '.csv', '.html'})]
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = Path(tmp) / 'dmapp.db'
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as source:
            with closing(sqlite3.connect(snapshot)) as target:
                source.backup(target)
        with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as archive:
            archive.write(snapshot, 'data/dmapp.db')
            for root in roots:
                candidates = root.rglob('*') if root.is_dir() else [root]
                for path in candidates:
                    rel = path.relative_to(workspace)
                    if any(part.startswith('.') or part in {'__pycache__', 'node_modules'} for part in rel.parts):
                        continue
                    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents if parent != workspace):
                        continue
                    if path.is_file() and path.suffix.lower() in extensions and path.name not in excluded:
                        archive.write(path, str(Path('workspace') / rel))
    os.chmod(output, 0o600)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', type=Path, required=True)
    parser.add_argument('--database', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    export_data(args.workspace.resolve(), args.database.resolve(), args.output.resolve())
