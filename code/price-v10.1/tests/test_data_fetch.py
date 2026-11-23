import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from data_fetch import __main__ as cli
from data_fetch.config import Config


class FetchTests(unittest.TestCase):
    def setUp(self):
        self.cfg = Config.load(cli.DEFAULT_CONFIG, {"start": "2026-05-31", "end": "2026-06-01"})

    def test_preview_uses_config_and_requested_results(self):
        with TemporaryDirectory() as tmp:
            cli.main(["--render-only", "--only", "checks", "--out", tmp,
                      "--start", self.cfg.start, "--end", self.cfg.end])
            outputs = list(Path(tmp).rglob("*.sql"))
            self.assertEqual(len(outputs), 2)
            for path in outputs:
                self.assertEqual(path.parent.name, "checks")
                month = path.stem[:7]
                self.assertIn(f"pm BETWEEN '{month}' AND '{month}'", path.read_text())
            self.assertEqual(json.loads((Path(tmp)/"manifest.json").read_text())["start"], self.cfg.start)

    def test_recursive_split(self):
        from types import SimpleNamespace
        from contextlib import contextmanager

        class Client:
            def execute_sql(client, sql):
                client.sql = sql
                return client

            @contextmanager
            def open_reader(client, tunnel):
                count = 2 if "BETWEEN '2026-05-31' AND '2026-06-01'" in client.sql else 1

                class Reader(list):
                    raw = "col\n1\n"

                yield Reader([SimpleNamespace(values=[1])] * count)

        self.cfg.max_rows = 2
        blocks = list(cli.read_blocks(Client(), self.cfg, "checks", self.cfg.start, self.cfg.end))
        self.assertEqual([block[2] for block in blocks], ["2026-05-31_2026-05-31", "2026-06-01_2026-06-01"])

    @patch.object(cli, "connect")
    def test_partial_publication(self, connect):
        def write(client, cfg, path, name):
            path.write_text(name)
            return 1

        with TemporaryDirectory() as tmp:
            out = Path(tmp) / "exports"
            with patch.object(cli, "write_table", side_effect=write):
                cli.fetch(self.cfg, out, ["checks"])
                cli.fetch(self.cfg, out, ["sku_day"])
            manifest = (out / "manifest.json").read_bytes()
            self.assertEqual(json.loads(manifest)["rows"], {"checks": 1, "sku_day": 1})
            with patch.object(cli, "write_table", side_effect=[2, RuntimeError("query failed")]):
                with self.assertRaises(RuntimeError):
                    cli.fetch(self.cfg, out, ["checks", "sku_day"])
            self.assertEqual(manifest, (out / "manifest.json").read_bytes())
            self.assertEqual((out / "checks.csv").read_text(), "checks")
            self.cfg.start = "2026-01-01"
            with self.assertRaisesRegex(ValueError, "不同口径"):
                cli.fetch(self.cfg, out, ["checks"])
