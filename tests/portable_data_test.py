import importlib.util
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('portable_export', Path(__file__).resolve().parents[1] / 'build/export-portable-data.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PortableDataTest(unittest.TestCase):
    def test_snapshot_includes_wal_and_excludes_settings_and_external_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            workspace = root / 'workspace'
            (workspace / 'c1').mkdir(parents=True)
            (workspace / 'c1/campaign.md').write_text('campaign')
            (workspace / 'c1/settings.json').write_text('not exported')
            (workspace / 'dmpass.txt').write_text('not exported')
            outside = root / 'outside.md'
            outside.write_text('not exported')
            try:
                (workspace / 'c1/external.md').symlink_to(outside)
            except OSError:
                pass
            db = root / 'original.db'
            with closing(sqlite3.connect(db)) as conn:
                conn.execute('PRAGMA journal_mode=WAL')
                conn.execute('CREATE TABLE test (value TEXT)')
                conn.execute("INSERT INTO test VALUES ('latest')")
                conn.commit()
                output = root / 'export.zip'
                module.export_data(workspace, db, output)
                with zipfile.ZipFile(output) as archive:
                    self.assertEqual(set(archive.namelist()), {'data/dmapp.db', 'workspace/c1/campaign.md'})
                    snapshot = root / 'snapshot.db'
                    snapshot.write_bytes(archive.read('data/dmapp.db'))
                with closing(sqlite3.connect(snapshot)) as target:
                    self.assertEqual(target.execute('SELECT value FROM test').fetchone(), ('latest',))
                self.assertEqual(conn.execute('SELECT value FROM test').fetchone(), ('latest',))


if __name__ == '__main__':
    unittest.main()
