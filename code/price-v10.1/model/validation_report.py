"""兼容层：本模块已迁移到 promo.analysis.validation_report。保留旧路径是为了旧脚本和旧模型存档仍可使用。"""
import runpy
import sys

if __name__ == "__main__":
    runpy.run_module("promo.analysis.validation_report", run_name="__main__", alter_sys=True)
else:
    import importlib
    sys.modules[__name__] = importlib.import_module("promo.analysis.validation_report")
