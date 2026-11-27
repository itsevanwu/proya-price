"""旧模块路径的兼容性：旧脚本、旧模型存档依赖 model.* 与 data_fetch.*。"""
import importlib
import pickle
import unittest


class CompatPathTest(unittest.TestCase):
    def test_old_modules_alias_new_modules(self):
        pairs = {"model.config": "promo.config", "model.features": "promo.model.features",
                 "model.model": "promo.model.fit", "model.counterfactual": "promo.analysis.counterfactual",
                 "model.scenario": "promo.simulate.scenario", "data_fetch.mc_sql": "promo.data.fetch.mc_sql"}
        for old, new in pairs.items():
            self.assertIs(importlib.import_module(old), importlib.import_module(new), old)

    def test_old_pickle_reference_still_loads(self):
        # 旧存档里类的路径是 model.config.Config；这里手工构造同样的引用。
        from promo.config import Config
        data = pickle.dumps(Config()).replace(b"promo.config", b"model.config")
        self.assertIsInstance(pickle.loads(data), Config)


if __name__ == "__main__":
    unittest.main()
