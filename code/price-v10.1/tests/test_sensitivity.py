"""广告设定敏感性汇总表。"""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import pandas as pd

from promo.analysis.sensitivity import collate, verdict


class SensitivityTest(unittest.TestCase):
    def write(self, root, name, units, coef):
        folder = Path(root) / name
        folder.mkdir()
        pd.DataFrame({"act_id": ["A1", "ALL_EXECUTED"], "incr_units_mean": [1.0, units],
                      "incr_units_p10": [0.5, units * 0.9], "incr_units_p90": [1.5, units * 1.1],
                      "incr_profit_mean": [10.0, units * 50], "incr_profit_p10": [5.0, units * 40],
                      "incr_profit_p90": [15.0, units * 60], "p_profit_positive": [0.9, 1.0]}
                     ).to_csv(folder / "activity_incremental.csv", index=False)
        pd.DataFrame({"variable": ["x_price", "x_order"], "mean": [coef, coef / 2]}
                     ).to_csv(folder / "nonmedia_coef.csv", index=False)
        return folder

    def test_collate_and_verdict(self):
        with TemporaryDirectory() as root:
            dirs = {"none": self.write(root, "none", 110.0, 0.30), "media": self.write(root, "media", 100.0, 0.28)}
            table = collate(dirs)
            self.assertEqual(table["设定"].tolist(), ["none", "media", "相对差距"])
            self.assertAlmostEqual(table.loc[2, "incr_units_mean"], 10 / 105)
            self.assertIn("coef_x_price", table.columns)
            self.assertIn("不敏感", verdict(table, tolerance=0.15))
            self.assertIn("上界", verdict(table, tolerance=0.05))


if __name__ == "__main__":
    unittest.main()
