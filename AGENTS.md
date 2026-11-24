# Repository Guidelines

## Project Structure & Module Organization

This repository analyzes Proya promotion demand and incremental profit using Google Meridian. Work primarily in `code/price-v10.1/`:

- `data_fetch/`: MaxCompute SQL generation, exports, and `config.toml` configuration.
- `model/`: preprocessing, features, fitting, counterfactuals, scenarios, backtests, and HTML reports. Read `model/README.md` for architecture and setup.
- `tests/`: regression and integration tests.
- `input/data_agg/`, `input/data_raw/`, and `input/out_checks/`: aggregated inputs, optional raw inputs, and data checks.
- `result/`: ignored model and backtest outputs.

At the repository root, `Project Overview.md` documents business data sources; `doc/` contains analysis reports.

## Build, Test, and Development Commands

Use Python 3.12 in a virtual environment. Run these commands from `code/price-v10.1/`. Follow `model/README.md` for CPU modeling dependencies; no separate build step exists.

```bash
python -m pip install -r data_fetch/requirements.txt
python -m data_fetch --render-only --out ./input/sql_preview
python -m model.run_pipeline --source agg --checks-only
python -m model.run_pipeline --source synth --quick --out ./result/synth
python -m unittest discover -s tests -p 'test_*.py'
python -m model.backtest --source agg --quick --out ./result/backtest_dev
```

These install export dependencies, preview SQL offline, validate inputs, smoke-test modeling, run tests, and perform rolling validation, respectively. Backtesting fits a model per cutoff.

For A10 servers, install `requirements-cuda.txt`, then run `bash run_a10.sh check` before training. This wrapper requires CUDA. Treat `--quick` results as development checks.

## Coding Style & Naming Conventions

Use four-space indentation, `snake_case` functions/modules, `PascalCase` classes, and uppercase constants. Follow existing dataclass configuration and type-hint patterns. Keep extraction rules in `data_fetch/` and modeling logic in `model/`. No formatter or linter configuration is checked in.

## Testing Guidelines

Use `unittest`; name files `test_*.py` and methods `test_*`. Add focused regression cases for changed calculations, mappings, date boundaries, or export behavior. Acceleration integrations require Meridian; Parquet tests require PyArrow. Report skipped tests. No numeric coverage threshold is configured.

## Commit & Pull Request Guidelines

Recent commits use concise Chinese action summaries, such as `适配 A10 CUDA 加速并统一正式采样参数`. Follow that convention and keep changes focused. PRs should explain the problem, affected data scope, validation commands/results, and any changed assumptions. Include before/after metrics for model changes and screenshots for report layout changes.

## Security & Data Integrity

Supply credentials through `ODPS_ACCESS_ID`, `ODPS_ACCESS_KEY`, `ODPS_PROJECT`, and `ODPS_ENDPOINT`; never commit secrets. Aggregate large order tables in MaxCompute. Preserve gift/quantity version checks and training/test date separation. Use separate output directories when changing export dates or accounting rules.
