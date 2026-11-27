import json
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import pandas as pd

from promo.data.fetch import __main__ as cli
from promo.data.fetch.config import Config
from promo.data import agg
from promo.config import AGG_DATA_DIR, Config as ModelConfig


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
            self.assertEqual(json.loads((Path(tmp)/"manifest.json").read_text())["settings"]["order_quantity_version"], 2)

    def test_new_orders_use_payment_date_and_erp_uses_shop_and_parent(self):
        day = "2024-04-03"
        sql = cli.sql_for(self.cfg, "sku_day", day, day)
        order_cte = sql.split("o1 AS", 1)[0]
        self.assertIn("proya_dataworks_dev.dwd_bly_multi_order_sku_product_s_1126", order_cte)
        self.assertIn(f"BETWEEN '{day}' AND '{day}'", order_cte)
        self.assertNotIn("pm BETWEEN", order_cte)
        self.assertIn("d.tid_share AS tid_share", sql)
        self.assertNotIn("tidsum", sql)
        self.assertIn("d.tid = m.tid AND d.shop_no = m.shop_no", sql)

        legacy_cfg = replace(self.cfg, erp_scoped_snapshot=False)
        legacy = cli.sql_for(legacy_cfg, "sku_day", day, day)
        self.assertNotIn("shop_no", legacy)
        self.assertIn("SELECT tid, SUM(erp_share) AS tid_share", legacy)
        self.assertNotIn("erp_scoped_snapshot", cli.manifest_for(legacy_cfg, [])["settings"])

    def test_model_rejects_mixed_order_quantity_exports(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)
            for name in ("sku_day", "sku_attr", "checks", "expense_day", "products", "promotions"):
                header = "gift_mapping_version,order_quantity_version\n1,1\n"
                if name == "sku_attr":
                    header = "gift_mapping_version\n1\n"
                (path / f"{name}.csv").write_text(header)
            cfg = ModelConfig()
            cfg.source.data_dir = tmp
            with self.assertRaisesRegex(ValueError, "主品计件口径不一致"):
                agg.load_tables(cfg)

    def test_v2_manifest_rejects_v1_rows(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)
            for name in ("sku_day", "sku_attr", "checks", "expense_day", "products", "promotions"):
                version = 1 if name == "checks" else 2
                (path / f"{name}.csv").write_text(f"gift_mapping_version,order_quantity_version\n1,{version}\n")
            (path / "manifest.json").write_text(json.dumps(cli.manifest_for(self.cfg, [])))
            cfg = ModelConfig()
            cfg.source.data_dir = tmp
            with self.assertRaisesRegex(ValueError, "主品计件口径不一致"):
                agg.load_tables(cfg)

    def test_erp_optional_with_transaction_schedule(self):
        cfg = Config.load(cli.DEFAULT_CONFIG, {"tables": {**self.cfg.tables, "erp_detail": "", "erp_main": ""}})
        self.assertNotIn("goods_map", cli.mc_sql.available(cfg))
        self.assertIn("sku_day", cli.mc_sql.available(cfg))
        sql = cli.sql_for(cfg, "sku_day", cfg.start, cfg.end)
        self.assertIn(cfg.tables["orders"], sql)
        self.assertNotIn(self.cfg.tables["erp_detail"], sql)

    def test_default_export_includes_backtest_period(self):
        cfg = Config.load(cli.DEFAULT_CONFIG, {})
        self.assertEqual((cfg.start, cfg.end), ("2024-01-01", "2026-09-30"))
        self.assertEqual(Path(cfg.out), Path(AGG_DATA_DIR))

    def test_scope_summaries_excludes_later_goods_mapping_and_checks(self):
        cfg = ModelConfig()
        cfg.scope.start, cfg.scope.end = "2025-12-01", "2025-12-31"
        chunks = ["2025-12-01_2025-12-31", "2026-01-01_2026-01-31"]
        data = {
            "goods_map": pd.DataFrame({"goods_id": ["123", "123"], "sku": ["A", "B"], "n": [20, 30], "_chunk": chunks}),
            "checks": pd.DataFrame({"orders_platform": [100, 200], "_chunk": chunks}),
        }
        scoped = agg._scope_summaries(data, cfg)
        self.assertEqual(scoped["goods_map"]["sku"].tolist(), ["A"])
        self.assertEqual(scoped["checks"]["orders_platform"].tolist(), [100])
        cfg.scope.end = "2026-01-31"
        scoped = agg._scope_summaries(data, cfg)
        self.assertEqual(scoped["goods_map"]["sku"].tolist(), ["A", "B"])
        self.assertEqual(scoped["checks"]["orders_platform"].tolist(), [300])

    def test_recursive_split(self):
        from types import SimpleNamespace
        from contextlib import contextmanager

        class Client:
            def execute_sql(client, sql):
                client.sql = sql
                return client

            @contextmanager
            def open_reader(client, tunnel):
                full_range = ("BETWEEN '2026-05-31' AND '2026-06-01'", "'2026-05-31,2026-06-01'")
                count = 2 if any(window in client.sql for window in full_range) else 1

                class Reader(list):
                    raw = "col\n1\n"

                yield Reader([SimpleNamespace(values=[1])] * count)

        self.cfg.max_rows = 2
        for name in ("checks", "live"):
            with self.subTest(name=name):
                blocks = list(cli.read_blocks(Client(), self.cfg, name, self.cfg.start, self.cfg.end))
                self.assertEqual([block[2] for block in blocks], ["2026-05-31_2026-05-31", "2026-06-01_2026-06-01"])

    def test_live_export_and_orders_share_the_same_transaction_days(self):
        self.assertEqual(list(cli.ranges(self.cfg, "live")),
                         [("2026-05-31", "2026-05-31"), ("2026-06-01", "2026-06-01")])
        day = "2026-06-01"
        live_sql = cli.sql_for(self.cfg, "live", day, day)
        counts_sql = cli.sql_for(self.cfg, "channel_counts", day, day)
        live_ctes, _ = live_sql.removeprefix("WITH ").rsplit("\nSELECT", 1)
        self.assertIn(live_ctes, counts_sql)
        manifest = cli.manifest_for(self.cfg, ["live"])
        self.assertEqual(manifest["live_source"], self.cfg.tables["live_sales"])
        self.assertEqual(manifest["live_date_basis"], "transaction_dates")
        self.assertEqual(manifest["settings"]["model_channels"], [])

    def test_legacy_schedule_remains_available(self):
        cfg = replace(self.cfg, live_date_basis="live_date")
        sql = cli.sql_for(cfg, "live", cfg.start, cfg.end)
        self.assertIn(cfg.tables["live"], sql)
        self.assertNotIn(cfg.tables["live_sales"], sql)
        self.assertNotIn("live_window_issues", cli.mc_sql.available(cfg))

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
