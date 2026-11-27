from types import SimpleNamespace
import unittest

import numpy as np
import pandas as pd

from promo.data import checks
from promo.model import promo_math


class FeatureCoverageTest(unittest.TestCase):
    def test_short_window_over_new_year(self):
        units = np.array([[7.0, 14.0]])
        lead = promo_math.lead(units, 7, 1.0)
        lag = promo_math.lag(units, 7, 1.0)
        np.testing.assert_array_equal(lead, [[2.0, 0.0]])
        np.testing.assert_array_equal(lag, [[0.0, 1.0]])

        panel = SimpleNamespace(
            dates=pd.date_range("2024-12-31", "2025-01-01"),
            money={"units": units},
            treatments=lambda: (np.stack([lead, lag], axis=-1), ["pre", "post"]),
            control_names=["pk_20241231"],
            controls=np.array([[[1.0], [0.0]]]),
            media_names=[],
            media=np.empty((1, 2, 0)),
        )
        coverage = checks.feature_coverage_by_year(panel).set_index(["year", "feature"])
        self.assertEqual(coverage.loc[(2024, "pre"), "nonzero_days"], 1)
        self.assertEqual(coverage.loc[(2025, "pre"), "nonzero_days"], 0)
        self.assertEqual(coverage.loc[(2025, "post"), "nonzero_days"], 1)
        self.assertNotIn((2025, "pk_20241231"), coverage.index)
