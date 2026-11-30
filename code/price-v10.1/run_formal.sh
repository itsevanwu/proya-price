#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
python_bin="${PYTHON_BIN:-/mnt/workspace/price-venv/bin/python}"
export MERIDIAN_BACKEND=jax
export JAX_DEFAULT_MATMUL_PRECISION=highest
action="${1:-status}"
if [[ $# -gt 0 ]]; then shift; fi
case "$action" in
  start)
    root="$("$python_bin" -m promo.analysis.formal_run path "$@")"
    mkdir -p "$root"
    nohup "$python_bin" -u -m promo.analysis.formal_run run --device cuda --precision float32 \
      --work-dir /mnt/workspace/price-runtime "$@" >> "$root/supervisor.log" 2>&1 < /dev/null &
    printf '启动进程 PID=%s\n监控：bash run_formal.sh watch --out %q\n' "$!" "$root"
    ;;
  check|check-sampling)
    exec "$python_bin" -u -m promo.analysis.formal_run "$action" --device cuda --precision float32 \
      --work-dir /mnt/workspace/price-runtime "$@"
    ;;
  report)
    exec "$python_bin" -u -m promo.analysis.formal_report "$@"
    ;;
  status|watch)
    exec "$python_bin" -u -m promo.analysis.formal_run "$action" "$@"
    ;;
  foreground)
    exec "$python_bin" -u -m promo.analysis.formal_run run --device cuda --precision float32 \
      --work-dir /mnt/workspace/price-runtime "$@"
    ;;
  *) printf '用法：bash run_formal.sh [check|check-sampling|start|status|watch|report|foreground]\n' >&2; exit 2 ;;
esac
