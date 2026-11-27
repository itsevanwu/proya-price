# Repository Guidelines

## Project Structure & Module Organization

This repository analyzes Proya promotion demand and incremental profit using Google Meridian, to support approval decisions for future promotions. Read the root `README.md` first. Work primarily in `code/price-v10.1/`:

- `promo/config.py`, `promo/runtime.py`: all tunable settings and runtime resources. Class defaults are the current spec (v11); `apply_spec(cfg, "v10")` reproduces earlier results.
- `promo/data/`: MaxCompute SQL generation and export (`fetch/`, configured by `fetch/config.toml`), loaders, preprocessing, data checks, synthetic data.
- `promo/model/`: promotion-depth definitions (`depth.py`), features, Meridian fitting, posterior utilities.
- `promo/analysis/`: per-activity counterfactuals and profit, panel-regression cross-check, backtests, formal training queue, reports, ad-setting sensitivity.
- `promo/simulate/`: pending-plan simulation and out-of-sample forecasting.
- `promo/pipeline.py`: end-to-end entry point.
- `model/`, `data_fetch/`: thin compatibility shims for old import paths and old pickled checkpoints. Do not add code there.
- `tests/`: regression and integration tests.
- `docs/`: archived method notes and manuals.
- `input/data_agg*/`, `input/data_raw/`, and `input/out_checks*/`: aggregated inputs, optional raw inputs, and data checks.
- `result/`: ignored model and backtest outputs.

Dependencies flow one way: `data` → `model` → `analysis` / `simulate` → `pipeline`. Promotion-depth conversions live only in `promo/model/depth.py`.

At the repository root, `Project Overview.md` documents business data sources; `doc/` contains analysis reports.

## Build, Test, and Development Commands

Use Python 3.12 in a virtual environment. Run these commands from `code/price-v10.1/`. See the root `README.md` for CPU modeling dependencies; no separate build step exists.

```bash
python -m pip install -r promo/data/fetch/requirements.txt
python -m promo.data.fetch --render-only --out ./input/sql_preview
python -m promo.pipeline --source agg --checks-only
python -m promo.pipeline --source synth --quick --out ./result/synth
python -m unittest discover -s tests -p 'test_*.py'
python -m promo.analysis.backtest --source agg --quick --out ./result/backtest_dev
```

These install export dependencies, preview SQL offline, validate inputs, smoke-test modeling, run tests, and perform rolling validation, respectively. Backtesting fits a model per cutoff.

For A10 servers, install `requirements-cuda.txt`, then run `bash run_a10.sh check` before training. This wrapper requires CUDA. Treat `--quick` results as development checks.

## Coding Style & Naming Conventions

Use four-space indentation, `snake_case` functions/modules, `PascalCase` classes, and uppercase constants. Follow existing dataclass configuration and type-hint patterns. Keep extraction rules in `promo/data/fetch/` and modeling logic in `promo/model/`. Every function and class carries a Chinese docstring; keep that up when adding code. No formatter or linter configuration is checked in.

## Testing Guidelines

Use `unittest`; name files `test_*.py` and methods `test_*`. Add focused regression cases for changed calculations, mappings, date boundaries, or export behavior. Acceleration integrations require Meridian; Parquet tests require PyArrow. Report skipped tests. No numeric coverage threshold is configured.

## Commit & Pull Request Guidelines

Recent commits use concise Chinese action summaries, such as `适配 A10 CUDA 加速并统一正式采样参数`. Follow that convention and keep changes focused. PRs should explain the problem, affected data scope, validation commands/results, and any changed assumptions. Include before/after metrics for model changes and screenshots for report layout changes.

## Security & Data Integrity

Supply credentials through `ODPS_ACCESS_ID`, `ODPS_ACCESS_KEY`, `ODPS_PROJECT`, and `ODPS_ENDPOINT`; never commit secrets. Aggregate large order tables in MaxCompute. Preserve gift/quantity version checks and training/test date separation. Data checks marked `阻断` stop modeling by design; fix the mapping or data rather than bypassing with `--ignore-blocks`. Use separate output directories when changing export dates or accounting rules.
