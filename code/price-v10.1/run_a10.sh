#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

action="${1:-train}"
if [[ $# -gt 0 && "$action" != --* ]]; then
  shift
else
  action=train
fi
case "$action" in
  train) module=model.run_pipeline ;;
  backtest) module=model.backtest ;;
  scenario) module=model.scenario ;;
  report) module=model.report ;;
  check|benchmark) module=model.benchmark ;;
  *) printf '用法: %s [train|backtest|scenario|report|check] [参数...]\n' "$0" >&2; exit 2 ;;
esac

# 可用 PYTHON_BIN 指定虚拟环境；不执行任何安装或下载。
exec "${PYTHON_BIN:-python3}" -m "$module" \
  --device cuda --precision float32 --cpu-threads 8 \
  --chain-batch 4 --draw-batch 128 --analysis-batch 128 \
  --reconstruction-batch 64 --gpu-memory-fraction 0.80 \
  --host-array-mib 256 --work-dir /mnt/workspace/price-runtime "$@"
